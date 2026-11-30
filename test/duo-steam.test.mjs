import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { startBrowser } from '../steam/browser.js';
import { guestRelay, hostRelay } from '../steam/relay.js';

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
