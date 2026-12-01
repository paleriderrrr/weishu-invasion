import { Worker, MessageChannel } from 'node:worker_threads';
import { sendJson } from '../http/common.js';

export function duoRouter() {
  let worker;
  return async function handle(req, res) {
    const reply = (status, data) => sendJson(req, res, status, data);
    if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json')
      return reply(400, { error: 'REQUEST' });
    if (req.headers.origin) {
      const origin = URL.canParse(req.headers.origin) ? new URL(req.headers.origin) : null;
      if (!origin || !['http:', 'https:'].includes(origin.protocol) || origin.host !== req.headers.host)
        return reply(403, { error: 'REQUEST' });
    }
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 64 * 1024) return reply(413, { error: 'REQUEST' });
    }
    let a;
    try {
      a = JSON.parse(body);
    } catch {
      return reply(400, { error: 'REQUEST' });
    }
    const key = req.headers['x-duo-seat'];
    if (!a || typeof a !== 'object' || typeof key !== 'string' || !/^[a-f0-9]{48}$/.test(key))
      return reply(400, { error: 'REQUEST' });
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
    const { port1, port2 } = new MessageChannel();
    const result = await new Promise((resolve, reject) => {
      port1.once('message', resolve);
      port1.once('close', () => reject(new Error('Duo host stopped')));
      worker.postMessage({ a, key, port: port2 }, [port2]);
    });
    reply(result.status, result.data);
  };
}
