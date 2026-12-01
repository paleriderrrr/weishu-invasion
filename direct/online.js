import { readFile } from 'node:fs/promises';
import https from 'node:https';
import { fileURLToPath } from 'node:url';
import { siteCsp } from '../game/server/http/csp.js';
import { getOperatorVersions } from '../game/server/duo/static.js';
import { DUO_COMBAT_PROTOCOL } from '../game/shared/duo.js';
import { LOBBY_DEFAULT_VERSION } from '../game/shared/versions.js';

const origin = 'https://blogmotel.top';
const publicDir = fileURLToPath(new URL('../game/public/', import.meta.url));
const csp = siteCsp(publicDir);

export async function supportsOnlineRooms() {
  try {
    const response = await fetch(new URL('/duo/native/operator/content', origin), { signal: AbortSignal.timeout(4000) });
    if (!response.ok || response.headers.get('X-Weishu-Duo-Combat') !== String(DUO_COMBAT_PROTOCOL)) return false;
    const remote = await response.json();
    return remote.cs === (await getOperatorVersions()).csOf(LOBBY_DEFAULT_VERSION);
  } catch {
    return false;
  }
}

export async function enableOnlineRooms(app) {
  const local = new URL(app.url);
  const page = (await readFile(new URL('../game/public/duo/index.html', import.meta.url), 'utf8'))
    .replace('</head>', '<meta name="duo-invite-origin" content="' + origin + '" />\n</head>');
  const body = Buffer.from(page);
  const [serve] = app.server.listeners('request');
  app.server.removeListener('request', serve);
  app.server.on('request', (req, res) => {
    const url = new URL(req.url, local);
    const events = url.pathname === '/duo/events' && req.method === 'GET';
    const action = url.pathname === '/duo/api' && req.method === 'POST';
    if (!events && !action) {
      if (url.pathname !== '/duo/' || !['GET', 'HEAD'].includes(req.method)) return serve(req, res);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': csp,
        'Content-Length': body.length, 'Cache-Control': 'no-cache',
      });
      return res.end(req.method === 'HEAD' ? undefined : body);
    }
    if (req.headers.host !== local.host || (req.headers.origin && req.headers.origin !== local.origin)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'REQUEST' }));
    }
    const dest = new URL(url.pathname + url.search, origin);
    const headers = { Origin: origin };
    for (const name of ['x-duo-seat', 'accept', 'accept-encoding', 'content-type', 'content-length']) {
      if (req.headers[name] !== undefined) headers[name] = req.headers[name];
    }
    const upstream = https.request(dest, { method: req.method, headers }, reply => {
      const out = {};
      for (const name of ['content-type', 'content-encoding', 'content-length', 'cache-control', 'vary']) {
        if (reply.headers[name] !== undefined) out[name] = reply.headers[name];
      }
      res.writeHead(reply.statusCode, out);
      if (events) res.flushHeaders();
      reply.once('error', () => res.destroy());
      reply.pipe(res);
    });
    upstream.once('error', () => {
      if (res.destroyed) return;
      if (res.headersSent) return res.destroy();
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'REQUEST' }));
    });
    res.once('close', () => { if (!res.writableFinished) upstream.destroy(); });
    req.pipe(upstream);
  });
  return origin;
}
