import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createStaticHandler } from '../http/static.js';
import { LOBBY_DEFAULT_VERSION, versionById } from '../../shared/versions.js';

const handlers = new Map();

// Keep public/js and shared as siblings, as they are in each original client.
export async function serveDuoNative(req, res, rawPath, query) {
  const screen = /^\/duo\/(monster|operator)-screen$/.exec(rawPath);
  if (screen) {
    const side = screen[1];
    const original = await readFile(new URL(side === 'operator' ? '../../../game_ops/public/index.html' : '../../public/index.html', import.meta.url), 'utf8');
    const shell = original.replaceAll('href="/css/', 'href="/duo/native/' + side + '/public/css/')
      .replaceAll('/js/main.js', '/duo/' + side + '.js');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(req.method === 'HEAD' ? undefined : shell);
    return true;
  }
  // The native app and its hooks must use the same Preact instance as the original import map.
  const vendor = /^\/duo\/native\/(?:operator|monster)\/public\/vendor\/(preact|hooks|htm)\.module\.js$/.exec(rawPath);
  if (vendor) {
    const url = '/vendor/' + vendor[1] + '.module.js';
    const code = vendor[1] === 'htm' ? "export { default } from '" + url + "';" : "export * from '" + url + "';";
    res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
    res.end(req.method === 'HEAD' ? undefined : code);
    return true;
  }
  const match = /^\/duo\/native\/(operator|monster)\/(public\/(?:js|vendor|assets|css|fonts)|shared|data|sim)\/(.+)$/.exec(rawPath);
  if (!match) return false;
  const [, side, directory, file] = match;
  if (!handlers.has(side)) {
    const root = fileURLToPath(new URL(side === 'operator' ? '../../../game_ops/' : '../../', import.meta.url));
    const dataDir = path.join(root, 'data');
    handlers.set(side, createStaticHandler({
      publicDir: path.join(root, 'public'), sharedDir: path.join(root, 'shared'), dataDir,
      simDir: path.join(root, 'server/sim'), packsDir: path.join(root, 'packs'),
      versions: { servedDirs: () => [path.join(dataDir, versionById(LOBBY_DEFAULT_VERSION).dir)], file: () => null, dataFile: () => null },
    }));
  }
  await handlers.get(side)(req, res, '/' + directory.replace(/^public\//, '') + '/' + file, query);
  return true;
}
