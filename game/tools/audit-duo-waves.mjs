// Run from the installed checkout: node game/tools/audit-duo-waves.mjs > audit.json
import assert from 'node:assert/strict';
import { getVersionData, setData } from '../server/data.js';
import { getVersionData as opData, setData as setOpData } from '../../game_ops/server/data.js';
import { LOBBY_DEFAULT_VERSION as version } from '../shared/versions.js';
import { GameData } from '../../game_ops/server/match/gamedata.js';
import { buildNormalWave, buildBossWave, setupMatchWaves } from '../../game_ops/server/match/waves.js';
import { bossPoolHp } from '../../game_ops/server/match/finalAssault.js';
import { buildDeployMap, legalTiles, positionClass } from '../../game_ops/server/match/board.js';
import { createRng } from '../server/sim/rng.js';
import { GEO } from '../../game_ops/shared/constants.js';
import { estimatedUnitPower, groupWave, prepareInvasion, teamQuantityWeight } from '../server/duo/invasion.js';
import { packedSpecies } from '../shared/duoGroups.js';

setData(getVersionData(version));
setOpData(opData(version));
const { DuoMatch } = await import('../server/duo/match.js');
const seeds = Number(process.argv[2] || 8);
const firstSeed = Number(process.argv[3] || 1);
assert(Number.isSafeInteger(seeds) && seeds > 0);

function baseline(seed) {
  // OPS_MODE would substitute a paired server's live wave for the official template.
  delete process.env.OPS_MODE;
  const gd = new GameData(opData(version), 'mode_multi_normal');
  const rng = createRng(seed), setup = setupMatchWaves(gd, rng);
  return Array.from({ length: gd.lastRound }, (_, i) => {
    const r = i + 1, cfg = gd.roundCfg(r);
    return cfg.template ? [buildNormalWave(gd, rng, setup, r)] : Object.keys(cfg.bossTemplates)
      .map(bossId => ({ ...buildBossWave(gd, createRng(seed), setup, r, { bossId, solo: true }),
        bossId, pool: bossPoolHp(gd, bossId, 4) }));
  });
}

const roster = ['幽灵鲨','灰喉','卡达','褐果','拉普兰德','蓝毒','蛇屠箱','陨星'];
function defense(m, round) {
  const op = m.ops, ps = op.order[0];
  op.round = round;
  const stageId = op.stageId || op.gd.mode.stages[0];
  const tiles = buildDeployMap(op.gd.stage(stageId));
  const cards = Object.values(op.gd.raw.chess);
  ps.board.clear();
  const size = Math.min(8, 2 + Math.floor((round - 1) / 2));
  for (const [i, name] of roster.slice(0, size).entries()) {
    const base = cards.find(c => c.name === name && !c.isGolden && !c.isDiy);
    const card = round >= 10 && i < (round >= 13 ? 4 : 2) ? op.gd.chess(op.gd.goldenIdOf(base.chessId)) : base;
    const distance = ([r,c]) => Math.abs(c - 5) + Math.abs(r - 10);
    const [row, col] = legalTiles(tiles, positionClass(card)).sort((a,b) => distance(a) - distance(b))
      .find(([r,c]) => !ps.board.has(r + ',' + c));
    ps.board.set(row + ',' + col, { kind: 'chess', uid: i + 1, id: card.chessId, dir: 'RIGHT', items: [] });
  }
  ps.recompute();
  const input = ps.battleInput({ side: 'L', colOffset: 0 });
  return { stageId, input };
}

function fight(m, defender, wave, round, seed, timeLimit) {
  const { input, stageId } = defender;
  const battle = m.ops.newBattle({ seed, stageId, round, modeId: m.ops.modeId, kind: 'normal', rect: GEO.NORMAL_RECT,
    players: [structuredClone(input)], spawns: structuredClone(wave.spawns).map(s => ({ ...s, ownerPlayerId: input.playerId })),
    routes: wave.routes, enemyOverrides: wave.overrides || {}, fieldId: 'audit',
    flags: { ...m.ops.gd.dp, duelGateLeaks: true }, recordEvents: false, quiet: true, timeLimit });
  for (let tick = 0; !battle.finished; tick++) {
    assert(tick < (timeLimit + 10) * 60, 'battle did not finish');
    battle.step();
  }
  const result = battle.result();
  assert.equal(result.errors, 0);
  return result.perPlayer[input.playerId].leaked.filter(e => e.goalReached === true && e.counted !== false).length;
}

function profile(wave, ops) {
  let count = 0, hp = 0;
  const tiers = {};
  for (const s of wave.spawns) {
    const raw = ops.enemy(s.enemyKey).stats;
    const override = wave.overrides?.[s.enemyKey]?.stats;
    hp += s.count * (s.stats?.maxHp ?? override?.maxHp ?? override?.hp ?? raw.maxHp) * (s.mods?.hpMul ?? 1);
    count += s.count;
    Object.assign(tiers, s.invasionBonds?.tiers);
  }
  return { count, hp, tiers };
}

function compare(m, lineup, round, defender, seed, timeLimit) {
  const { gd, plan } = m.enemy;
  const off = Object.create(gd);
  off.battleInactiveBonds = new Set(gd.bondIds);
  const wave = groupWave(lineup, plan, gd, m.ops.gd, round);
  const plain = groupWave(lineup, plan, off, m.ops.gd, round);
  const withBonds = profile(wave, m.ops.gd), without = profile(plain, m.ops.gd);
  assert.equal(withBonds.count, without.count);
  assert.equal(Object.keys(without.tiers).length, 0);
  if (defender) {
    withBonds.leaks = fight(m, defender, wave, round, seed, timeLimit);
    without.leaks = Object.keys(withBonds.tiers).length ? fight(m, defender, plain, round, seed, timeLimit) : withBonds.leaks;
  }
  return { ...withBonds, hpOff: without.hp, leaksOff: without.leaks };
}

// One reproducible player policy using the same shop, funds, inventory and move rules.
// Prefer the immediate gain in the wave's HP, with a small tie-breaking preference for
// bonds. This score selects moves only; damage and gate crossings use the real engine.
function playMarket(m, round) {
  const e = m.enemy, p = e.order[0], { plan, gd } = e;
  function score(lineup) {
    const { hp, tiers } = profile(groupWave(lineup, plan, gd, m.ops.gd, round), m.ops.gd);
    return hp * (1 + 0.05 * Object.values(tiers).reduce((sum,t) => sum + t, 0));
  }
  function bestPlacement(id) {
    const board = e.lineup(0);
    const empty = plan.pen.tiles.find(t => !p.board.has(t.r + ',' + t.c));
    const targets = [...board];
    if (empty && board.length < Math.min(8, p.deployCap)) targets.push(empty);
    let best = { gain: 0 };
    const previous = score(board);
    for (const tile of targets) {
      const next = board.filter(b => b.r !== tile.r || b.c !== tile.c);
      next.push({ ...tile, chessId: id, sourcePlayerId: 'duo-0', uid: -1 });
      const gain = score(next) - previous;
      if (gain > best.gain) best = { gain, to: { area: 'board', row: tile.r, col: tile.c } };
    }
    return best;
  }
  function deploy() {
    for (let step = 0; step < 24; step++) {
      const choice = p.hand.filter(c => c?.kind === 'chess').map(c => ({ uid: c.uid, ...bestPlacement(c.id) }))
        .filter(c => c.gain > 0.001).sort((a,b) => b.gain - a.gain)[0];
      if (!choice) return;
      assert(p.move(choice.uid, choice.to, 'LEFT').ok);
    }
    throw Error('nonconvergent formation');
  }
  if (round > 1 && p.funds >= p.shop.upgradePrice + 2) p.levelUp();
  deploy();
  const tried = new Set();
  for (let step = 0; step < 20; step++) {
    const reward = p.offers[0];
    const options = (reward?.slots || p.shop.slots).flatMap((s,i) =>
      s?.kind === 'chess' && !s.sold && (reward || !tried.has(i) && p.priceOf(s) <= p.funds)
        ? [{ i, gain: bestPlacement(s.id).gain }] : []);
    const choice = options.sort((a,b) => b.gain - a.gain)[0];
    if (!choice) break;
    if (reward) { if (!p.pickReward(choice.i).ok) break; }
    else { tried.add(choice.i); if (!p.buy(choice.i).ok) continue; }
    deploy();
  }
}

// Exercise each available core family and Special at their actual thresholds in the
// final round. All pieces are one-star and fit on this room's board.
function coreBoards(m) {
  const { gd, plan } = m.enemy;
  const result = [];
  for (const id of gd.bondIds) {
    const b = gd.bond(id, plan.overrides);
    if ((!b.isCore || !plan.overrides[id]?.threshold2) && id !== 'mon_minor_special') continue;
    const members = Object.entries(plan.cards).filter(([, card]) => card.bonds.includes(id))
      .sort(([a],[c]) => plan.groups[a].original - plan.groups[c].original || a.localeCompare(c, 'en'));
    for (const [index, n] of b.thresholds.entries()) {
      const selected = members.slice(0, n);
      if (selected.length !== n || n > Math.min(8, m.enemy.order[0].deployCap)) continue;
      const lineup = selected.map(([,card], i) => ({ ...plan.pen.tiles[i], uid: i + 1, chessId: card.chessId, sourcePlayerId: 'duo-0' }));
      result.push({ id, name: b.name, n, tier: index + 1, lineup, members: selected.map(([,c])=>c.name) });
    }
  }
  return result;
}

// Compare regular one-star groups to the unmodified species at their destination tier.
function packComparisons(match) {
  const { gd } = match.enemy;
  const plan = prepareInvasion(gd, null, match.ops.gd, []);
  const units = Object.entries(plan.cards).map(([key, card]) => {
    const group = plan.groups[key];
    const weight = gd.raw.teamMonsterBalance ? teamQuantityWeight(group.size) : group.size;
    const power = estimatedUnitPower(card, gd) * group.normalization * weight /
      (100 * (match.ops.gd.enemy(key).beFactor || 1));
    return { key, name: card.name, tier: card.tier, size: group.size, power };
  });
  return units.filter(u => packedSpecies[u.key]).map(u => {
    const peers = units.filter(p => p.tier === u.tier && !packedSpecies[p.key]).sort((a,b) => a.power - b.power);
    const quartile = q => peers[Math.floor((peers.length - 1) * q)].power;
    return { ...u, q25: quartile(0.25), median: quartile(0.50), q75: quartile(0.75) };
  });
}

const rows = [], stress = [];
let packs;
for (let seed = firstSeed; seed < firstSeed + seeds; seed++) {
  const bases = baseline(seed);
  process.env.OPS_MODE = '1';
  const m = new DuoMatch(opData(version), seed);
  m.join(0);
  m.fillBots(0, 0);
  try {
    packs ??= packComparisons(m);
    for (let r = 1; r <= bases.length; r++) {
      const reference = bases[r - 1], final = reference.length > 1;
      const defender = defense(m, r), battleSeed = seed * 100 + r;
      const native = reference.map(wave => {
        const base = profile(wave, m.ops.gd);
        if (final) {
          const escortHp = profile({ ...wave, spawns: wave.spawns.filter(s => s.tag !== 'boss') }, m.ops.gd).hp;
          return { id: wave.templateId, ...base, hp: escortHp + wave.pool / 4, escortHp, pool: wave.pool, leaks: null };
        }
        return { id: wave.templateId, ...base, leaks: fight(m, defender, wave, r, battleSeed, wave.timeLimit) };
      });
      const limit = Math.max(90, m.ops.gd.combatTimeLimit(r));
      m.enemy.startMarketRound(r);
      const attacks = [];
      for (let seat = 0; seat < 4; seat++) {
        if (seat === 0) playMarket(m, r);
        else m.enemy.buyForBot(seat);
        const lineup = m.enemy.lineup(seat);
        attacks.push({ groups: lineup.length, lineup: lineup.map(u => m.enemy.gd.chess(u.chessId).name),
          ...compare(m, lineup, r, seat < 2 ? defender : null, battleSeed, limit) });
      }
      rows.push({ seed, round: r, native, attacks });
      if (final) for (const b of coreBoards(m)) {
        const pair = compare(m, b.lineup, r, defender, battleSeed, limit);
        assert.equal(pair.tiers[b.id], b.tier);
        const off = Object.create(m.enemy.gd);
        off.battleInactiveBonds = new Set([...off.battleInactiveBonds, b.id]);
        const otherBonds = groupWave(b.lineup, m.enemy.plan, off, m.ops.gd, r);
        const hpOther = profile(otherBonds, m.ops.gd).hp;
        const leaksOther = fight(m, defender, otherBonds, r, battleSeed, limit);
        stress.push({ seed, family: b.id, name: b.name, n: b.n, members: b.members, ...pair, hpOther, leaksOther });
      }
    }
  } finally { m.dispose(); }
}
console.log(JSON.stringify({ version, seeds, firstSeed, packs, rows, stress }));
