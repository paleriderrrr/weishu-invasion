import { readFileSync } from 'node:fs';
import { monsterUnitRules } from '../../../bridge/balance-invasion-bonds.js';
import { packedSpecies } from '../../shared/duoGroups.js';
import { penZones } from '../../shared/penLayout.js';
import { drawDisabledBonds } from '../match/pool.js';
import { enemyKeyOfChess, rankLineup, waveFromLineup } from '../match/monsterWave.js';
import { classOf, isFlyKey, operatorGateRoute } from '../../../game_ops/server/match/waves.js';

const reference = JSON.parse(readFileSync(new URL('./reference.json', import.meta.url), 'utf8'));
const rounds = reference.rounds;
const power = (s, hp, atk) => hp * s.maxHp + 5 * atk * s.atk + 3 * s.def + 3 * s.res;

// [ASSUMED] Reserve the estimated benefit of each bond at design time. All rooms use the same group.
export function estimatedUnitPower(card, gd) {
  const bondMargin = 1 + card.bonds.reduce((n, id) => n + (gd.bond(id)?.isCore ? 0.20 : 0.08), 0);
  // Special boosts every attribute, including attack speed. Price its stronger second tier explicitly.
  const special = card.bonds.includes('mon_minor_special') ? 1.6 : 1;
  const slugHp = card.bonds.includes('mon_main_slug') ? 1.30 : 1;
  return power(card.stats, 1.35 * slugHp, 1.10) * bondMargin * special;
}

function groupFor(card, enemy, original, gd, multiplier) {
  const base = power(enemy.stats, 1, 1);
  const peak = estimatedUnitPower(card, gd);
  const size = multiplier * Math.max(1, Math.min(original, Math.floor(original * base / peak)));
  const groupPower = size * peak / (100 * (enemy.beFactor || 1));
  return { original, size, normalization: Math.min(1, rounds.at(-1).budget / groupPower) };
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
  const banned = new Set(excluded ?? drawDisabledBonds(gd, rng).banned);
  const deployable = gd.raw.duoGroupSpecies ?? deployableSpecies(ops);
  const cards = {}, groups = {}, overrides = { ...gd.invasionBondOverrides };
  for (const id of gd.bondIds) {
    const b = gd.bond(id);
    if (b.isCore && b.thresholds.length === 2) {
      overrides[id] = { ...overrides[id], threshold1: 3, threshold2: 6 };
    }
  }
  overrides.mon_minor_special = { ...overrides.mon_minor_special, statMultiplier1: 1.35, statMultiplier2: 1.6 };
  for (const chessId of gd.visibleChess) {
    const id = enemyKeyOfChess(chessId, gd);
    if (banned.has(chessId) || !deployable.has(id)) continue;
    const card = gd.chess(chessId);
    cards[id] = card;
    const original = reference.groups[id] ?? reference.byTier[card.tier] ?? 1;
    groups[id] = groupFor(card, ops.enemy(id), original, gd, packedSpecies[id]?.multiplier ?? 1);
  }
  return { cards, groups, rounds, overrides, pen: invasionPen(stage) };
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
    // [ASSUMED] Each native extra body adds 5% HP to a fixed group, up to 30%.
    const slugHp = 1 + Math.min(0.30, 0.05 * Math.max(0, spawn.count - base));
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
