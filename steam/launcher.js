import { createHmac, randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { startServer } from '../game/server/index.js';
import { startBrowser } from './browser.js';
import { guestRelay, hostRelay } from './relay.js';

const protocol = 'weishu-duo-protocol';
const roomField = 'weishu-duo-code';
const version = '1';
const appId = 480;
const friendsOnly = 1;
const requestError = status => ({ status, data: { error: status === 404 ? 'ROOM' : 'REQUEST' } });

function gameClient(url) {
  return async (key, action) => {
    const response = await fetch(url + '/duo/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Duo-Seat': key },
      body: JSON.stringify(action), signal: AbortSignal.timeout(4500),
    });
    return { status: response.status, data: await response.json() };
  };
}

function hostGame(client, lobby, origin) {
  if (!lobby.setData(protocol, version)) throw Error('无法写入 Steam 大厅资料。');
  const id = client.localplayer.getSteamId().steamId64;
  const secret = randomBytes(32);
  const key = peer => createHmac('sha256', secret).update(String(peer)).digest('hex').slice(0, 48);
  const call = gameClient(origin);
  let room = null;
  const joined = new Set();
  const isMember = peer => typeof peer === 'bigint' && peer !== id &&
    lobby.getMembers().some(member => member.steamId64 === peer);
  const stopRelay = hostRelay(client, isMember, async (peer, action) => {
    if (!room || action.code !== room) return requestError(404);
    if (!['join', 'view', 'leave', 'operator', 'monster'].includes(action.type)) return requestError(403);
    const result = await call(key(peer), action);
    if (result.status === 200 && action.type === 'join') joined.add(peer);
    if (result.status === 200 && result.data.left) joined.delete(peer);
    return result;
  });
  const sweep = setInterval(() => {
    for (const peer of joined) {
      if (isMember(peer)) continue;
      joined.delete(peer);
      if (room) call(key(peer), { type: 'leave', code: room }).catch(() => {});
    }
  }, 1000);
  return {
    async action(action) {
      if (action.type === 'join' && action.code !== room) return requestError(404);
      if (room && action.type === 'create') return call(key(id), { type: 'join', code: room, profile: action.profile });
      const result = await call(key(id), action);
      if (action.type === 'create' && result.status === 200) {
        if (!lobby.setData(roomField, result.data.code)) {
          await call(key(id), { type: 'leave', code: result.data.code });
          return requestError(503);
        }
        room = result.data.code;
        console.log('Steam 大厅 ID（发给 Steam 好友）', String(lobby.id));
      } else if (result.data.left && action.code === room) {
        lobby.deleteData(roomField);
        room = null;
        joined.clear();
      }
      return result;
    },
    close() { stopRelay(); clearInterval(sweep); },
  };
}

async function gameCode(lobby) {
  for (let i = 0; i < 60; i++) {
    const mark = lobby.getData(protocol);
    if (mark && mark !== version) throw Error('这个 Steam 大厅使用不同的游戏协议。');
    const code = lobby.getData(roomField);
    if (mark === version && code && /^[0-9A-F]{6}$/.test(code)) return code;
    await delay(250);
  }
  throw Error('没有读取到游戏房间。请确认房主已经在游戏页面创建房间，再重新加入。');
}

async function main(args) {
  const [mode, lobbyId] = args;
  if ((mode !== 'host' || args.length !== 1) && (mode !== 'join' || args.length !== 2 || !/^\d{16,20}$/.test(lobbyId))) {
    throw Error('用法：npm run steam -- host 或 npm run steam -- join <Steam大厅ID>');
  }
  const steam = await import('@hagicode/steamworks.js').then(module => module.default).catch(cause => {
    throw new Error('Steam 联机组件无法加载。请先运行 npm ci --prefix steam。', { cause });
  });
  let origin, browser, game, lobby;
  let stopped = false;
  async function stop() {
    if (stopped) return;
    stopped = true;
    browser?.close();
    game?.close();
    lobby?.leave();
    steam.shutdown();
    await origin?.close();
  }
  try {
    if (mode === 'join' && BigInt(lobbyId) >= 2n ** 64n) throw Error('Steam 大厅 ID 无效。');
    let client;
    try { client = steam.init(appId); }
    catch (cause) { throw new Error('无法连接 Steam。请打开桌面客户端并登录后重试。', { cause }); }
    client.networkingUtils.initRelayNetworkAccess();
    if (mode === 'host') lobby = await client.matchmaking.createLobby(friendsOnly, 4);
    else lobby = await client.matchmaking.joinLobby(BigInt(lobbyId));
    const code = mode === 'join' ? await gameCode(lobby) : null;
    origin = await startServer({ host: '127.0.0.1', port: 0, quiet: true, studio: false, assetIndex: false });
    if (mode === 'host') game = hostGame(client, lobby, origin.url);
    else {
      const host = lobby.getOwner().steamId64;
      game = guestRelay(client, host);
    }
    browser = await startBrowser(origin.url, action => game.action(action));
    const path = new URL('/duo/', browser.url);
    if (code) path.searchParams.set('room', code);
    console.log(mode === 'host' ? '请打开本机页面并创建房间' : '请打开本机页面加入对局', path.href);
    process.once('SIGINT', () => void stop());
    process.once('SIGTERM', () => void stop());
  } catch (error) {
    await stop();
    throw error;
  }
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  if (error.cause) console.error(error.cause.message);
  process.exitCode = 1;
});
