import { readFileSync } from 'node:fs';
import { monsterUnitRules } from '../../../bridge/balance-invasion-bonds.js';
import { packedSpecies, teamBondEffects } from '../../shared/duoGroups.js';
import { penZones } from '../../shared/penLayout.js';
import { drawDisabledBonds } from '../match/pool.js';
import { enemyKeyOfChess, rankLineup, waveFromLineup } from '../match/monsterWave.js';
import { classOf, isFlyKey, operatorGateRoute } from '../../../game_ops/server/match/waves.js';

const reference = JSON.parse(readFileSync(new URL('./reference.json', import.meta.url), 'utf8'));
const rounds = reference.rounds;
const power = (s, hp, atk) => hp * s.maxHp + 5 * atk * s.atk + 3 * s.def + 3 * s.res;
const teamTierTargets = Object.freeze({ 1: 150, 2: 300, 3: 450, 4: 650, 5: 900, 6: 1200 });
// Preserve the reviewed quantities from before the fixed-target balance pass.
const teamFixedCounts = Object.freeze({
  enemy_2002_bearmi: 2,   // 高普尼克
  enemy_2085_skzjxd: 2,   // 圆仔
  enemy_2001_duckmi: 2,   // 鸭爵
  enemy_9006_actoxi: 1,   // 假想敌：蚀裂
  enemy_9010_acpupp: 1,   // 假想敌：再生
  enemy_9011_acrefr: 1,   // 假想敌：镜膜
  enemy_9031_acrefd: 2,   // 假想敌：镜波
  enemy_1067_snslime: 3,  // 冰爆源石虫
  enemy_1118_lidbox_2: 2, // 拳师囚犯
});
const slug = 'mon_main_slug';
const special = 'mon_minor_special';
const slugHpPercent = extra => Math.min(45, extra * 5);

// [ASSUMED] Reserve the estimated benefit of each bond at design time. All rooms use the same group.
export function estimatedUnitPower(card, gd) {
  if (gd.raw.teamMonsterBalance) {
    const { maxHp, atk, def, res } = card.stats;
    return (maxHp + 5 * atk + 5 * def + 20 * res) * (1 + 0.10 * card.bonds.length);
  }
  const bondMargin = 1 + card.bonds.reduce((n, id) => n + (gd.bond(id)?.isCore ? 0.20 : 0.08), 0);
  // Special boosts every attribute, including attack speed. Price its stronger second tier explicitly.
  const specialScale = card.bonds.includes(special) ? 1.60 : 1;
  const slugScale = card.bonds.includes(slug) ? 1.30 : 1;
  return power(card.stats, 1.35 * slugScale, 1.10) * bondMargin * specialScale;
}

// [ASSUMED] The first five bodies cost one each. Each further body costs
// one more than the previous body; sum that surcharge as a triangular number.
export function teamQuantityWeight(count) {
  const extra = Math.max(0, count - 5);
  return count + extra * (extra + 1) / 2;
}

function teamGroupSize(target, unitRating) {
  if (!(unitRating > 0)) return 1;
  let size = 1;
  while ((teamQuantityWeight(size) + teamQuantityWeight(size + 1)) * unitRating / 2 <= target) size++;
  return size;
}

function groupFor(card, enemy, original, gd, id) {
  const peak = estimatedUnitPower(card, gd);
  const unitRating = peak / (100 * (enemy.beFactor || 1));
  if (gd.raw.teamMonsterBalance) {
    const size = teamFixedCounts[id] ?? teamGroupSize(teamTierTargets[card.tier], unitRating);
    return { original, unitRating, size, normalization: 1 };
  }
  const target = original * power(enemy.stats, 1, 1) / peak;
  const size = (packedSpecies[id]?.multiplier ?? 1) * Math.max(1, Math.min(original, Math.floor(target)));
  return { original, size, normalization: Math.min(1, rounds.at(-1).budget / (size * unitRating)) };
}

export function deployableSpecies(ops) {
  const enemies = Object.values(ops.raw.enemies);
  const derived = new Set([
    ...enemies.filter(e => e.tokenOnly).map(e => e.key),
    ...enemies.flatMap(e => e.summons || []),
    ...Object.values(ops.raw.bosses).flatMap(b => b.parts || []),
  ]);
  return new Set(enemies.filter(e => !derived.has(e.key)).map(e => e.key));
}

export function prepareInvasion(gd, rng, ops, excluded, stage = ops.stage(gd.mode.stages[0])) {
  const team = gd.raw.teamMonsterBalance;
  const banned = new Set(excluded ?? drawDisabledBonds(gd, rng).banned);
  const deployable = gd.raw.duoGroupSpecies ?? deployableSpecies(ops);
  const cards = {}, groups = {}, overrides = { ...gd.invasionBondOverrides };
  for (const id of gd.bondIds) {
    const b = gd.bond(id);
    if (b.isCore && b.thresholds.length === 2) {
      overrides[id] = { ...overrides[id], threshold1: 3, threshold2: 6 };
    }
  }
  overrides[special] = { ...overrides[special], statMultiplier1: 1.35, statMultiplier2: 1.60 };
  if (team) {
    for (const [id, effects] of Object.entries(teamBondEffects)) overrides[id] = { ...overrides[id], ...effects };
    const buff = tier => slugHpPercent(teamBondEffects[slug]['extraPerUnit' + tier]);
    overrides[slug].descriptionTemplate = [
      '【{threshold1} 种】源石虫每只生命 +' + buff(1) + '%。',
      '【{threshold2} 种】源石虫每只生命 +' + buff(2) + '%。',
    ].join('\n');
  }
  for (const chessId of gd.visibleChess) {
    const id = enemyKeyOfChess(chessId, gd);
    if (!deployable.has(id) || banned.has(chessId)) continue;
    const card = gd.chess(chessId);
    cards[id] = card;
    const original = reference.groups[id] ?? reference.byTier[card.tier] ?? 1;
    groups[id] = groupFor(card, ops.enemy(id), original, gd, id);
  }
  const tierTargets = team ? teamTierTargets : {};
  return { cards, groups, tierTargets, rounds, overrides, pen: invasionPen(stage) };
}

export function invasionPen(stage) {
  const { rect, upper, lower } = penZones(stage);
  const gates = [upper.anchor, lower.anchor].map(([r, c]) => ({ r, c }));
  const cells = [...upper.tiles, ...lower.tiles].map(([r, c]) => ({ r, c }));
  if (!cells.length) throw new Error(`Missing enemy preview tiles on ${stage?.id}`);
  const ranked = rankLineup(cells, gates).sort((a, b) =>
    a.dist - b.dist || Math.abs(a.r - gates[a.gateIndex].r) - Math.abs(b.r - gates[b.gateIndex].r) ||
    a.gateIndex - b.gateIndex || b.r - a.r);
  const min = ranked[0].dist, max = ranked.at(-1).dist;
  const tiles = ranked.map(({ r, c, dist, gateIndex }) => ({
    r, c, gateIndex, delay: max === min ? 0 : 45 * (dist - min) / (max - min),
  }));
  return { tiles, gates, bounds: rect };
}

export function groupWave(lineup, plan, gd, ops, round) {
  const scale = ops.enemyScale(round);
  // Use the defender's PvE round curve, with the fixed premium priced into every group.
  const factors = { maxHp: 1.35 * scale.hpMul, atk: 1.10 * scale.atkMul, def: 1, moveSpeed: scale.speedMul };
  const wave = waveFromLineup({ routes: [] }, lineup, gd, round, factors, plan.overrides, plan.pen.gates);
  const spawns = wave.spawns;
  const routes = [];
  for (const spawn of spawns) {
    const id = spawn.enemyKey;
    const unit = lineup.find(p => p.uid === spawn.lineup.uid);
    const baseId = enemyKeyOfChess(gd.baseIdOf(unit.chessId), gd);
    const group = plan.groups[baseId];
    const star = gd.isGolden(unit.chessId) ? 2 : 1;
    const base = monsterUnitRules.baseCountByTier[plan.cards[baseId].tier]?.[star] ?? monsterUnitRules.baseCountByStar[star];
    // [ASSUMED] Convert the native extra bodies to fixed-group HP rather than adding to the formation.
    const extra = Math.max(0, spawn.count - base);
    const bonus = gd.raw.teamMonsterBalance ? slugHpPercent(extra) : Math.min(30, extra * 5);
    const slugHp = 1 + bonus / 100;
    const k = group.normalization;
    for (const stat of ['maxHp', 'atk', 'def', 'res']) spawn.stats[stat] *= k;
    spawn.stats.maxHp *= slugHp;
    spawn.count = group.size;
    const tile = plan.pen.tiles.find(t => t.r === unit.r && t.c === unit.c);
    spawn.time = tile.delay;
    spawn.interval = monsterUnitRules.spawnInterval;
    spawn.routeIndex = operatorGateRoute(routes, tile.gateIndex, isFlyKey(ops, id));
    spawn.mods.slot = classOf(ops, id);
  }
  spawns.sort((a, b) => a.time - b.time || a.lineup.uid - b.lineup.uid);
  return { spawns, routes };
}
