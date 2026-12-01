import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createStaticHandler } from '../http/static.js';
import { LOBBY_DEFAULT_VERSION, versionById } from '../../shared/versions.js';

const handlers = new Map();
const monsterVersionDir = versionById(LOBBY_DEFAULT_VERSION).dir;
let operatorVersions;
async function getOperatorVersions() {
  if (!operatorVersions) operatorVersions = (async () => {
    const [{ createVersionSets }, { computeVanillaContent }, { DATA_SHIM_JS }] = await Promise.all([
      import('../../../game_ops/server/versions.js'), import('../../../game_ops/server/plugins/identity.js'),
      import('../../../game_ops/server/http/static.js'),
    ]);
    const root = fileURLToPath(new URL('../../../game_ops/', import.meta.url));
    const dataDir = path.join(root, 'data');
    const vanilla = computeVanillaContent({ simDir: path.join(root, 'server/sim'), sharedDir: path.join(root, 'shared'),
      dataDir, shim: DATA_SHIM_JS, log: console });
    return createVersionSets({ enabled: [LOBBY_DEFAULT_VERSION], defaultId: LOBBY_DEFAULT_VERSION, dataDir, vanilla });
  })().catch(error => { operatorVersions = null; throw error; });
  return operatorVersions;
}

// Keep public/js and shared as siblings, as they are in each original client.
export async function serveDuoNative(req, res, rawPath, query) {
  if (rawPath === '/duo/native/operator/content') {
    const versions = await getOperatorVersions();
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
    res.end(req.method === 'HEAD' ? undefined : JSON.stringify(versions.content(LOBBY_DEFAULT_VERSION)));
    return true;
  }
  const screen = /^\/duo\/(monster|operator)-screen$/.exec(rawPath);
  if (screen) {
    const side = screen[1];
    const original = await readFile(new URL(side === 'operator' ? '../../../game_ops/public/index.html' : '../../public/index.html', import.meta.url), 'utf8');
    let shell = original.replaceAll('href="/css/', 'href="/duo/native/' + side + '/public/css/')
      .replaceAll('/js/main.js', '/duo/' + side + '.js');
    if (side === 'monster') {
      const root = '/duo/native/monster';
      const preload = [
        `<link rel="modulepreload" href="${root}/public/js/render/app.js" />`,
        `<link rel="modulepreload" href="${root}/public/js/assets.js" />`,
        ...['assets.json', 'local-assets.json', monsterVersionDir + 'chess.json']
          .map(file => `<link rel="preload" as="fetch" crossorigin href="${root}/data/${file}" />`),
      ];
      shell = shell.replace('</head>', preload.join('\n') + '\n</head>');
    }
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
  const match = /^\/duo\/native\/(operator|monster)\/(public\/(?:js|vendor|assets|css|fonts)|shared|data|sim|cs)\/(.+)$/.exec(rawPath);
  if (!match) return false;
  const [, side, directory, file] = match;
  if (!handlers.has(side)) {
    const root = fileURLToPath(new URL(side === 'operator' ? '../../../game_ops/' : '../../', import.meta.url));
    const dataDir = path.join(root, 'data');
    handlers.set(side, createStaticHandler({
      publicDir: path.join(root, 'public'), sharedDir: path.join(root, 'shared'), dataDir,
      simDir: path.join(root, 'server/sim'), packsDir: path.join(root, 'packs'),
      versions: side === 'operator' ? await getOperatorVersions() : {
        servedDirs: () => [path.join(dataDir, monsterVersionDir)], file: () => null, dataFile: () => null,
      },
    }));
  }
  await handlers.get(side)(req, res, '/' + directory.replace(/^public\//, '') + '/' + file, query);
  return true;
}
