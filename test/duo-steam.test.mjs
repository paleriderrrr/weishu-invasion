import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { startBrowser } from '../steam/browser.js';
import { guestRelay, hostRelay } from '../steam/relay.js';
import { createSteamSession } from '../steam/launcher.js';

function peers() {
  const clients = new Map();
  return id => {
    const endpoint = { inbox: [], accept: () => false };
    clients.set(id, endpoint);
    return {
      networkingMessages: {
        onSessionRequest(handler) {
          endpoint.accept = steamId64 => {
            let accepted = false;
            handler({ steamId64, accept() { accepted = true; }, reject() {} });
            return accepted;
          };
        },
        sendMessageToUser(peer, _flags, data, channel) {
          const target = clients.get(peer);
          if (target.accept(id)) target.inbox.push({ steamId64: id, data, channel });
        },
        receiveMessagesOnChannel(channel, limit) {
          assert(endpoint.inbox.every(msg => msg.channel === channel));
          return endpoint.inbox.splice(0, limit);
        },
      },
    };
  };
}

test('the local browser forwards only game actions to its Steam lobby host', async t => {
  const fake = peers(), host = fake(1n), guest = fake(2n), stranger = fake(3n);
  const upstream = createServer((req, res) => res.end('local asset ' + req.url));
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => upstream.close());
  const origin = 'http://127.0.0.1:' + upstream.address().port;
  const actions = [];
  const stop = hostRelay(host, peer => peer === 2n, (peer, action) => {
    actions.push([peer, action]);
    return { status: 200, data: { seat: 1, code: action.code, replay: 'x'.repeat(700000) } };
  });
  const client = guestRelay(guest, 1n);
  const browser = await startBrowser(origin, client.action);
  t.after(() => { browser.close(); client.close(); stop(); });
  const asset = await fetch(new URL('/duo/?room=ABCDEF', browser.url));
  assert.equal(await asset.text(), 'local asset /duo/?room=ABCDEF');

  stranger.networkingMessages.sendMessageToUser(1n, 8, Buffer.from('{"id":"1234567890abcdef","action":{"type":"join"}}'), 18673);
  const action = { type: 'join', code: 'ABCDEF' };
  const response = await fetch(new URL('/duo/api', browser.url), {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: browser.url.origin },
    body: JSON.stringify(action),
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.seat, 1);
  assert.equal(result.replay.length, 700000);
  assert.deepEqual(actions, [[2n, action]]);
});

test('Steam friend presence accepts the native join event and discovers the game room automatically', async t => {
  const fake = peers();
  const lobbyId = 109775241784875770n;
  const metadata = new Map(), presence = new Map();
  const events = { GameLobbyJoinRequested: 'lobby', GameRichPresenceJoinRequested: 'presence' };
  const members = [1n];
  let joinable = true;
  function player(id) {
    const handlers = new Map();
    const lobby = {
      id: lobbyId,
      setData(key, val) { metadata.set(key, val); return true; },
      getData: key => metadata.get(key),
      deleteData: key => metadata.delete(key),
      setJoinable: value => { joinable = value; return true; },
      getMembers: () => members.map(steamId64 => ({ steamId64 })),
      getOwner: () => ({ steamId64: 1n }),
      leave() { members.splice(members.indexOf(id), 1); },
    };
    return {
      ...fake(id),
      emit: (event, payload) => handlers.get(event)?.(payload),
      localplayer: { getSteamId: () => ({ steamId64: id }), setRichPresence: (key, value) => presence.set(key, value) },
      matchmaking: {
        async createLobby(type, size) { assert.equal(type, 1); assert.equal(size, 4); return lobby; },
        async joinLobby(idToJoin) {
          assert.equal(idToJoin, lobbyId);
          assert(joinable);
          members.push(id);
          return lobby;
        },
      },
      callback: {
        register(type, callback) {
          handlers.set(type, callback);
          return { disconnect: () => handlers.delete(type) };
        },
      },
    };
  }
  const calls = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const action = JSON.parse(body);
    calls.push(action);
    const seat = action.type === 'create' ? 0 : 1;
    res.end(JSON.stringify(action.type === 'leave' ? { left: true } : { seat, phase: 'waiting', code: 'ABCDEF' }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const host = createSteamSession(player(1n), events, origin);
  const guestClient = player(2n);
  const guest = createSteamSession(guestClient, events, origin);
  t.after(() => { guest.close(); host.close(); });
  assert.deepEqual(guest.status(), { role: 'idle', room: null });
  await host.action({ type: 'create', format: '2v2' });
  assert(joinable);
  assert.equal(presence.get('connect'), '+weishu_duo_lobby ' + lobbyId);
  guestClient.emit('presence', { connect: '+something_else ' + lobbyId });
  assert.equal(guest.status().role, 'idle');
  guestClient.emit('presence', { connect: presence.get('connect') });
  for (let i = 0; guest.status().role !== 'guest' && i < 20; i++) await delay(5);
  const browser = await startBrowser(origin, guest.action, guest.status);
  t.after(browser.close);
  const session = await fetch(new URL('/steam/session', browser.url));
  assert.deepEqual(await session.json(), { role: 'guest', room: 'ABCDEF' });
  const joined = await guest.action({ type: 'join', code: guest.status().room });
  assert.equal(joined.data.seat, 1);
  assert.deepEqual(calls.map(call => call.type), ['create', 'join']);
  await guest.action({ type: 'leave', code: guest.status().room });
  assert.deepEqual(guest.status(), { role: 'idle', room: null });
  await host.action({ type: 'leave', code: 'ABCDEF' });
  assert.equal(presence.get('connect'), '');
  assert.equal(joinable, false);
});
