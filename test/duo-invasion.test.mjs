import assert from 'node:assert/strict';
import test from 'node:test';
import { LOBBY_DEFAULT_VERSION as version } from '../game/shared/versions.js';
import { getVersionData, setData } from '../game/server/data.js';
import { getVersionData as opsData, setData as setOps } from '../game_ops/server/data.js';
import { createRng } from '../game/server/sim/rng.js';
import { buildUniteWave } from '../game_ops/server/match/waves.js';

setData(getVersionData(version));
const raw = opsData(version);
setOps(raw);
const { DuoMatch } = await import('../game/server/duo/match.js');
const { formationStats, invasionSpawns, prepareInvasion } = await import('../game/server/duo/invasion.js');
function room(seed = 1) {
  const m = new DuoMatch(raw, seed);
  for (let i = 0; i < 4; i++) m.join(0);
  return m;
}

test('both shops and formations are controlled by the same seat throughout a longer prep', () => {
  const m = room();
  const p = m.players[0], id = m.plan.starter;
  assert.ok(m.deadline >= 150_000 && m.deadline > m.gd.prepTime(1) * 1000);
  m.edit(0, { type:'tile', id:'chess_char_1_01_a', row:9, col:4, dir:'RIGHT', round:1 }, 100_000);
  const tile = m.plan.pen.tiles[5];
  m.edit(0, { type:'position', id, row:tile.r, col:tile.c, round:1 }, 100_001);
  assert.equal(m.view(0).slots[5], id);
  assert.equal(p.units.length, 1);
  assert.equal(m.players[1].slots[0], id);
  assert.throws(() => m.edit(0, {type:'position', id, row:16, col:7, round:1}, 0));
  p.enemyShop.funds = 100;
  m.edit(0, {type:'upgrade', side:'enemy', level:1, round:1}, 0);
  assert.equal(p.operatorShop.level,1);
  assert.equal(p.enemyShop.level,2);
  assert.equal(m.hp[0],m.gd.startLp(m.openingBands()[0]));
});

test('dragging an operator changes its native tile atomically and preserves its facing', () => {
  const m = room();
  const id = 'chess_char_1_01_a';
  m.edit(0, { type: 'tile', id, row: 9, col: 4, dir: 'LEFT', round: 1 }, 10);
  m.edit(0, { type: 'moveOperator', id, row: 9, col: 3, round: 1 }, 20);
  const [unit] = m.view(0).units;
  assert.deepEqual([unit.row, unit.col, unit.dir], [9, 3, 'LEFT']);
  assert.throws(() => m.edit(0, { type: 'moveOperator', id, row: 16, col: 7, round: 1 }, 30));
  assert.deepEqual(m.view(0).units, [unit]);
});

test('native monster shop, bench and board share one atomic group inventory', () => {
  const m = room(), p = m.players[0], id = m.plan.starter;
  const uid = Object.keys(m.tiers).indexOf(id) + 1;
  const intent = (name, fields) => m.edit(0, { type: 'monster', intent: name, round: 1, ...fields }, 1);
  const group = m.plan.groups[id].size;
  const bench = { area: 'hand', idx: 0 };
  intent('g.move', { id, uid, to: bench });
  assert.equal(p.packs[id], undefined);
  assert.equal(p.bench[0].count, group);
  const piece = { id, uid: p.bench[0].uid };
  assert.throws(() => intent('g.move', { ...piece, to: { area: 'board', row: 16, col: 7 } }));
  assert.equal(p.bench[0].uid, piece.uid);
  const far = m.plan.pen.tiles.findIndex(t => t.delay === 45), { r, c } = m.plan.pen.tiles[far];
  intent('g.move', { ...piece, to: { area: 'board', row: r, col: c }, dir: 'UP' });
  assert.equal(p.slots[far], id);
  assert.equal(p.packs[id], group);
  assert.equal(p.monsterDirs[id], 'UP');
  assert.equal(p.bench[0], null);
  const buy = { id: p.enemyShop.offers[0], slot: 0, revision: p.enemyShop.revision };
  assert.throws(() => intent('g.buy', { ...buy, revision: buy.revision - 1 }));
  intent('g.buy', buy);
  assert.equal(p.bench[0].count, m.plan.groups[buy.id].size);
  intent('g.sell', { id: buy.id, uid: p.bench[0].uid });
  assert.equal(p.bench[0], null);
  assert.equal(p.packs[id], group);
});

test('native pen squares set the gate and absolute start time for fixed groups', () => {
  const m = room(), [a,b] = Object.keys(m.tiers);
  const packs = {[a]:2*m.plan.groups[a].size,[b]:2*m.plan.groups[b].size};
  const {tiles,gates,bounds} = m.plan.pen;
  assert.deepEqual(bounds,{r0:12,r1:17,c0:7,c1:13});
  assert.equal(tiles.length,40);
  for (const g of gates) assert.ok(!tiles.some(t => t.r === g.r && t.c === g.c));
  const make = (left,right) => {
    const slots = Array(tiles.length).fill(null);
    slots[left]=a;
    slots[right]=b;
    return invasionSpawns(packs,slots,m.plan,m.inv,m.gd,2,7);
  };
  const near = tiles.findIndex(t=>t.delay===0 && t.gateIndex===0);
  const lower = tiles.findIndex(t=>t.delay===0 && t.gateIndex===1);
  const far = tiles.findIndex(t=>t.delay===45 && t.gateIndex===1);
  assert.deepEqual(make(near,lower).spawns.map(s=>s.time),[0,0]);
  const {spawns,routes}=make(near,far);
  assert.deepEqual(spawns.map(s=>s.time),[0,45]);
  assert.deepEqual(spawns.map(s=>s.count),[packs[a],packs[b]]);
  assert.deepEqual(routes[spawns[1].routeIndex].start,[9,10]);
  assert.equal(spawns[1].invasionBonds.gate,'lower');
  assert.deepEqual(make(far,near).spawns.map(s=>s.enemyKey),[b,a]);
  for (const [slot,tile] of tiles.entries()) {
    const slots = Array(tiles.length).fill(null);
    slots[slot] = a;
    const [spawn] = invasionSpawns({[a]:packs[a]},slots,m.plan,m.inv,m.gd,2,1).spawns;
    const dist=Math.min(...gates.map(g=>Math.abs(tile.r-g.r)+Math.abs(tile.c-g.c)));
    assert.equal(spawn.time,7.5*(dist-1));
  }
});

test('core thresholds, fixed slug numbers, calibrated stats and native assist payload', () => {
  const m = room();
  let plan, ids;
  for (let seed = 1; seed <= 200; seed++) {
    plan = prepareInvasion(m.inv, createRng(seed), m.gd);
    ids = Object.keys(plan.cards).filter(id => plan.cards[id].bonds.includes('mon_main_slug'));
    if (ids.length >= 6) break;
  }
  assert.ok(ids.length >= 6);
  const saw = [];
  for (const n of [1,2,3,6]) {
    const slots = ids.slice(0,n);
    const packs = Object.fromEntries(slots.map(id => [id,plan.groups[id].size]));
    const {spawns} = invasionSpawns(packs,slots,plan,m.inv,m.gd,0,4);
    const stats = formationStats(packs,plan,m.inv,0,slots);
    saw.push(spawns[0]);
    assert.equal(stats.traits.mon_main_slug,n);
    assert.equal(stats.tiers.mon_main_slug || 0,n===6 ? 2 : n===3 ? 1 : 0);
    assert.equal(spawns[0].count,packs[ids[0]]);
    const assist = buildUniteWave(m.gd, [{...spawns[0],counted:true}],1,90);
    assert.deepEqual(assist.spawns[0].invasionBonds,spawns[0].invasionBonds);
    assert.deepEqual(assist.spawns[0].stats,spawns[0].stats);
  }
  assert.ok(saw[2].stats.maxHp > saw[1].stats.maxHp);
  assert.ok(saw[3].stats.maxHp > saw[2].stats.maxHp);
  assert.equal(saw[0].count,saw[3].count);
});

test('seeded rooms have affordable openings, filter derived cards and resolve real leaks in assist', () => {
  const m = room();
  const enemies = Object.values(raw.enemies);
  const derived = new Set([...enemies.filter(e=>e.tokenOnly).map(e=>e.key),...enemies.flatMap(e=>e.summons || []),
    ...Object.values(raw.bosses).flatMap(b=>b.parts || [])]);
  let discounted = false;
  for (let seed=1; seed<=64; seed++) {
    const plan=prepareInvasion(m.inv,createRng(seed),m.gd);
    assert.equal(plan.cards[plan.starter].tier,1);
    assert.ok(plan.groups[plan.starter].cost<=plan.rounds[1].budget);
    for (const [id,g] of Object.entries(plan.groups)) {
      assert.ok(!derived.has(id) && g.size>=1 && g.size<=g.original);
      if (g.size < g.original) discounted=true;
    }
  }
  assert.ok(discounted);
  for (let seat=0;seat<4;seat++) m.edit(seat,{type:'ready', round:1, value:true},0);
  assert.equal(m.phase,'duel');
  m.tick(0,30000);
  assert.equal(m.phase,'assist');
  m.tick(0,30000);
  assert.equal(m.round,2);
  assert.ok(m.history[0].leaks.every(n=>n>0) && m.history[0].damage.every(n=>n>0));
});

test('the shop offers an affordable swap; the swap preserves position and stale edits preserve both groups', () => {
  let checked = 0;
  for (let seed = 1; seed <= 24; seed++) {
    const m = room(seed), p = m.players[0], out = m.plan.starter;
    const count = p.packs[out], limits = m.plan.rounds[1];
    const affordable = id => id !== out && m.tiers[id] === 1 &&
      m.plan.groups[id].cost <= limits.budget && m.plan.groups[id].original <= limits.capacity;
    if (!Object.keys(m.tiers).some(affordable)) continue;
    checked++;
    const id = p.enemyShop.offers.find(affordable);
    assert.ok(id);
    const action = { type:'replace', id, out, count, round:1 };
    assert.throws(() => m.edit(0,{...action,count:count+1},0));
    assert.deepEqual(p.packs,{[out]:count});
    const tile = m.plan.pen.tiles[6];
    m.edit(0,{type:'position',id:out,row:tile.r,col:tile.c,round:1},0);
    m.edit(0,action,0);
    assert.deepEqual(p.packs,{[id]:m.plan.groups[id].size});
    assert.equal(p.slots[6],id);
    assert.throws(() => m.edit(0,action,0));
  }
  assert.ok(checked > 0);
});

test('a timeout while enemies are still walking does not trigger assist or charge life', () => {
  const m = room();
  m.startFirst();
  for (const field of m.fields) {
    while (!field.enemies.length && !field.finished) field.step();
    field.forceEnd('timeout');
    assert.ok(field.result().perPlayer['console-1'].leaked.some(l => l.goalReached === false));
  }
  m.tick(1);
  assert.deepEqual(m.history[0].leaks,[0,0,0,0]);
  assert.deepEqual(m.history[0].damage,[0,0,0,0]);
});

test('an assist timeout does not bill monsters still walking or waiting to enter', () => {
  const m = room();
  m.startFirst();
  m.tick(0,30000);
  assert.equal(m.phase,'assist');
  for (const field of m.fields) field.forceEnd('timeout');
  m.tick(1);
  assert.ok(m.history[0].leaks.every(n => n > 0));
  assert.deepEqual(m.history[0].damage,[0,0,0,0]);
});

test('a host fills only empty seats with bots; living bots play both sides and ready every round', () => {
  const m = new DuoMatch(raw, 12);
  m.join(0);
  m.join(0);
  assert.throws(() => m.fillBots(1,0));
  m.fillBots(0,0);
  assert.deepEqual(m.view(0).bots,[false,false,true,true]);
  assert.deepEqual(m.view(0).ready,[false,false,true,true]);
  assert.throws(() => m.fillBots(0,0));
  for (let round=1;round<=3;round++) {
    assert.equal(m.phase,'prep');
    for (const seat of [2,3]) {
      const p = m.players[seat], f = m.view(seat);
      assert.ok(p.units.length && f.formation.count && p.ready);
      assert.ok(f.formation.used <= f.budget && f.formation.space <= f.capacity);
      assert.ok(p.units.every(u=>m.gd.tierOf(u.chessId)<=p.operatorShop.level));
      assert.ok(Object.keys(p.packs).every(id=>m.tiers[id]<=p.enemyShop.level));
    }
    for (const seat of [0,1]) m.edit(seat,{type:'ready',round,value:true},0);
    m.tick(0,30000);
    if (m.phase==='assist') m.tick(0,30000);
  }
  assert.ok(m.players[2].operatorShop.level>1 && m.players[2].enemyShop.level>1);
});

test('a back-row group actually enters combat at 45 seconds', () => {
  const m = room();
  const cell=m.plan.pen.tiles.find(t=>t.delay===45);
  m.edit(2,{type:'position',id:m.plan.starter,row:cell.r,col:cell.c,round:1},0);
  m.startFirst();
  const field=m.fields[0];
  while(field.time < 44.9) field.step();
  assert.equal(field.enemies.length,0);
  while(field.time < 45.1) field.step();
  assert.ok(field.enemies.length>0);
});
