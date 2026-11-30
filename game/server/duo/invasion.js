import { readFileSync } from 'node:fs';
import { monsterUnitRules } from '../../../bridge/balance-invasion-bonds.js';
import { buildDeployMap, FIELD } from '../match/board.js';
import { drawDisabledBonds } from '../match/pool.js';
import { sizeMonsterLineup } from '../match/monsterUnits.js';
import { enemyKeyOfChess, MONSTER_GATES, rankLineup, waveFromLineup } from '../match/monsterWave.js';
import { classOf, isFlyKey, operatorGateRoute } from '../../../game_ops/server/match/waves.js';

const reference = JSON.parse(readFileSync(new URL('./reference.json', import.meta.url), 'utf8'));
const rounds = reference.rounds;
// [ASSUMED] Reserve the estimated benefit of each bond at design time. All rooms use the same group.
function groupFor(card, enemy, original, gd) {
  const power = (s, hp, atk) => hp * s.maxHp + 5 * atk * s.atk + 3 * s.def + 3 * s.res;
  const base = power(enemy.stats, 1, 1);
  const bondMargin = 1 + card.bonds.reduce((n, id) => n + (gd.bond(id)?.isCore ? 0.20 : 0.08), 0);
  // Special boosts every attribute, including attack speed. Price its stronger second tier explicitly.
  const special = card.bonds.includes('mon_minor_special') ? 1.6 : 1;
  const slugHp = card.bonds.includes('mon_main_slug') ? 1.30 : 1;
  const peak = power(card.stats, 1.35 * slugHp, 1.10) * bondMargin * special;
  const size = Math.max(1, Math.min(original, Math.floor(original * base / peak)));
  const uncapped = size * peak / (100 * (enemy.beFactor || 1));
  const cost = Math.min(rounds.at(-1).budget, Math.max(1, Math.ceil(uncapped)));
  return { original, size, cost, normalization: Math.min(1, cost / uncapped) };
}

export function prepareInvasion(gd, rng, ops) {
  const draw = drawDisabledBonds(gd, rng);
  const banned = new Set(draw.banned);
  const enemies = Object.values(ops.raw.enemies);
  const derived = new Set([
    ...enemies.filter(e => e.tokenOnly).map(e => e.key),
    ...enemies.flatMap(e => e.summons || []),
    ...Object.values(ops.raw.bosses).flatMap(b => b.parts || []),
  ]);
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
    if (banned.has(chessId) || derived.has(id) || !ops.enemy(id)) continue;
    const card = gd.chess(chessId);
    cards[id] = card;
    const original = reference.groups[id] ?? reference.byTier[card.tier] ?? 1;
    groups[id] = groupFor(card, ops.enemy(id), original, gd);
  }
  const starter = Object.keys(cards).filter(id => cards[id].tier === 1 &&
    groups[id].cost <= rounds[1].budget && groups[id].original <= rounds[1].capacity)
    .sort((a, b) => groups[b].cost - groups[a].cost || a.localeCompare(b))[0];
  const deployMap = buildDeployMap(gd.stage(gd.mode.stages[0]));
  const gates = MONSTER_GATES.map(([r, c]) => ({ r, c }));
  const cells = [...deployMap.keys()].map(key => {
    const [r, c] = key.split(',').map(Number);
    return { r, c };
  });
  const ranked = rankLineup(cells, gates).sort((a, b) =>
    a.dist - b.dist || Math.abs(a.r - gates[a.gateIndex].r) - Math.abs(b.r - gates[b.gateIndex].r) ||
    a.gateIndex - b.gateIndex || b.r - a.r);
  const min = ranked[0].dist, max = ranked.at(-1).dist;
  const tiles = ranked.map(({ r, c, dist, gateIndex }) => ({
    r, c, gateIndex, delay: max === min ? 0 : 45 * (dist - min) / (max - min),
  }));
  return { cards, groups, rounds, overrides, starter, pen: { tiles, gates, bounds: FIELD } };
}

function lineupOf(packs, slots, plan, seat) {
  return slots.flatMap((id, slot) => {
    if (!id || !packs[id]) return [];
    const { r, c, gateIndex } = plan.pen.tiles[slot];
    return [{ chessId: plan.cards[id].chessId, uid: slot, r, c, gateIndex, sourcePlayerId: 'duo-' + seat }];
  });
}

export function formationCost(packs, groups) {
  let used = 0, count = 0, space = 0;
  for (const [id, n] of Object.entries(packs)) {
    const g = groups[id];
    used += n / g.size * g.cost;
    space += n / g.size * g.original;
    count += n;
  }
  return { used, count, space };
}

export function formationStats(packs, plan, gd, seat, slots = Object.keys(packs)) {
  const traits = {}, tiers = {};
  for (const p of sizeMonsterLineup(lineupOf(packs, slots, plan, seat), gd, plan.overrides)) {
    for (const id of p.invasionBonds.members) traits[id] = (traits[id] || 0) + 1;
    Object.assign(tiers, p.invasionBonds.tiers);
  }
  return { ...formationCost(packs, plan.groups), traits, tiers };
}

export function invasionSpawns(packs, slots, plan, gd, ops, seat, round) {
  const scale = ops.enemyScale(round);
  // Use the defender's PvE round curve, with the fixed premium priced into every group.
  const factors = { maxHp: 1.35 * scale.hpMul, atk: 1.10 * scale.atkMul, def: 1, moveSpeed: scale.speedMul };
  const wave = waveFromLineup({ routes: [] }, lineupOf(packs, slots, plan, seat), gd, round, factors, plan.overrides);
  const spawns = wave.spawns.sort((a, b) => a.lineup.uid - b.lineup.uid);
  const routes = [];
  for (const spawn of spawns) {
    const id = spawn.enemyKey, slot = spawn.lineup.uid;
    const base = monsterUnitRules.baseCountByTier[plan.cards[id].tier]?.[1] ?? monsterUnitRules.baseCountByStar[1];
    // [ASSUMED] Each native extra body adds 5% HP to a fixed group, up to 30%.
    const slugHp = 1 + Math.min(0.30, 0.05 * Math.max(0, spawn.count - base));
    const k = plan.groups[id].normalization;
    for (const stat of ['maxHp', 'atk', 'def', 'res']) spawn.stats[stat] *= k;
    spawn.stats.maxHp *= slugHp;
    spawn.count = packs[id];
    const tile = plan.pen.tiles[slot];
    spawn.time = tile.delay;
    spawn.interval = monsterUnitRules.spawnInterval;
    spawn.routeIndex = operatorGateRoute(routes, tile.gateIndex, isFlyKey(ops, id));
    spawn.mods.slot = classOf(ops, id);
    spawn.ownerPlayerId = 'console-1';
  }
  return { spawns, routes };
}
