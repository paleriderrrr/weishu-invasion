import { parentPort } from 'node:worker_threads';
import { randomBytes } from 'node:crypto';
import { setData, getVersionData } from '../data.js';
import { LOBBY_DEFAULT_VERSION, versionById } from '../../shared/versions.js';
import { setData as setOps, getVersionData as opsData } from '../../../game_ops/server/data.js';

// As in the version match host, install the season before loading simulation content.
setData(getVersionData(LOBBY_DEFAULT_VERSION));
setOps(opsData(LOBBY_DEFAULT_VERSION));
const { DuoMatch, DuelError } = await import('./match.js');

const rooms = new Map();
let timer;
function startClock() {
  if (timer) return;
  timer = setInterval(() => {
    const now = Date.now();
    for (const [code, room] of rooms) {
      if (now - room.seen > 30 * 60_000) rooms.delete(code);
      else room.match.tick(now);
    }
    if (!rooms.size) {
      clearInterval(timer);
      timer = null;
    }
  }, 100);
  timer.unref();
}
function dispatch(a, key) {
  const reply = (status, data) => ({ status, data });
  let code = a.code;
  if (a.type === 'create') {
    code = [...rooms].find(([, r]) => r.keys[0] === key)?.[0];
    if (!code) {
      if (rooms.size >= 12) return reply(429, { error: 'FULL' });
      do {
        code = randomBytes(3).toString('hex').toUpperCase();
      } while (rooms.has(code));
      rooms.set(code, { match: new DuoMatch(), keys: [], seen: Date.now() });
      startClock();
    }
  }
  const room = rooms.get(code);
  if (!room) return reply(404, { error: 'ROOM' });
  const { match, keys } = room;
  let seat = keys.indexOf(key);
  try {
    if (seat < 0 && ['create', 'join'].includes(a.type)) {
      seat = match.join(Date.now());
      keys.push(key);
    }
    if (seat < 0) return reply(403, { error: 'SEAT' });
    room.seen = Date.now();
    if (a.type === 'leave' && match.phase === 'waiting') {
      keys.splice(seat, 1);
      match.players.splice(seat, 1);
      if (!keys.length) rooms.delete(code);
      return reply(200, { left: true });
    }
    if (a.type === 'fillBots') match.fillBots(seat, Date.now());
    else if (!['create', 'join', 'view'].includes(a.type)) match.edit(seat, a, Date.now());
    const data = { code, ...match.view(seat, a.fieldId, a.since) };
    if (['create', 'join'].includes(a.type)) {
      data.catalog = {
        traits: Object.fromEntries(match.inv.bondIds.map(id => {
          const bond = match.inv.bond(id, match.plan.overrides);
          return [id, { name: bond.name, desc: bond.desc, thresholds: bond.thresholds }];
        })),
        versionDir: versionById(LOBBY_DEFAULT_VERSION).dir,
        stages: { operator: match.scenario.stageId, monster: match.inv.mode.stages[0] },
        pen: match.plan.pen,
        tiles: match.base.maps[0],
        bands: match.bands.map((id) => ({ id, name: match.gd.band(id).name, hp: match.gd.startLp(id) })),
        ops: match.ops.map((id) => ({ id, name: match.raw.chess[id].name, tier: match.gd.tierOf(id) })),
        enemies: Object.keys(match.tiers).map((id) => ({
          id,
          chessId: match.plan.cards[id].chessId,
          tier: match.tiers[id],
          group: match.plan.groups[id],
          name: match.plan.cards[id].name,
          bonds: match.plan.cards[id].bonds,
        })),
      };
    }
    return reply(200, data);
  } catch (e) {
    if (e instanceof DuelError || e.code === 'PLUGIN_STUDIO_CONSOLE_SCENARIO')
      return reply(409, { error: e instanceof DuelError ? e.message : 'TILE' });
    throw e;
  }
}
parentPort.on('message', ({ a, key, port }) => {
  try {
    port.postMessage(dispatch(a, key));
  } catch (error) {
    console.error('[duo]', error);
    port.postMessage({ status: 500, data: { error: 'REQUEST' } });
  } finally {
    port.close();
  }
});
