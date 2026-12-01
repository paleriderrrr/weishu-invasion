import { parentPort } from 'node:worker_threads';
import { randomBytes } from 'node:crypto';
import { setData, getVersionData } from '../data.js';
import { LOBBY_DEFAULT_VERSION } from '../../shared/versions.js';
import { DEFAULT_FORMAT, MATCH_SEATS } from '../../shared/duo.js';
import { setData as setOps, getVersionData as opsData } from '../../../game_ops/server/data.js';
import { getOperatorVersions } from './static.js';

// As in the version match host, install the season before loading simulation content.
process.env.OPS_MODE = '1';
setData(getVersionData(LOBBY_DEFAULT_VERSION));
setOps(opsData(LOBBY_DEFAULT_VERSION));
const { DuoMatch, DuelError } = await import('./match.js');
const cs = (await getOperatorVersions()).csOf(LOBBY_DEFAULT_VERSION);
if (!cs) throw Error('Duo operator content is unavailable');

const rooms = new Map();
let timer;
function snapshot(room, key, cursor) {
  const seat = room.keys.indexOf(key);
  if (seat < 0) return null;
  return { code: room.code, stateVersion: room.version, ...room.match.view(seat, cursor) };
}

function publish(room) {
  if (!room.dirty) return;
  room.dirty = false;
  room.version++;
  for (const [key, stream] of room.streams) {
    const data = snapshot(room, key, stream.cursor);
    if (!data) {
      stream.port.postMessage({ status: 403, data: { error: 'SEAT' } });
      stream.port.close();
      room.streams.delete(key);
      continue;
    }
    stream.cursor = data.operator?.cursor;
    stream.port.postMessage({ status: 200, data });
  }
}

function closeRoom(room) {
  for (const stream of room.streams.values()) stream.port.close();
  room.match.dispose();
  rooms.delete(room.code);
}

function startClock() {
  if (timer) return;
  timer = setInterval(() => {
    const now = Date.now();
    for (const room of rooms.values()) {
      if (room.streams.size) room.seen = now;
      if (now - room.seen > 30 * 60_000) closeRoom(room);
      else {
        room.match.tick(now);
        publish(room);
      }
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
      const match = new DuoMatch(undefined, undefined, format, { cs });
      const room = { code, match, keys: [], streams: new Map(), seen: Date.now(), version: 0, dirty: true };
      match.onUpdate = () => { room.dirty = true; };
      rooms.set(code, room);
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
      match.setConnected(seat, false);
    }
    if (seat < 0) return reply(403, { error: 'SEAT' });
    room.seen = Date.now();
    if (a.type === 'battleResult') {
      match.report(seat, a, room.seen);
      publish(room);
      return reply(200, { ok: true });
    }
    if (a.type === 'leave' || (['operator', 'monster'].includes(a.type) && a.intent === 'g.leave')) {
      if (match.phase === 'waiting') {
        match.leaveWaiting(seat);
        keys.splice(seat, 1);
      } else {
        match.leaveMatch(seat, Date.now());
        keys[seat] = null;
      }
      room.dirty = true;
      publish(room);
      if (keys.every(k => !k)) closeRoom(room);
      return reply(200, { left: true });
    }
    if (a.type === 'fillBots') match.fillBots(seat, Date.now());
    else if (!['create', 'join', 'view'].includes(a.type)) match.edit(seat, a, Date.now());
    if (a.type !== 'view') room.dirty = true;
    publish(room);
    const data = snapshot(room, key, a.cursor);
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

function subscribe(a, key, port) {
  const room = rooms.get(a.code);
  const seat = room?.keys.indexOf(key) ?? -1;
  if (seat < 0) {
    port.postMessage(room ? { status: 403, data: { error: 'SEAT' } } : { status: 404, data: { error: 'ROOM' } });
    port.close();
    return;
  }
  room.match.setConnected(seat, true);
  publish(room);
  const data = snapshot(room, key, a.cursor);
  const previous = room.streams.get(key);
  if (previous) {
    previous.port.postMessage({ status: 403, data: { error: 'SEAT' } });
    previous.port.close();
  }
  const stream = { port, cursor: data.operator?.cursor };
  room.streams.set(key, stream);
  port.once('close', () => {
    if (room.streams.get(key) !== stream) return;
    room.streams.delete(key);
    if (room.keys.includes(key) && rooms.has(room.code)) room.match.setConnected(room.keys.indexOf(key), false);
  });
  port.postMessage({ status: 200, data });
}

parentPort.on('message', ({ a, key, port }) => {
  if (a.type === 'subscribe') {
    try { subscribe(a, key, port); }
    catch (error) { console.error('[duo]', error); port.close(); }
    return;
  }
  try {
    port.postMessage(dispatch(a, key));
  } catch (error) {
    console.error('[duo]', error);
    port.postMessage({ status: 500, data: { error: 'REQUEST' } });
  } finally {
    port.close();
  }
});
