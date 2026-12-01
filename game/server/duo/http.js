import { Worker, MessageChannel } from 'node:worker_threads';
import { constants, createGzip } from 'node:zlib';
import { sendJson } from '../http/common.js';

export function duoRouter() {
  let worker;
  function startWorker(req) {
    if (!worker) {
      const current = new Worker(new URL('./worker.js', import.meta.url));
      const terminate = () => current.terminate();
      const server = req.socket.server;
      server?.once('close', terminate);
      current.on('error', (error) => console.error('[duo]', error));
      current.once('exit', () => {
        server?.off('close', terminate);
        if (worker === current) worker = null;
      });
      current.unref();
      worker = current;
    }
    return worker;
  }
  function open(req, a, key) {
    const { port1, port2 } = new MessageChannel();
    startWorker(req).postMessage({ a, key, port: port2 }, [port2]);
    return port1;
  }
  function events(req, res, key, query) {
    const params = new URLSearchParams(query);
    const code = params.get('room');
    if (!/^[0-9A-F]{6}$/.test(code || '')) return sendJson(req, res, 400, { error: 'REQUEST' });
    const cursor = params.has('cursor') ? Number(params.get('cursor')) : null;
    const port = open(req, { type: 'subscribe', code, cursor }, key);
    let output, gzip, heartbeat;
    res.once('close', () => { clearInterval(heartbeat); port.close(); gzip?.destroy(); });
    port.once('close', () => {
      if (res.destroyed || res.writableEnded) return;
      if (output) output.end();
      else sendJson(req, res, 503, { error: 'REQUEST' });
    });
    function write(chunk) {
      if (output.writableLength + res.writableLength > 512 * 1024) res.destroy();
      else output.write(chunk);
    }
    port.on('message', ({ status, data }) => {
      if (!output) {
        if (status !== 200) { sendJson(req, res, status, data); port.close(); return; }
        const compressed = /(?:^|,\s*)gzip(?:\s*,|$)/i.test(req.headers['accept-encoding'] || '');
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          'X-Accel-Buffering': 'no',
          ...(compressed ? { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' } : {}),
        });
        res.flushHeaders();
        if (compressed) {
          gzip = createGzip({ flush: constants.Z_SYNC_FLUSH });
          gzip.once('error', () => res.destroy());
          gzip.pipe(res);
        }
        output = gzip || res;
        heartbeat = setInterval(() => write(': ping\n\n'), 3000);
        heartbeat.unref();
      }
      write('data: ' + JSON.stringify(data) + '\n\n');
    });
  }
  return async function handle(req, res, query) {
    const reply = (status, data) => sendJson(req, res, status, data);
    if (req.headers.origin) {
      const origin = URL.canParse(req.headers.origin) ? new URL(req.headers.origin) : null;
      if (!origin || !['http:', 'https:'].includes(origin.protocol) || origin.host !== req.headers.host)
        return reply(403, { error: 'REQUEST' });
    }
    const key = req.headers['x-duo-seat'];
    if (typeof key !== 'string' || !/^[a-f0-9]{48}$/.test(key)) return reply(400, { error: 'REQUEST' });
    if (query !== undefined && req.method === 'GET') return events(req, res, key, query);
    if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json')
      return reply(400, { error: 'REQUEST' });
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 64 * 1024) return reply(413, { error: 'REQUEST' });
    }
    let a;
    try { a = JSON.parse(body); } catch { return reply(400, { error: 'REQUEST' }); }
    if (!a || typeof a !== 'object' || a.type === 'subscribe') return reply(400, { error: 'REQUEST' });
    const port = open(req, a, key);
    const result = await new Promise((resolve, reject) => {
      port.once('message', resolve);
      port.once('close', () => reject(new Error('Duo host stopped')));
    });
    reply(result.status, result.data);
  };
}
