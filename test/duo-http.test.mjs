import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { startServer } from '../game/server/index.js';

test('independent clients join via the same direct game server and recover their seats', async t => {
  const server = await startServer({ host: '127.0.0.1', port: 0, quiet: true, studio: false, assetIndex: false });
  t.after(() => server.close());
  const url = new URL('/duo/api', server.url);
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
