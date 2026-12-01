import assert from 'node:assert/strict';
import test from 'node:test';
import { LOBBY_DEFAULT_VERSION as version } from '../game/shared/versions.js';
import { getVersionData, setData } from '../game/server/data.js';
import { getVersionData as opsData, setData as setOps } from '../game_ops/server/data.js';
import { EMOTE_COOLDOWN_MS, EMOTES } from '../game_ops/shared/constants.js';
import { createRng } from '../game/server/sim/rng.js';
import { enemyKeyOfChess } from '../bridge/monster-identity.js';
import { buildUniteWave } from '../game_ops/server/match/waves.js';
import { Match } from '../game_ops/server/match/Match.js';

process.env.OPS_MODE = '1';
setData(getVersionData(version));
const raw = opsData(version);
setOps(raw);
const { DuoMatch } = await import('../game/server/duo/match.js');
const { groupWave, prepareInvasion } = await import('../game/server/duo/invasion.js');

function until(m, done) {
  for (let step = 0; !done(); step++) {
    assert.ok(step < 15000 && m.sched.runNext(), 'stuck in ' + m.ops.phase);
    assert.deepEqual(m.sched.errors, []);
  }
}
function room(t, bots = false, format) {
  const m = new DuoMatch(raw, 4, format, { clientCombat: false });
  t.after(() => m.dispose());
  m.join(0);
  if (bots) m.fillBots(0, 0);
  else for (let seat = 1; seat < m.seatCount; seat++) m.join(0);
  const o = m.ops;
  assert.equal(o.phase, 'INFO_CHECK');
  until(m, () => {
    for (const p of o.order.filter(p => !p.isBot)) {
      if (o.phase === 'INFO_CHECK' && !p.infoReady) act(m, p.seat, 'operator', 'g.infoReady', { setupRevision: o.setupRevision });
      if (o.phase === 'BAND_DRAFT' && o.draftTurn() === p.playerId) {
        const bandId = o.gd.bandIds().find(id => o.gd.bandAllowed(id) && !o.bandTaken(id, p.playerId));
        act(m, p.seat, 'operator', 'g.band', { bandId });
      }
      if (o.phase === 'CUSTOM_CHECK' && p.diyBring == null) act(m, p.seat, 'operator', 'g.diyBring', { slots: [] });
      if (o.phase === 'SP_DRAFT' && o.spTurn() === p.playerId) {
        const { idx } = o.sp.cards.find(c => o.sp.taken[c.idx] == null);
        act(m, p.seat, 'operator', 'g.choice', { idx });
      }
    }
    return o.phase === 'PREP';
  });
  return m;
}
function act(m, seat, side, intent, fields = {}, extra = {}) {
  return m.edit(seat, { type: side, round: m.ops.round, intent, fields, ...extra }, m.sched.now());
}
function buy(m, seat, slot) {
  const { shop, revision } = m.view(seat).monster;
  act(m, seat, 'monster', 'g.buy', { slot }, { id: shop.slots[slot].id, revision });
}
// Control only the roll in tests that need a particular species. Purchase, move, merge and combat stay native.
function stock(m, seat, card) {
  const p = m.enemy.order[seat], price = m.enemy.gd.chessPrice(card.chessId);
  p.shop.slots = p.shop.slots.map(() => ({ kind: 'chess', id: card.chessId, basePrice: price, sold: false }));
  p.funds = 30;
}
function affordable(m, predicate = () => true) {
  const { cards, groups, rounds } = m.enemy.plan;
  return Object.entries(cards).find(([id, c]) => c.tier === 1 && groups[id].original <= rounds[1].capacity && predicate(c))?.[1];
}
function deploy(m, seat, tile) {
  const uid = m.enemy.order[seat].hand.find(Boolean).uid;
  act(m, seat, 'monster', 'g.move', { uid, to: { area: 'board', row: tile.r, col: tile.c }, dir: 'LEFT' });
}

test('operator briefing uses the original loadout validation and setup reroll', t => {
  const m = new DuoMatch(raw, 4);
  t.after(() => m.dispose());
  m.join(0);
  m.fillBots(0, 0);
  act(m, 0, 'operator', 'room.loadout', { entries: {}, ops: {} });
  assert.throws(() => act(m, 0, 'operator', 'room.loadout', { entries: { unknown: { skill: 1 } } }));
  const revision = m.ops.setupRevision;
  act(m, 0, 'operator', 'room.rerollSetup', { setupRevision: revision });
  assert.equal(m.view(0).operator.pub.setupRevision, revision + 1);
  assert.equal(m.ops.phase, 'INFO_CHECK');
});

test('the last joining seat enters the native match with its saved operator ownership', t => {
  const m = new DuoMatch(raw, 4);
  t.after(() => m.dispose());
  for (let i = 0; i < 3; i++) m.join(0);
  const id = 'chess_char_3_02_a';
  m.join(0, false, { 'room.ownership': { notOwned: [id] } });
  assert.deepEqual(m.ops.order[3].standIns, [id]);
  assert.deepEqual(m.ops.order[0].standIns, []);
  assert.deepEqual(m.enemy.order[3].standIns, []);
  assert.equal(m.ops.phase, 'INFO_CHECK');
});

test('native opening, band life and independent shops with an empty monster board for every human', t => {
  const m = room(t);
  assert.ok(m.ops instanceof Match);
  assert.equal(m.ops.round, 1);
  assert.equal(m.ops.gd.income(2), 5);
  assert.equal(m.ops.gd.income(14), 12);
  for (const p of m.ops.order) {
    const s = m.view(p.seat);
    assert.equal(s.hp[p.seat], m.ops.gd.startLp(p.bandId));
    assert.equal(s.operator.priv.funds, 4);
    assert.deepEqual(s.operator.priv, p.privateView());
    assert.deepEqual(s.monster.board, []);
    assert.deepEqual(s.monster.hand.filter(Boolean), []);
    assert.deepEqual(s.monster.invasionWave, []);
    assert.ok(s.monster.shop.slots.length > 0);
    assert.ok(s.monster.shop.slots.every(slot => slot.price > 0));
  }
  assert.ok(m.ops.deadline - m.sched.now() >= 150000);
  m.enemy.order[0].funds = 30;
  act(m, 0, 'monster', 'g.levelUp');
  assert.equal(m.view(0).monster.shop.level, 2);
  assert.equal(m.ops.order[0].shop.level, 1);
});

test('settlement uses the same team outcome for the headline, player rows and draw', t => {
  for (const [hp, winner, wins] of [
    [[12, 8, 3, 2], 0, [true, true, false, false]],
    [[10, 10, 10, 10], null, [false, false, false, false]],
  ]) {
    const m = room(t);
    m.ops.round = m.ops.gd.lastRound;
    m.ops.order.forEach((p, i) => { p.lp = hp[i]; });
    m.ops.afterSettle();
    for (const p of m.ops.order) {
      const s = m.view(p.seat, 0);
      assert.equal(s.phase, 'over');
      assert.equal(s.winner, winner);
      assert.equal(s.operator.result.victory, wins[p.seat]);
      assert.equal(s.operator.result.reason, winner === null ? 'duel-draw' : 'duel-finished');
      assert.equal(s.operator.result.roundsPassed, m.ops.gd.lastRound);
      assert.deepEqual(s.operator.result.players.map(row => row.victory), wins);
      assert.ok(s.operator.result.players.every(row => row.roundsPassed === s.round));
      assert.ok(s.operator.events.every(frame => frame.t !== 'm.result'));
    }
  }
});

test('leaving a match clears the same seat and its monster formation for other players', t => {
  const m = room(t);
  buy(m, 0, 0);
  deploy(m, 0, m.enemy.plan.pen.tiles[0]);
  assert.equal(m.view(0).monster.invasionWave.length, 1);
  m.leaveMatch(0, m.sched.now());
  const remaining = m.view(1);
  assert.equal(remaining.phase, 'prep');
  assert.equal(remaining.hp[0], 0);
  assert.equal(remaining.operator.pub.players[0].connected, false);
  assert.deepEqual(m.enemy.preview(0), []);
  assert.equal(m.enemy.order[0].alive, false);
});

test('monster emotes broadcast as the same seat and share the operator cooldown', t => {
  const m = room(t);
  const [first, second] = EMOTES;
  const emotesAfter = (seat, cursor) => m.view(seat, cursor).operator.events.filter(msg => msg.t === 'm.emote');
  const cursors = m.ops.order.map(p => m.view(p.seat).operator.cursor);

  act(m, 0, 'monster', 'g.ready', { ready: true });
  assert.throws(() => act(m, 0, 'monster', 'g.emote', { id: 'invalid' }), /BAD_MSG/);
  act(m, 0, 'monster', 'g.emote', { id: first });
  for (const [seat, cursor] of cursors.entries())
    assert.deepEqual(emotesAfter(seat, cursor), [{ t: 'm.emote', playerId: 'duo-0', id: first }]);

  const cursor = m.view(1).operator.cursor;
  assert.throws(() => act(m, 0, 'operator', 'g.emote', { id: second }), /RATE/);
  assert.deepEqual(emotesAfter(1, cursor), []);
  m.tick(m.sched.now() + EMOTE_COOLDOWN_MS);
  act(m, 0, 'operator', 'g.emote', { id: second });
  assert.throws(() => act(m, 0, 'monster', 'g.emote', { id: first }), /RATE/);
  assert.deepEqual(emotesAfter(1, cursor), [{ t: 'm.emote', playerId: 'duo-0', id: second }]);
});

test('monster prices match the operator tier for buying and selling ordinary and elite pieces', t => {
  const m = room(t), g = m.enemy.gd, ops = m.ops.gd;
  const tiers = new Set();
  for (const card of Object.values(m.enemy.plan.cards)) {
    const op = ops.visibleChess.find(id => ops.tierOf(id) === card.tier && !ops.isGolden(id));
    for (const [a, b] of [[card.chessId, op], [g.goldenIdOf(card.chessId), ops.goldenIdOf(op)]]) {
      assert.ok(g.chessPrice(a) > 0);
      assert.equal(g.chessPrice(a), ops.chessPrice(b));
      assert.equal(g.sellPrice(a), ops.sellPrice(b));
    }
    tiers.add(card.tier);
  }
  assert.deepEqual([...tiers].sort(), [1,2,3,4,5,6]);
  const prior = m.view(0).monster, { price, id } = prior.shop.slots[0];
  buy(m, 0, 0);
  const piece = m.view(0).monster.hand.find(Boolean);
  act(m, 0, 'monster', 'g.sell', { uid: piece.uid });
  assert.equal(m.view(0).monster.funds, prior.funds - price + g.sellPrice(id));
  assert.equal(m.view(0).monster.shop.slots[0], null);
});

test('a purchase clears just that slot; repeated clicks, insufficient funds and upgrades preserve the hole', t => {
  const m = room(t), p = m.enemy.order[0], before = m.view(0).monster;
  const op = m.ops.order[0].funds;
  buy(m, 0, 0);
  const after = m.view(0).monster;
  assert.deepEqual(after.shop.slots, [null, ...before.shop.slots.slice(1)]);
  assert.equal(after.funds, before.funds - before.shop.slots[0].price);
  assert.equal(after.hand.filter(Boolean).length, 1);
  assert.equal(m.ops.order[0].funds, op);
  assert.throws(() => act(m, 0, 'monster', 'g.buy', { slot: 0 }, { id: before.shop.slots[0].id, revision: before.revision }), /SHOP_STALE/);
  p.funds = 0;
  assert.throws(() => buy(m, 0, 1), /NO_FUNDS/);
  assert.deepEqual(m.view(0).monster.shop.slots, after.shop.slots);
  p.funds = 30;
  act(m, 0, 'monster', 'g.levelUp');
  assert.equal(m.view(0).monster.shop.slots[0], null);
  const funds = p.funds, refresh = m.view(0).monster.shop.refreshPrice;
  act(m, 0, 'monster', 'g.refresh');
  assert.ok(m.view(0).monster.shop.slots[0]?.id);
  assert.equal(p.funds, funds - refresh);
});

test('the next round fills bought slots and retains the unsold frozen cards in place', t => {
  const m = room(t);
  buy(m, 0, 0);
  act(m, 0, 'monster', 'g.freeze');
  const retained = m.view(0).monster.shop.slots.slice(1).map(s => s.id);
  for (const p of m.ops.order) act(m, p.seat, 'operator', 'g.ready', { ready: true });
  until(m, () => m.phase === 'prep' && m.ops.round === 2);
  const view = m.view(0).monster;
  assert.ok(view.shop.slots[0]?.id);
  assert.deepEqual(view.shop.slots.slice(1).map(s => s.id), retained);
  assert.equal(view.shop.frozen, false);
  assert.equal(view.hand.filter(Boolean).length, 1);
});

test('third paid copy merges across hand and board and the real defender fields the stronger elite', t => {
  const m = room(t), e = m.enemy, g = e.gd;
  const card = affordable(m, c => enemyKeyOfChess(c.chessId, g) !== enemyKeyOfChess(g.goldenIdOf(c.chessId), g));
  assert.ok(card, 'exercise a native elite with a different enemy key');
  stock(m, 2, card);
  buy(m, 2, 0);
  deploy(m, 2, e.plan.pen.tiles[0]);
  const before = e.outgoing(2, m.ops.gd, 1).spawns[0];
  buy(m, 2, 1);
  assert.equal(m.view(2).monster.hand.filter(Boolean).length, 1);
  buy(m, 2, 2);
  const view = m.view(2).monster;
  assert.deepEqual(view.shop.slots, [null, null, null]);
  assert.equal(view.funds, 30 - 3 * g.chessPrice(card.chessId));
  assert.equal(view.board[0].id, g.goldenIdOf(card.chessId));
  assert.equal(view.hand.filter(Boolean).length, 0);
  assert.equal(view.invasionWave[0].count, before.count);
  m.ops._pullOpsWaveNow();
  const opts = m.ops._normalOpts(m.ops.order[0]), after = opts.spawns[0];
  assert.equal(after.enemyKey, enemyKeyOfChess(view.board[0].id, g));
  assert.ok(after.stats.maxHp > before.stats.maxHp || after.stats.atk > before.stats.atk);
  assert.equal(after.count, before.count);
  const battle = m.ops.newBattle(opts);
  battle.start();
  for (let i = 0; i < 10 && !battle.enemies.length; i++) battle.step();
  assert.equal(battle.enemies[0].defId, after.enemyKey);
  assert.ok(battle.enemies[0].maxHp > before.stats.maxHp || battle.enemies[0].base.atk > before.stats.atk);
});

test('monster promotion shows three distinct higher-tier candidates and one free pick', t => {
  const m = room(t), card = affordable(m);
  stock(m, 0, card);
  buy(m, 0, 0);
  buy(m, 0, 1);
  assert.equal(m.view(0).monster.shop.rewardOffer, null);
  buy(m, 0, 2);
  const { shop, funds } = m.view(0).monster;
  const offer = shop.rewardOffer;
  assert.equal(offer.source, 'merge');
  assert.equal(offer.tier, 2);
  assert.equal(offer.slots.length, 3);
  assert.equal(new Set(offer.slots.map(s => s.id)).size, 3);
  for (const slot of offer.slots) {
    assert.equal(slot.kind, 'chess');
    assert.equal(slot.price, 0);
    assert.equal(m.enemy.gd.tierOf(slot.id), 2);
    assert.ok(m.enemy.pool.entries.has(slot.id));
  }
  assert.equal(m.view(0).operator.priv.shop.rewardOffer, null);
  assert.equal(m.view(1).monster.shop.rewardOffer, null);
  act(m, 0, 'monster', 'g.reward', { idx: 1 });
  const view = m.view(0).monster;
  assert.equal(view.shop.rewardOffer, null);
  assert.deepEqual(view.shop.slots, shop.slots);
  assert.equal(view.funds, funds);
  assert.ok(view.hand.some(p => p?.id === offer.slots[1].id));
  assert.throws(() => act(m, 0, 'monster', 'g.reward', { idx: 1 }), /BAD_TARGET/);
});

test('monster promotions inherit the operator reward policy and keep unclaimed offers in order', t => {
  const m = room(t);
  m.ops.gd.economy = { ...m.ops.gd.economy, rewardOffer: { count: 2, tierOffset: 2, maxTier: 4, price: 0 } };
  m.enemy.order[0].funds = 30;
  act(m, 0, 'monster', 'g.levelUp');
  assert.equal(m.view(0).operator.priv.shop.level, 1);
  const card = Object.values(m.enemy.plan.cards).find(c => c.tier === 2 && m.enemy.gd.shopCanRollChess(c.chessId, 2, 1));
  for (let i = 0; i < 2; i++) {
    stock(m, 0, card);
    for (let slot = 0; slot < 3; slot++) buy(m, 0, slot);
  }
  const { rewardOffer } = m.view(0).monster.shop;
  assert.equal(rewardOffer.tier, 4);
  assert.equal(rewardOffer.slots.length, 2);
  assert.equal(rewardOffer.queued, 1);
  for (const p of m.ops.order) act(m, p.seat, 'operator', 'g.ready', { ready: true });
  until(m, () => m.phase === 'prep' && m.ops.round === 2);
  assert.deepEqual(m.view(0).monster.shop.rewardOffer, rewardOffer);
  act(m, 0, 'monster', 'g.reward', { idx: 0 });
  assert.equal(m.view(0).monster.shop.rewardOffer.queued, 0);
});

test('two first-round Originium Slug groups each keep their configured size in the preview', t => {
  const m = room(t), e = m.enemy;
  const id = 'enemy_1007_slime';
  stock(m, 0, e.plan.cards[id]);
  buy(m, 0, 0);
  deploy(m, 0, e.plan.pen.tiles[0]);
  assert.equal(e.preview(0)[0].count, 7);
  buy(m, 0, 1);
  deploy(m, 0, e.plan.pen.tiles[1]);
  assert.deepEqual(e.preview(0).map(g => g.count), [7, 7]);
});

test('monster deployment counts cards and caps the board at ten even after a shop upgrade', t => {
  const m = room(t), e = m.enemy, p = e.order[0], tiles = e.plan.pen.tiles;
  const operatorCap = m.view(0).operator.priv.deployCap;
  p.funds = 30;
  act(m, 0, 'monster', 'g.levelUp');
  assert.equal(m.view(0).monster.deployCap, 10);
  const cards = Object.values(e.plan.cards).slice(0, 11);
  for (const [i, card] of cards.entries()) {
    p.acquireChess(card.chessId);
    if (i < 10) deploy(m, 0, tiles[i]);
  }
  assert.throws(() => deploy(m, 0, tiles[10]), /BOARD_FULL/);
  const reserve = p.hand.find(Boolean);
  deploy(m, 0, tiles[0]);
  assert.equal(p.board.get(tiles[0].r + ',' + tiles[0].c).uid, reserve.uid);
  assert.equal(m.view(0).monster.deployCount, 10);
  assert.equal(m.view(0).operator.priv.deployCap, operatorCap);
});

test('tiles drive gate and delay, the far group reaches the native simulator at 45 seconds', t => {
  const m = room(t), e = m.enemy, card = affordable(m);
  stock(m, 2, card);
  buy(m, 2, 0);
  const tile = e.plan.pen.tiles.find(t => t.delay === 45 && t.gateIndex === 1);
  deploy(m, 2, tile);
  assert.equal(e.preview(2)[0].time, 45);
  m.ops._pullOpsWaveNow();
  const opts = m.ops._normalOpts(m.ops.order[0]);
  assert.equal(opts.spawns[0].time, 45);
  assert.equal(opts.spawns[0].invasionBonds.gate, 'lower');
  assert.equal(m.ops._normalOpts(m.ops.order[1]).spawns.length, 0);
  const field = m.ops.newBattle(opts);
  field.start();
  while (field.time < 44.9) field.step();
  assert.equal(field.enemies.length, 0);
  while (field.time < 45.1) field.step();
  assert.ok(field.enemies.length > 0);
});

test('all four attackers send their own group only to the paired opponent in prep, rehearsal and combat', t => {
  const m = room(t), groups = [];
  const walkers = ['enemy_1007_slime', 'enemy_1019_jshoot', 'enemy_1046_agent', 'enemy_1071_dftman'];
  const rivals = [2, 3, 0, 1];
  for (const p of m.ops.order) {
    const card = m.enemy.plan.cards[walkers[p.seat]];
    assert.ok(card);
    stock(m, p.seat, card);
    buy(m, p.seat, 0);
    deploy(m, p.seat, m.enemy.plan.pen.tiles[0]);
    groups[p.seat] = m.view(p.seat).monster.invasionWave[0];
  }
  for (const p of m.ops.order) {
    const attacker = rivals[p.seat], group = groups[attacker], view = m.view(p.seat);
    assert.equal(view.opponentSeat, attacker);
    assert.deepEqual(view.operator.priv.nextEnemies.map(e => [e.enemyKey, e.count]), [[group.enemyKey, group.count]]);
    const rehearsal = m.ops._normalOpts(p, { preview: true });
    assert.deepEqual(rehearsal.spawns.map(s => [s.sourcePlayerId, s.enemyKey, s.count]),
      [[m.ops.order[attacker].playerId, group.enemyKey, group.count]]);
    act(m, p.seat, 'operator', 'g.ready', { ready: true });
  }
  until(m, () => m.phase === 'duel');
  const battles = new Map(m.ops.fields.map(f => [f.players[0], f.battle]));
  until(m, () => [...battles.values()].every(b => b.enemies.length || b.finished));
  for (const p of m.ops.order) {
    const battle = battles.get(p.playerId);
    const attacker = rivals[p.seat];
    assert.ok(battle.enemies.every(e => e.defId === groups[attacker].enemyKey
      && e.sourcePlayerId === m.ops.order[attacker].playerId && e.ownerId === p.playerId));
  }
  until(m, () => m.phase === 'assist');
  const leaking = m.ops.order.filter(p => m.ops.lastResults.get(p.playerId).leaked.length);
  assert.ok(leaking.length >= 2);
  assert.equal(m.ops.fields.length, leaking.length);
  for (const p of leaking) {
    const field = m.ops.fields.find(f => f.leakerId === p.playerId);
    const helper = m.ops.order[p.seat ^ 1];
    assert.deepEqual(field.players, [helper.playerId]);
    assert.equal(m.ops._uniteLeft(p), m.ops.lastResults.get(p.playerId).leaked.length);
  }
});

test('three and six distinct species trigger native bonds without changing the population of a group', t => {
  const m = room(t), e = m.enemy;
  let plan, cards;
  for (let seed = 1; seed <= 200; seed++) {
    plan = prepareInvasion(e.gd, createRng(seed), m.ops.gd);
    cards = Object.values(plan.cards).filter(c => c.bonds.includes('mon_main_slug'));
    if (cards.length >= 6) break;
  }
  const first = cards[0], outputs = [];
  for (const n of [1, 2, 3, 6]) {
    const lineup = cards.slice(0,n).map((c,i) => ({ ...plan.pen.tiles[i], chessId: c.chessId, uid: i, sourcePlayerId: 'duo-2' }));
    const spawn = groupWave(lineup, plan, e.gd, m.ops.gd, 1).spawns.find(s => s.lineup.uid === 0);
    outputs.push(spawn.stats.maxHp);
    assert.equal(spawn.invasionBonds.tiers.mon_main_slug || 0, n >= 6 ? 2 : n >= 3 ? 1 : 0);
    assert.equal(spawn.count, plan.groups[enemyKeyOfChess(first.chessId, e.gd)].size);
    const { spawns } = buildUniteWave(m.ops.gd, [{ ...spawn, counted: true }], 1, 90);
    assert.deepEqual(spawns[0].stats, spawn.stats);
  }
  assert.equal(outputs[1], outputs[0]);
  assert.ok(Math.abs(outputs[2] - 1.25 * outputs[0]) < 1e-9);
  assert.ok(Math.abs(outputs[3] - 1.45 * outputs[0]) < 1e-9);
});

test('the monster pool excludes derived enemies; AI buys its own opening on both sides', t => {
  const m = room(t, true), e = m.enemy;
  const enemies = Object.values(raw.enemies);
  const derived = new Set([...enemies.filter(x => x.tokenOnly).map(x => x.key), ...enemies.flatMap(x => x.summons || []),
    ...Object.values(raw.bosses).flatMap(b => b.parts || [])]);
  for (const id of e.pool.entries.keys()) {
    const key = enemyKeyOfChess(id, e.gd), group = e.plan.groups[key];
    assert.ok(!derived.has(key) && Number.isInteger(group.size) && group.size >= 1);
  }
  assert.deepEqual(m.view(0).bots, [false,true,true,true]);
  until(m, () => m.ops.order.slice(1).every(p => p.ready));
  for (const p of e.order.slice(1)) {
    assert.ok(p.stats.buys > 0 && p.board.size > 0);
    assert.ok(m.ops.order[p.seat].stats.buys > 0);
  }
  assert.deepEqual(e.preview(0), []);
});

test('a blue-gate leak enters only its own teammate’s field and costs the leaker life on the second breach', t => {
  const m = room(t), e = m.enemy, card = affordable(m);
  stock(m, 2, card);
  buy(m, 2, 0);
  deploy(m, 2, e.plan.pen.tiles[0]);
  const hp = m.view(0).hp;
  for (const p of m.ops.order) act(m, p.seat, 'operator', 'g.ready', { ready: true });
  until(m, () => m.phase === 'assist');
  assert.deepEqual(m.ops.fields.map(f => f.players), [['duo-1']]);
  until(m, () => m.ops.phase === 'SETTLE');
  const next = m.view(0).hp;
  assert.ok(next[0] < hp[0]);
  assert.deepEqual(next.slice(1), hp.slice(1));
});

test('independent team assists watch the correct lane and only the lane leaking twice loses life', t => {
  const m = room(t), card = affordable(m);
  for (const attacker of [1, 2]) {
    stock(m, attacker, card);
    buy(m, attacker, 0);
    deploy(m, attacker, m.enemy.plan.pen.tiles[0]);
  }
  const hp = m.view(0).hp;
  for (const p of m.ops.order) act(m, p.seat, 'operator', 'g.ready', { ready: true });
  until(m, () => m.phase === 'assist');
  assert.equal(m.view(0).operator.field.fieldId, 'u:duo-1');
  assert.equal(m.view(3).operator.field.fieldId, 'u:duo-2');
  // Even a re-entry that has not spawned by the deadline cannot cost life.
  const second = m.ops.fields.find(f => f.leakerId === 'duo-3');
  second.battle.forceEnd('timeout');
  assert.equal(m.ops._uniteLeft(m.ops.order[3]), 0);
  until(m, () => m.ops.phase === 'SETTLE');
  const next = m.view(0).hp;
  assert.ok(next[0] < hp[0]);
  assert.deepEqual(next.slice(1), hp.slice(1));
});

test('a defender whose teammate is out takes the first-line loss without an assist', t => {
  const m = room(t), card = affordable(m);
  m.ops.order[1].eliminate(1);
  stock(m, 2, card);
  buy(m, 2, 0);
  deploy(m, 2, m.enemy.plan.pen.tiles[0]);
  assert.equal(m.view(3).opponentSeat, null);
  const hp = m.view(0).hp;
  for (const p of m.ops.alivePlayers()) act(m, p.seat, 'operator', 'g.ready', { ready: true });
  until(m, () => m.phase === 'assist' || m.ops.phase === 'SETTLE');
  assert.equal(m.ops.phase, 'SETTLE');
  const next = m.view(0).hp;
  assert.ok(next[0] < hp[0]);
  assert.deepEqual(next.slice(1), hp.slice(1));
});

test('a 1v1 room starts with two seats and settles a lethal leak directly for the winner', t => {
  const m = room(t, false, '1v1');
  assert.equal(m.view(0).seatCount, 2);
  assert.equal(m.view(0).format, '1v1');
  assert.deepEqual(m.ops.attackTargets(), [1, 0]);
  assert.throws(() => m.join(m.sched.now()), /FULL/);
  const p = m.ops.order[0], attacker = 1;
  p.lp = 1;
  stock(m, attacker, affordable(m));
  buy(m, attacker, 0);
  deploy(m, attacker, m.enemy.plan.pen.tiles[0]);
  assert.equal(m.view(0).operator.priv.nextEnemies.length, 1);
  assert.equal(m.view(1).operator.priv.nextEnemies.length, 0);
  for (const p of m.ops.order) act(m, p.seat, 'operator', 'g.ready', { ready: true });
  until(m, () => m.phase === 'assist' || m.ops.phase === 'SETTLE');
  assert.equal(m.ops.phase, 'SETTLE');
  assert.equal(m.view(0).hp[0], 0);
  assert.equal(m.enemy.order[0].alive, false);
  until(m, () => m.phase === 'over');
  assert.equal(m.view(0).winner, 1);
  assert.equal(m.view(0).operator.result.victory, false);
  assert.equal(m.view(1).operator.result.victory, true);
});

test('1v1 can start with one bot and a remaining human wins on opponent departure', t => {
  const m = room(t, true, '1v1');
  assert.deepEqual(m.view(0).bots, [false, true]);
  until(m, () => m.ops.order[1].ready);
  assert.ok(m.enemy.order[1].stats.buys > 0);
  const humans = room(t, false, '1v1');
  act(humans, 1, 'operator', 'g.leave');
  assert.equal(humans.phase, 'over');
  assert.equal(humans.view(0).winner, 0);
});

test('free-for-all visits all three opponents and a three-survivor round routes each army once', t => {
  const m = room(t, false, 'ffa');
  for (const [round, expected] of [[1, [1,0,3,2]], [2, [2,3,0,1]], [3, [3,2,1,0]]]) {
    m.ops.round = round;
    assert.deepEqual(m.ops.attackTargets(), expected);
  }
  m.ops.round = 1;
  act(m, 3, 'operator', 'g.leave');
  assert.deepEqual(m.ops.attackTargets(), [1,2,0,null]);
  m.ops.round = 2;
  assert.deepEqual(m.ops.attackTargets(), [2,0,1,null]);
  m.ops.round = 1;
  const used = new Set();
  for (const p of m.ops.alivePlayers()) {
    const card = affordable(m, c => !used.has(c.chessId));
    used.add(card.chessId);
    stock(m, p.seat, card);
    buy(m, p.seat, 0);
    deploy(m, p.seat, m.enemy.plan.pen.tiles[0]);
  }
  for (const p of m.ops.alivePlayers()) {
    const view = m.view(p.seat);
    assert.notEqual(view.opponentSeat, view.attackerSeat);
    const group = m.enemy.preview(view.attackerSeat)[0];
    assert.deepEqual(view.operator.priv.nextEnemies.map(row => row.enemyKey), [group.enemyKey]);
    act(m, p.seat, 'operator', 'g.ready', { ready: true });
  }
  until(m, () => m.phase === 'duel' && m.ops.fields.every(f => f.battle.enemies.length));
  const sources = m.ops.fields.map(f => f.battle.enemies[0].sourcePlayerId);
  assert.deepEqual(sources, ['duo-2', 'duo-0', 'duo-1']);
  until(m, () => m.phase === 'assist' || m.ops.phase === 'SETTLE');
  assert.equal(m.ops.phase, 'SETTLE');
});

test('free-for-all uses remaining life at the round limit with a draw on a shared lead', t => {
  for (const [hp, winner] of [[[14,23,24,3], 2], [[25,12,25,3], null]]) {
    const m = room(t, false, 'ffa');
    m.ops.order.forEach((p, i) => { p.lp = hp[i]; });
    m.ops.round = m.ops.gd.lastRound;
    m.ops.afterSettle();
    for (const p of m.ops.order) {
      const view = m.view(p.seat);
      assert.equal(view.phase, 'over');
      assert.equal(view.winner, winner);
      assert.equal(view.operator.result.victory, winner === p.seat);
    }
  }
});
