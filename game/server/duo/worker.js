import { parentPort } from 'node:worker_threads';
import { randomBytes } from 'node:crypto';
import { setData, getVersionData } from '../data.js';
import { LOBBY_DEFAULT_VERSION } from '../../shared/versions.js';
import { DEFAULT_FORMAT, MATCH_SEATS } from '../../shared/duo.js';
import { setData as setOps, getVersionData as opsData } from '../../../game_ops/server/data.js';

// As in the version match host, install the season before loading simulation content.
process.env.OPS_MODE = '1';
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
      if (now - room.seen > 30 * 60_000) { room.match.dispose(); rooms.delete(code); }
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
    const format = a.format ?? DEFAULT_FORMAT;
    if (typeof format !== 'string' || !Object.hasOwn(MATCH_SEATS, format)) return reply(400, { error: 'ACTION' });
    code = [...rooms].find(([, r]) => r.keys[0] === key && r.match.format === format)?.[0];
    if (!code) {
      if (rooms.size >= 12) return reply(429, { error: 'FULL' });
      do {
        code = randomBytes(3).toString('hex').toUpperCase();
      } while (rooms.has(code));
      rooms.set(code, { match: new DuoMatch(undefined, undefined, format), keys: [], seen: Date.now() });
      startClock();
    }
  }
  const room = rooms.get(code);
  if (!room) return reply(404, { error: 'ROOM' });
  const { match, keys } = room;
  let seat = keys.indexOf(key);
  try {
    if (seat < 0 && ['create', 'join'].includes(a.type)) {
      seat = match.join(Date.now(), false, a.profile);
      keys.push(key);
    }
    if (seat < 0) return reply(403, { error: 'SEAT' });
    room.seen = Date.now();
    if (a.type === 'leave' && match.phase === 'waiting') {
      keys.splice(seat, 1);
      match.leaveWaiting(seat);
      if (!keys.length) rooms.delete(code);
      return reply(200, { left: true });
    }
    if (a.type === 'fillBots') match.fillBots(seat, Date.now());
    else if (!['create', 'join', 'view'].includes(a.type)) match.edit(seat, a, Date.now());
    if (a.type === 'operator' && a.intent === 'g.leave') {
      keys[seat] = null;
      if (keys.every(k => !k)) { match.dispose(); rooms.delete(code); }
      return reply(200, { left: true });
    }
    const data = { code, ...match.view(seat, a.cursor) };
    if (['create', 'join'].includes(a.type)) {
      data.catalog = match.catalog();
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
