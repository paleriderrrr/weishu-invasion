import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import test from 'node:test';
import { startServer } from '../game/server/index.js';
import { DUO_COMBAT_PROTOCOL, DUO_LAUNCH_PORT } from '../game/shared/duo.js';

test('independent clients join via the same direct game server and recover their seats', async t => {
  const server = await startServer({ host: '127.0.0.1', port: 0, quiet: true, studio: false, assetIndex: false });
  t.after(() => server.close());
  const url = new URL('/duo/api', server.url);
  const content = await fetch(new URL('/duo/native/operator/content', server.url));
  assert.equal(content.headers.get('X-Weishu-Duo-Combat'), String(DUO_COMBAT_PROTOCOL));
  assert.match((await content.json()).cs, /^[0-9a-f]{64}$/);
  const screen = await fetch(new URL('/duo/operator-screen', server.url));
  const html = await screen.text();
  assert.doesNotMatch(html, /https:\/\/fonts\.(?:googleapis|gstatic)\.com/);
  const [, importMap] = html.match(/<script type="importmap">([\s\S]*?)<\/script>/);
  assert.equal(JSON.parse(importMap).imports['/sim/'], '/duo/native/operator/server/sim/');
  const hash = createHash('sha256').update(importMap.replace(/\r\n?/g, '\n')).digest('base64');
  assert.ok(screen.headers.get('Content-Security-Policy').includes(`'sha256-${hash}'`));
  const keys = Array.from({ length: 4 }, () => randomBytes(24).toString('hex'));
  async function action(seat, body, origin = url.origin) {
    const r = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Duo-Seat': keys[seat], Origin: origin },
      body: JSON.stringify(body), signal: AbortSignal.timeout(8000),
    });
    return { status: r.status, body: await r.json() };
  }
  const created = await action(0, { type: 'create', format: '2v2' });
  assert.equal(created.status, 200);
  const { code } = created.body;
  assert.match(code, /^[0-9A-F]{6}$/);
  const joined = await action(1, { type: 'join', code });
  assert.equal(joined.body.seat, 1);
  assert.equal(joined.body.ready.length, 2);
  const retry = await action(1, { type: 'join', code });
  assert.equal(retry.body.seat, 1);
  assert.equal(retry.body.ready.length, 2);
  assert.equal((await action(2, { type: 'view', code })).status, 403);
  for (const origin of ['null', 'https://example.invalid']) {
    const rejected = await action(2, { type: 'join', code }, origin);
    assert.deepEqual(rejected, { status: 403, body: { error: 'REQUEST' } });
  }
  for (const seat of [2, 3]) assert.equal((await action(seat, { type: 'join', code })).body.seat, seat);
  const views = await Promise.all(keys.map((_, seat) => action(seat, { type: 'view', code })));
  for (const [seat, view] of views.entries()) {
    assert.equal(view.status, 200);
    assert.equal(view.body.seat, seat);
    assert.deepEqual(view.body.bots, [false, false, false, false]);
    assert.equal(view.body.operator.pub.phase, 'INFO_CHECK');
  }
  for (const [seat, view] of views.entries()) {
    const left = await action(seat, { type: 'operator', intent: 'g.leave', code, round: view.body.round });
    assert.deepEqual(left, { status: 200, body: { left: true } });
  }
  assert.equal((await action(0, { type: 'view', code })).status, 404);
});

test('the public room service redirects invites and streams state without serving the game', async t => {
  const server = await startServer({ host: '127.0.0.1', port: 0, quiet: true, studio: false, assetIndex: false, duoHome: true, duoRoomsOnly: true });
  t.after(() => server.close());
  assert.equal(server.wss, null);
  const invite = await fetch(server.url + '/duo/?room=abc123&redirect=https://example.invalid', { redirect: 'manual' });
  assert.equal(invite.status, 302);
  assert.equal(invite.headers.get('location'), `http://127.0.0.1:${DUO_LAUNCH_PORT}/duo/?room=ABC123`);
  assert.equal(await invite.text(), '');
  assert.equal((await fetch(server.url + '/duo/?room=invalid', { redirect: 'manual' })).status, 400);
  const files = ['/duo/operator-screen', '/duo/combatWorker.js', '/duo/native/operator/data/local-assets.json',
    '/assets/icon.png', '/data/chess.json', '/shared/duo.js', '/sim/spec.js', '/fonts/fonts.css'];
  for (const route of files) {
    const response = await fetch(server.url + route);
    assert.equal(response.status, 404, route);
  }
  const content = await fetch(server.url + '/duo/native/operator/content');
  assert.equal(content.headers.get('X-Weishu-Duo-Combat'), String(DUO_COMBAT_PROTOCOL));
  assert.match((await content.json()).cs, /^[0-9a-f]{64}$/);
  const keys = [0, 1, 2].map(() => randomBytes(24).toString('hex'));
  const send = async (seat, action) => {
    const response = await fetch(server.url + '/duo/api', {
      method: 'POST', headers: { 'X-Duo-Seat': keys[seat], 'Content-Type': 'application/json' },
      body: JSON.stringify(action),
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  const created = await send(0, { type: 'create', format: '2v2' });
  const url = server.url + '/duo/events?room=' + created.code;
  const rejected = await fetch(url, { headers: { 'X-Duo-Seat': keys[2] } });
  assert.equal(rejected.status, 403);
  assert.deepEqual(await rejected.json(), { error: 'SEAT' });
  async function open() {
    const ctrl = new AbortController();
    t.after(() => ctrl.abort());
    const res = await fetch(url, {
      headers: { 'X-Duo-Seat': keys[0], 'Accept-Encoding': 'gzip' },
      signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(5000)]),
    });
    assert.match(res.headers.get('content-type'), /^text\/event-stream/);
    assert.equal(res.headers.get('content-encoding'), 'gzip');
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    return {
      close: () => ctrl.abort(),
      async next() {
        for (;;) {
          const end = buffer.indexOf('\n\n');
          if (end >= 0) {
            const event = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            if (event.startsWith('data: ')) return JSON.parse(event.slice(6));
          } else {
            const chunk = await reader.read();
            assert.equal(chunk.done, false);
            buffer += chunk.value;
          }
        }
      },
    };
  }
  const stream = await open();
  const before = await stream.next();
  assert.equal(before.stateVersion, created.stateVersion);
  const guest = await send(1, { type: 'join', code: created.code });
  const updated = await stream.next();
  assert.equal(updated.stateVersion, guest.stateVersion);
  assert.equal(updated.ready.length, 2);
  stream.close();
  const resumed = await open();
  assert.deepEqual(await resumed.next(), updated);
  await send(1, { type: 'leave', code: created.code });
  assert.equal((await resumed.next()).ready.length, 1);
  resumed.close();
});
