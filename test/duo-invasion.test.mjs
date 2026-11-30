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
  m.edit(0, { type:'position', id, slot:5, round:1 }, 100_001);
  assert.equal(m.view(0).slots[5], id);
  assert.equal(p.units.length, 1);
  assert.equal(m.players[1].slots[0], id);
  assert.throws(() => m.edit(0, {type:'position', id, slot:8, round:1}, 0));
  p.enemyShop.funds = 100;
  m.edit(0, {type:'upgrade', side:'enemy', level:1, round:1}, 0);
  assert.equal(p.operatorShop.level,1);
  assert.equal(p.enemyShop.level,2);
  assert.equal(m.hp[0],m.gd.startLp(m.openingBands()[0]));
});

test('fixed group sizes, separate gates, whole-group order and swaps reach the battle wave', () => {
  const m = room(), ids = Object.keys(m.tiers).slice(0, 2), [a,b] = ids;
  const packs = Object.fromEntries(ids.map(id => [id, 2*m.plan.groups[id].size]));
  const wave = slots => invasionSpawns(packs, slots, m.plan, m.inv, m.gd, 2, 7);
  const first = wave([a,b]), swapped = wave([b,null,null,a]);
  for (const [out, order] of [[first,[a,b]], [swapped,[b,a]]]) {
    assert.deepEqual(out.spawns.map(s => s.enemyKey), order);
    const [up,down] = out.spawns;
    assert.equal(up.invasionBonds.gate,'upper');
    assert.equal(down.invasionBonds.gate,'lower');
    assert.ok(up.time+(up.count-1)*up.interval < down.time);
    assert.deepEqual(out.routes[down.routeIndex].start,[9,10]);
    for (const spawn of out.spawns) assert.equal(spawn.count, packs[spawn.enemyKey]);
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
    m.edit(0,{type:'position',id:out,slot:6,round:1},0);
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

test('heavy groups occupy more of the reference wave window, including when placed last', () => {
  const m = room(), ids = Object.keys(m.plan.cards);
  const [a,b] = ids;
  const plan = { ...m.plan, groups: { ...m.plan.groups } };
  const packs = { [a]:1, [b]:1 };
  plan.groups[a] = {size:1,original:1,cost:25,normalization:1};
  plan.groups[b] = {...plan.groups[a]};
  const wave = slots => invasionSpawns(packs,slots,plan,m.inv,m.gd,0,7).spawns;
  const cheap = wave([a,b]);
  plan.groups[b] = {...plan.groups[b],cost:1500};
  for (const slots of [[a,b],[b,a]]) {
    const result = wave(slots);
    assert.ok(result[1].time > cheap[1].time + 5);
    assert.deepEqual(result.map(s => s.count),[1,1]);
    assert.deepEqual(result.map(s => s.enemyKey),slots);
  }
});
