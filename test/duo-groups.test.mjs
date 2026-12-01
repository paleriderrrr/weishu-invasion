import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { getVersionData, setData } from '../game/server/data.js';
import { getVersionData as operatorData, setData as setOperatorData } from '../game_ops/server/data.js';
import { LOBBY_DEFAULT_VERSION as version } from '../game/shared/versions.js';
import { duoGroupChess, duoTeamBonds, packedSpecies, teamBondEffects } from '../game/shared/duoGroups.js';
import { drawDisabledBonds } from '../game/server/match/pool.js';
import { createRng } from '../game/server/sim/rng.js';
import { groupWave, invasionPen, prepareInvasion, teamQuantityWeight } from '../game/server/duo/invasion.js';

process.env.OPS_MODE = '1';
const raw = getVersionData(version), operators = operatorData(version);
setData(raw);
setOperatorData(operators);
const { DuoMatch } = await import('../game/server/duo/match.js');
const reference = JSON.parse(readFileSync(new URL('../game/server/duo/reference.json', import.meta.url), 'utf8'));
const fixedCounts = new Map([
  ['高普尼克', 2], ['圆仔', 2], ['鸭爵', 2], ['假想敌：蚀裂', 1], ['假想敌：再生', 1],
  ['假想敌：镜膜', 1], ['假想敌：镜波', 2], ['冰爆源石虫', 3], ['拳师囚犯', 2],
]);

function room(t, seed, format) {
  const m = new DuoMatch(operators, seed, format);
  t.after(() => m.dispose());
  m.join(0);
  m.fillBots(0, 0);
  return m;
}

test('the monster market uses the official preview pen of the chosen regulation map', t => {
  const match = room(t, 4);
  const { enemy, ops } = match;
  assert.equal(enemy.stageId, ops.stageId);
  assert.equal(enemy.stage, ops.stage);
  for (const id of operators.config.mapRotation) {
    const stage = ops.gd.stage(id);
    const pen = invasionPen(stage);
    assert.deepEqual(pen.bounds, { r0: 14, r1: 18, c0: 7, c1: 13 });
    assert.deepEqual(pen.gates, [{ r: 18, c: 7 }, { r: 15, c: 7 }]);
    assert.equal(pen.tiles.length, 26);
    assert(pen.tiles.every(({ r, c }) => stage.tiles[stage.rows[r][c]].tileKey === 'tile_floor' && r !== 16));
    assert.equal(pen.tiles[0].delay, 0);
    assert.equal(pen.tiles.at(-1).delay, 45);
  }
  const deploy = enemy.deployMapFor();
  assert(deploy.has('18,8'));
  assert(!deploy.has('18,7'));
  assert(!deploy.has('16,8'));
  const [card] = Object.values(enemy.plan.cards);
  const lineup = [{ r: 15, c: 8, uid: 1, chessId: card.chessId }];
  const wave = groupWave(lineup, enemy.plan, enemy.gd, ops.gd, 1);
  assert.equal(wave.spawns[0].preview.gate, 'lower');
  assert.deepEqual(wave.spawns[0].pos, wave.routes[wave.spawns[0].routeIndex].start);
});

test('every 2v2 species unlocks at its card tier and both stars use the same target-based quantity', t => {
  const m = room(t, 4), gd = m.enemy.gd;
  const plan = prepareInvasion(gd, null, m.ops.gd, []);
  const ui = duoGroupChess(raw.chess, m.catalog().teamMonsterBalance);
  assert.deepEqual(plan.tierTargets, { 1: 150, 2: 300, 3: 450, 4: 650, 5: 900, 6: 1200 });
  const ids = new Set();
  for (const [key, card] of Object.entries(plan.cards)) {
    assert(!ids.has(card.name), card.name);
    ids.add(card.name);
    const levels = [1, 2, 3, 4, 5, 6].filter(level => gd.shopCanRollChess(card.chessId, level, 14));
    assert.deepEqual(levels, [1, 2, 3, 4, 5, 6].slice(ui[card.chessId].tier - 1), card.name);
    assert.equal(ui[card.goldenId].tier, card.tier);
    assert.deepEqual(ui[card.chessId].bonds, card.bonds);
    assert.deepEqual(ui[card.goldenId].bonds, card.bonds);
    if (packedSpecies[key]) assert(raw.chess[card.chessId].tier < card.tier);
    const group = plan.groups[key];
    assert.equal(group.original, reference.groups[key] ?? reference.byTier[card.tier] ?? 1, card.name);
    assert.equal(group.normalization, 1);
    const { maxHp, atk, def, res } = card.stats;
    const expectedUnitRating = (maxHp + 5 * atk + 5 * def + 20 * res) * (1 + 0.1 * card.bonds.length)
      / (100 * (m.ops.gd.enemy(key).beFactor || 1));
    assert.equal(group.unitRating, expectedUnitRating, card.name);
    const target = plan.tierTargets[card.tier];
    const difference = n => Math.abs(teamQuantityWeight(n) * group.unitRating - target);
    if (fixedCounts.has(card.name)) {
      assert.equal(group.size, fixedCounts.get(card.name), card.name);
    } else {
      assert(group.size >= 1 && difference(group.size) <= difference(group.size + 1), card.name);
      if (group.size > 1) assert(difference(group.size) <= difference(group.size - 1), card.name);
    }
    for (const id of [card.chessId, card.goldenId]) {
      const lineup = [{ ...plan.pen.tiles[0], uid: 1, chessId: id, sourcePlayerId: 'duo-0' }];
      assert.equal(groupWave(lineup, plan, gd, m.ops.gd, 14).spawns[0].count, group.size, id);
    }
  }
  assert.equal([...fixedCounts.keys()].filter(name => ids.has(name)).length, 9);
  for (const key of Object.keys(packedSpecies)) assert(plan.cards[key], key);
  assert.equal(plan.cards.enemy_1000_gopro_2.tier, 3);
  const removed = plan.cards.enemy_1007_slime.chessId;
  const subset = prepareInvasion(gd, null, m.ops.gd, [removed]);
  assert.deepEqual(subset.tierTargets, plan.tierTargets);
  assert.equal(subset.cards.enemy_1007_slime, undefined);
});

test('the group has no quantity surcharge through five bodies and an increasing surcharge from the sixth', () => {
  const marginal = n => teamQuantityWeight(n) - teamQuantityWeight(n - 1);
  assert.equal(teamQuantityWeight(0), 0);
  for (let n = 1; n <= 5; n++) assert.equal(teamQuantityWeight(n), n);
  assert.deepEqual([6, 7, 8].map(marginal), [2, 3, 4]);
  assert.deepEqual([6, 7, 8].map(teamQuantityWeight), [7, 10, 14]);
});

test('leveling the monster shop keeps offers and sold slots, and refreshing mixes unlocked tiers', t => {
  const ui = duoGroupChess(raw.chess);
  const tierTwoRolls = new Set();
  for (const seed of [1, 4, 18, 37]) {
    const m = room(t, seed), e = m.enemy;
    e.startMarketRound(1);
    for (const p of e.order) {
      const checkShop = () => {
        const shop = p.privateView().shop, slots = shop.slots.filter(s => s && !s.sold);
        assert(slots.length);
        for (const s of slots) assert(ui[s.id].tier <= shop.level, s.id);
        return slots;
      };
      checkShop();
      p.funds = 1000;
      assert(p.buy(0).ok);
      assert(p.freeze().ok);
      const before = structuredClone(p.shop.slots);
      assert(p.levelUp().ok);
      assert.equal(p.shop.level, 2);
      assert.deepEqual(p.shop.slots.slice(0, before.length), before);
      assert(p.shop.slots.slice(before.length).every(slot => slot === null));
      assert.equal(p.shop.slots[0].sold, true);
      p.rollShop({ keepFrozen: true });
      assert.deepEqual(p.shop.slots[1], before[1]);
      assert(p.buy(1).ok);
      assert(p.refresh().ok);
      for (const slot of checkShop()) tierTwoRolls.add(ui[slot.id].tier);
      for (let level = 3; level <= 6; level++) {
        const offers = structuredClone(p.shop.slots);
        assert(p.levelUp().ok);
        assert.deepEqual(p.shop.slots.slice(0, offers.length), offers);
        assert(p.shop.slots.slice(offers.length).every(slot => slot === null));
        assert(p.refresh().ok);
        checkShop();
      }
    }
  }
  assert.deepEqual([...tierTwoRolls].sort(), [1, 2]);
});

test('512 room draws keep stock at all six card tiers', t => {
  const m = room(t, 4, '1v1');
  const { gd } = m.enemy;
  assert.equal(m.catalog().teamMonsterBalance, false);
  assert.equal(gd.bondIds.length, 32);
  for (let seed = 1; seed <= 512; seed++) {
    const banned = new Set(drawDisabledBonds(gd, createRng(seed)).banned);
    const eligible = gd.visibleChess.filter(id => !banned.has(id));
    for (let tier = 1; tier <= 6; tier++) {
      assert(eligible.some(id => gd.tierOf(id) === tier && gd.shopCanRollChess(id, tier, tier === 1 ? 1 : 14)), seed + '/' + tier);
    }
  }
});

test('the 2v2 shop keeps all 160 eligible species and exactly twenty usable bonds', t => {
  const m = room(t, 4), { gd, plan, pool, disabledBonds } = m.enemy;
  assert.equal(m.catalog().teamMonsterBalance, true);
  assert.deepEqual(disabledBonds, []);
  assert.equal(pool.entries.size, 160);
  assert.equal(gd.bondIds.length, 20);
  const shown = duoTeamBonds(raw.bonds);
  const cards = Object.values(plan.cards);
  for (const card of cards) {
    assert(card.bonds.length > 0 && card.bonds.every(id => shown[id]), card.name);
  }
  for (const id of gd.bondIds) {
    const bond = gd.bond(id);
    const count = cards.filter(c => c.bonds.includes(id)).length;
    assert(count >= bond.thresholds.at(-1), id);
    assert(Object.keys(teamBondEffects[id]).length > 0, id);
  }
  const first = plan.cards.enemy_1007_slime;
  assert.equal(first.tier, 1);
});
