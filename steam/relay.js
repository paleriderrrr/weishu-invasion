import { randomBytes } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { MAX_REQUEST } from './browser.js';

// Spacewar is shared by other developers. Keep this protocol on its own channel.
const channel = 18673;
const reliableNoNagle = 8 | 1;
const maxPacket = 512 * 1024;
const maxResponse = 8 * 1024 * 1024;
const requestTooLarge = { status: 413, data: { error: 'REQUEST' } };
const unavailable = { status: 503, data: { error: 'REQUEST' } };
const envelope = (id, result) => gzipSync(JSON.stringify({ id, result }), { level: 1 });

function listen(client, accepts, onPacket) {
  const net = client.networkingMessages;
  net.onSessionRequest(req => {
    if (accepts(req.steamId64)) req.accept();
    else req.reject();
  });
  const timer = setInterval(() => {
    for (const msg of net.receiveMessagesOnChannel(channel, 16)) {
      if (accepts(msg.steamId64)) onPacket(msg.steamId64, msg.data);
    }
  }, 25);
  return {
    send: (peer, data) => net.sendMessageToUser(peer, reliableNoNagle, data, channel),
    close() { clearInterval(timer); },
  };
}

export function hostRelay(client, isMember, actionForPeer) {
  const inflight = new Set();
  const relay = listen(client, isMember, (peer, packet) => {
    if (packet.length > MAX_REQUEST + 128 || inflight.has(peer)) return;
    let m;
    try { m = JSON.parse(packet); } catch { return; }
    if (typeof m?.id !== 'string' || !/^[0-9a-f]{16}$/.test(m.id) || typeof m.action?.type !== 'string') return;
    inflight.add(peer);
    Promise.resolve().then(() => actionForPeer(peer, m.action)).catch(() => unavailable).then(result => {
      if (!isMember(peer)) return;
      const body = envelope(m.id, result);
      relay.send(peer, body.length <= maxPacket ? body : envelope(m.id, requestTooLarge));
    }).catch(() => {}).finally(() => inflight.delete(peer));
  });
  return relay.close;
}

export function guestRelay(client, host) {
  const waiting = new Map();
  const relay = listen(client, peer => peer === host, (_peer, packet) => {
    try {
      const { id, result } = JSON.parse(gunzipSync(packet, { maxOutputLength: maxResponse }));
      if (Number.isInteger(result?.status) && result.status >= 200 && result.status <= 599) waiting.get(id)?.finish(result);
    } catch { /* An unrelated or invalid packet does not resolve a pending request. */ }
  });
  return {
    action(action) {
      if (waiting.size >= 8) return Promise.resolve(unavailable);
      const id = randomBytes(8).toString('hex'), packet = Buffer.from(JSON.stringify({ id, action }));
      if (packet.length > MAX_REQUEST + 128) return Promise.resolve(requestTooLarge);
      return new Promise(resolve => {
        const finish = result => {
          clearTimeout(timer);
          waiting.delete(id);
          resolve(result);
        };
        const timer = setTimeout(() => finish(unavailable), 5500);
        waiting.set(id, { finish });
        try { relay.send(host, packet); } catch { finish(unavailable); }
      });
    },
    close() {
      relay.close();
      for (const job of waiting.values()) job.finish(unavailable);
    },
  };
}
