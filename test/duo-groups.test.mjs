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

test('every base species has exactly one regular shop level; both stars send the same sized pack', t => {
  const m = room(t, 4), gd = m.enemy.gd;
  const plan = prepareInvasion(gd, null, m.ops.gd, []);
  const ui = duoGroupChess(raw.chess);
  const ids = new Set();
  for (const [key, card] of Object.entries(plan.cards)) {
    assert(!ids.has(card.name), card.name);
    ids.add(card.name);
    const levels = [1, 2, 3, 4, 5, 6].filter(level => gd.shopCanRollChess(card.chessId, level, 14));
    assert.deepEqual(levels, [ui[card.chessId].tier], card.name);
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

test('four seats draw only their current tier when opening, refreshing, freezing and upgrading', t => {
  const ui = duoGroupChess(raw.chess);
  for (const seed of [1, 4, 18, 37]) {
    const m = room(t, seed), e = m.enemy;
    e.startMarketRound(1);
    for (const p of e.order) {
      const checkShop = () => {
        const shop = p.privateView().shop, slots = shop.slots.filter(s => s && !s.sold);
        assert(slots.length);
        for (const s of slots) assert.equal(ui[s.id].tier, shop.level, s.id);
      };
      checkShop();
      const wrong = Object.values(e.plan.cards).find(c => c.tier === 4);
      const first = p.shop.slots[0];
      p.shop.slots[0] = { ...first, id: wrong.chessId, frozen: true };
      const funds = p.funds;
      assert.equal(p.buy(0).error, 'BAD_TARGET');
      assert.equal(p.funds, funds);
      p.rollShop({ keepFrozen: true });
      checkShop();
      p.funds = 1000;
      e.round = 14;
      for (let tier = 2; tier <= 6; tier++) {
        assert(p.buy(0).ok);
        assert(p.freeze().ok);
        assert(p.levelUp().ok);
        assert.equal(p.shop.slots[0].sold, true);
        assert(p.shop.slots.filter(s => s && !s.sold).every(s => s.frozen));
        checkShop();
        assert(p.refresh().ok);
        checkShop();
      }
    }
  }
});

test('512 room draws keep stock at all six levels without borrowing another tier', t => {
  const { gd } = room(t, 4).enemy;
  for (let seed = 1; seed <= 512; seed++) {
    const banned = new Set(drawDisabledBonds(gd, createRng(seed)).banned);
    const eligible = gd.visibleChess.filter(id => !banned.has(id));
    for (let tier = 1; tier <= 6; tier++) {
      assert(eligible.some(id => gd.shopCanRollChess(id, tier, tier === 1 ? 1 : 14)), seed + '/' + tier);
    }
  }
});
