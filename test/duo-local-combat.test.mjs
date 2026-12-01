import assert from 'node:assert/strict';
import test from 'node:test';
import { LOBBY_DEFAULT_VERSION as version } from '../game/shared/versions.js';
import { getVersionData, setData } from '../game/server/data.js';
import { getVersionData as opsData, setData as setOps } from '../game_ops/server/data.js';
import * as engine from '../game_ops/server/sim/spec.js';
import { packDuoCombat } from '../game/public/duo/combatResult.js';

process.env.OPS_MODE = '1';
setData(getVersionData(version));
const raw = opsData(version);
setOps(raw);
const { DuoMatch } = await import('../game/server/duo/match.js');

function advance(m, done) {
  for (let step = 0; !done(); step++) {
    assert.ok(step < 2000 && m.sched.runNext(), 'stuck in ' + m.ops.phase);
    assert.deepEqual(m.sched.errors, []);
  }
}

function room(t, format, bots = false) {
  const m = new DuoMatch(raw, 4, format);
  t.after(() => m.dispose());
  m.join(0);
  if (bots) m.fillBots(0, 0);
  else for (let i = 1; i < m.seatCount; i++) m.join(0);
  const ops = m.ops;
  ops.newBattle = () => assert.fail('played battle ran on the room server');
  ops._specBattle = ops.newBattle;
  advance(m, () => {
    for (const p of ops.order.filter(p => !p.isBot)) {
      const operator = (intent, fields) => m.edit(p.seat, { type: 'operator', intent, fields, round: ops.round }, m.sched.now());
      if (ops.phase === 'INFO_CHECK' && !p.infoReady) operator('g.infoReady', { setupRevision: ops.setupRevision });
      if (ops.phase === 'BAND_DRAFT' && ops.draftTurn() === p.playerId) {
        operator('g.band', { bandId: ops.gd.bandIds().find(id => ops.gd.bandAllowed(id) && !ops.bandTaken(id, p.playerId)) });
      }
      if (ops.phase === 'CUSTOM_CHECK' && p.diyBring == null) operator('g.diyBring', { slots: [] });
      if (ops.phase === 'SP_DRAFT' && ops.spTurn() === p.playerId) {
        operator('g.choice', { idx: ops.sp.cards.find(c => ops.sp.taken[c.idx] == null).idx });
      }
    }
    return m.phase === 'prep';
  });
  return m;
}

function start(m) {
  for (const p of m.ops.order.filter(p => !p.isBot)) {
    m.edit(p.seat, { type: 'operator', intent: 'g.ready', fields: { ready: true }, round: m.ops.round }, m.sched.now());
  }
  advance(m, () => m.phase === 'duel');
  for (const f of m.ops.fields) assert.equal(f.battle, null);
}

function played(m, f) {
  const battle = engine.createBattleFromSpec(structuredClone(f.spec), m.ops.ds);
  while (!battle.finished) battle.step();
  return { round: m.ops.round, battleId: f.battleId, lease: f.lease,
    result: packDuoCombat(engine, battle.result(), f.battleId) };
}

function report(m, f, data = played(m, f)) {
  m.report(m.ops.players.get(f.authority).seat, data, m.sched.now());
  assert.equal(f.resultSource, 'client');
}

test('1v1 submits idempotently and reassigns an unfinished lane when its player disconnects', t => {
  const m = room(t, '1v1');
  start(m);
  const [a, b] = m.ops.fields;
  assert.equal(m.view(0).operator.battle.spec.battleId, a.battleId);
  assert.deepEqual(m.view(0).operator.jobs, []);
  const stale = played(m, a);
  m.report(1, stale, m.sched.now());
  assert.equal(a.result, null);
  m.setConnected(0, false);
  assert.equal(a.authority, 'duo-1');
  assert.deepEqual(m.view(1).operator.jobs.map(job => job.spec.battleId), [a.battleId]);
  m.report(1, stale, m.sched.now());
  m.report(1, { ...stale, round: 0, lease: a.lease }, m.sched.now());
  assert.equal(a.result, null);
  m.setConnected(1, false);
  assert.equal(a.mode, 'waiting');
  assert.equal(b.mode, 'waiting');
  m.setConnected(0, true);
  const result = played(m, a);
  report(m, a, result);
  m.report(0, result, m.sched.now());
  report(m, b);
  advance(m, () => m.ops.phase === 'SETTLE');
});

test('2v2 re-enters actual gate leaks on the teammate’s local field', t => {
  const m = room(t, '2v2');
  const market = m.enemy.order[2];
  const { chessId } = Object.values(m.enemy.plan.cards).find(card => card.tier === 1);
  const price = m.enemy.gd.chessPrice(chessId);
  market.shop.slots[0] = { kind: 'chess', id: chessId, basePrice: price, sold: false };
  market.funds = price;
  function edit(intent, fields, extra) {
    m.edit(2, { type: 'monster', round: m.ops.round, intent, fields, ...extra }, m.sched.now());
  }
  edit('g.buy', { slot: 0 }, { revision: 0, id: chessId });
  const { r: row, c: col } = m.enemy.plan.pen.tiles[0];
  edit('g.move', { uid: market.hand.find(Boolean).uid, to: { area: 'board', row, col }, dir: 'LEFT' });
  start(m);
  const initial = m.view(0).hp;
  for (const f of m.ops.fields) report(m, f);
  advance(m, () => m.phase === 'assist');
  const [assist] = m.ops.fields;
  assert.equal(assist.leakerId, 'duo-0');
  assert.equal(assist.authority, 'duo-1');
  assert.equal(m.view(0).operator.battle.watch, true);
  assert.equal(m.view(0).operator.battle.battleId, assist.battleId);
  assert.equal(assist.battle, null);
  report(m, assist);
  advance(m, () => m.ops.phase === 'SETTLE');
  assert.ok(m.view(0).hp[0] < initial[0]);
  assert.deepEqual(m.view(0).hp.slice(1), initial.slice(1));
});

test('mixed human/AI free-for-all distributes every AI lane as a browser job', t => {
  const m = room(t, 'ffa', true);
  start(m);
  const state = m.view(0).operator;
  assert.equal(state.battle.authoritative, true);
  assert.equal(state.jobs.length, 3);
  for (const f of m.ops.fields) {
    assert.equal(f.authority, 'duo-0');
    report(m, f);
  }
  advance(m, () => m.ops.phase === 'SETTLE');
  assert.equal(m.ops.unitePlan, null);
});
