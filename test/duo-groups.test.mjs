import assert from 'node:assert/strict';
import test from 'node:test';
import { getVersionData, setData } from '../game/server/data.js';
import { getVersionData as operatorData, setData as setOperatorData } from '../game_ops/server/data.js';
import { LOBBY_DEFAULT_VERSION as version } from '../game/shared/versions.js';
import { duoGroupChess, packedSpecies } from '../game/shared/duoGroups.js';
import { drawDisabledBonds } from '../game/server/match/pool.js';
import { createRng } from '../game/server/sim/rng.js';
import { groupWave, prepareInvasion } from '../game/server/duo/invasion.js';

process.env.OPS_MODE = '1';
const raw = getVersionData(version), operators = operatorData(version);
setData(raw);
setOperatorData(operators);
const { DuoMatch } = await import('../game/server/duo/match.js');

function room(t, seed) {
  const m = new DuoMatch(operators, seed);
  t.after(() => m.dispose());
  m.join(0);
  m.fillBots(0, 0);
  return m;
}

test('every base species unlocks at its card tier; both stars send the same sized pack', t => {
  const m = room(t, 4), gd = m.enemy.gd;
  const plan = prepareInvasion(gd, null, m.ops.gd, []);
  const ui = duoGroupChess(raw.chess);
  const ids = new Set();
  for (const [key, card] of Object.entries(plan.cards)) {
    assert(!ids.has(card.name), card.name);
    ids.add(card.name);
    const levels = [1, 2, 3, 4, 5, 6].filter(level => gd.shopCanRollChess(card.chessId, level, 14));
    assert.deepEqual(levels, [1, 2, 3, 4, 5, 6].slice(ui[card.chessId].tier - 1), card.name);
    assert.equal(ui[card.goldenId].tier, card.tier);
    if (!packedSpecies[key]) continue;
    assert(raw.chess[card.chessId].tier < card.tier);
    for (const id of [card.chessId, card.goldenId]) {
      const lineup = [{ ...plan.pen.tiles[0], uid: 1, chessId: id, sourcePlayerId: 'duo-0' }];
      assert.equal(groupWave(lineup, plan, gd, m.ops.gd, 14).spawns[0].count, plan.groups[key].size);
    }
  }
  for (const key of Object.keys(packedSpecies)) assert(plan.cards[key], key);
  assert.equal(plan.cards.enemy_1000_gopro_2.tier, 3);
  assert.equal(plan.groups.enemy_1000_gopro_2.size, 4);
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
  const { gd } = room(t, 4).enemy;
  for (let seed = 1; seed <= 512; seed++) {
    const banned = new Set(drawDisabledBonds(gd, createRng(seed)).banned);
    const eligible = gd.visibleChess.filter(id => !banned.has(id));
    for (let tier = 1; tier <= 6; tier++) {
      assert(eligible.some(id => gd.tierOf(id) === tier && gd.shopCanRollChess(id, tier, tier === 1 ? 1 : 14)), seed + '/' + tier);
    }
  }
});
