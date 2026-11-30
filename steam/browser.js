import { createServer, request } from 'node:http';

export const MAX_REQUEST = 64 * 1024;

function reply(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

export async function startBrowser(origin, gameAction, readSession) {
  let url;
  const server = createServer(async (req, res) => {
    if (req.headers.host !== url.host || (req.headers.origin && req.headers.origin !== url.origin)) {
      return reply(res, 403, { error: 'REQUEST' });
    }
    if (req.method === 'GET' && req.url === '/steam/session' && readSession) {
      return reply(res, 200, readSession());
    }
    if (req.method === 'POST' && req.url === '/duo/api') {
      if (req.headers['content-type'] !== 'application/json') return reply(res, 400, { error: 'REQUEST' });
      try {
        const parts = [];
        let length = 0;
        for await (const part of req.iterator({ destroyOnReturn: false })) {
          length += part.length;
          if (length > MAX_REQUEST) return reply(res, 413, { error: 'REQUEST' });
          parts.push(part);
        }
        let action;
        try { action = JSON.parse(Buffer.concat(parts)); }
        catch { return reply(res, 400, { error: 'REQUEST' }); }
        if (!action || typeof action.type !== 'string') return reply(res, 400, { error: 'REQUEST' });
        const result = await gameAction(action);
        return reply(res, result.status, result.data);
      } catch {
        return reply(res, 503, { error: 'REQUEST' });
      }
    }
    if (!['GET', 'HEAD'].includes(req.method)) return reply(res, 405, { error: 'REQUEST' });
    const upstream = request(origin, {
      method: req.method, path: req.url, headers: { ...req.headers, host: new URL(origin).host },
    }, response => {
      res.writeHead(response.statusCode, response.headers);
      response.pipe(res);
    });
    upstream.once('error', () => {
      if (res.headersSent) res.destroy();
      else reply(res, 502, { error: 'REQUEST' });
    });
    res.once('close', () => upstream.destroy());
    upstream.end();
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  url = new URL('http://127.0.0.1:' + server.address().port);
  return { url, close: () => { server.close(); server.closeAllConnections(); } };
}
