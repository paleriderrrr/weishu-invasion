import { createHmac, randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { startServer } from '../game/server/index.js';
import { MATCH_SEATS, DEFAULT_FORMAT } from '../game/shared/duo.js';
import { startBrowser } from './browser.js';
import { guestRelay, hostRelay } from './relay.js';

const protocol = 'weishu-duo-protocol';
const roomField = 'weishu-duo-code';
const version = '1';
const appId = 480;
const friendsOnly = 1;
const requestError = status => ({ status, data: { error: status === 404 ? 'ROOM' : 'REQUEST' } });
const joinFlag = '+weishu_duo_lobby';

function lobbyNumber(value) {
  if (typeof value !== 'bigint' && (typeof value !== 'string' || !/^\d{16,20}$/.test(value))) return null;
  const id = BigInt(value);
  return id > 0n && id < 2n ** 64n ? id : null;
}

function presenceLobby(connect) {
  if (typeof connect !== 'string') return null;
  const [flag, id, extra] = connect.trim().split(/\s+/);
  return flag === joinFlag && extra === undefined ? lobbyNumber(id) : null;
}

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
  let advertised = false;
  function advertise(joinable) {
    if (joinable === advertised) return;
    advertised = joinable;
    lobby.setJoinable(joinable);
    client.localplayer.setRichPresence('connect', joinable ? joinFlag + ' ' + lobby.id : '');
  }
  lobby.setJoinable(false);
  const joined = new Set();
  const isMember = peer => typeof peer === 'bigint' && peer !== id &&
    lobby.getMembers().some(member => member.steamId64 === peer);
  const stopRelay = hostRelay(client, isMember, async (peer, action) => {
    if (!room || action.code !== room) return requestError(404);
    if (!['join', 'view', 'leave', 'operator', 'monster'].includes(action.type)) return requestError(403);
    const result = await call(key(peer), action);
    if (result.status === 200 && action.type === 'join') joined.add(peer);
    if (result.status === 200 && result.data.left) joined.delete(peer);
    if (result.status === 200 && result.data.phase && result.data.phase !== 'waiting') advertise(false);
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
    get room() { return room; },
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
        advertise(result.data.phase === 'waiting');
        console.log('房间已创建。好友可在 Steam 好友列表右键点击你，选择「加入游戏」。');
      } else if (result.data.left && action.code === room) {
        advertise(false);
        lobby.deleteData(roomField);
        room = null;
        joined.clear();
      } else if (result.status === 200 && result.data.phase && result.data.phase !== 'waiting') {
        advertise(false);
      }
      return result;
    },
    close() { advertise(false); stopRelay(); clearInterval(sweep); },
  };
}

async function gameCode(lobby) {
  for (let i = 0; i < 20; i++) {
    const mark = lobby.getData(protocol);
    if (mark && mark !== version) throw Error('这个 Steam 大厅使用不同的游戏协议。');
    const code = lobby.getData(roomField);
    if (mark === version && code && /^[0-9A-F]{6}$/.test(code)) return code;
    await delay(250);
  }
  throw Error('没有读取到游戏房间。请确认房主已经在游戏页面创建房间，再重新加入。');
}

export async function runSteam(args, onReady) {
  const [mode = 'host', lobbyId] = args;
  const initialInvite = ['join', '+connect_lobby', joinFlag].includes(mode) ? lobbyNumber(lobbyId) : null;
  if (!(mode === 'host' && args.length <= 1) && !(initialInvite && args.length === 2)) {
    throw Error('请用 npm run steam 启动，再从 Steam 好友列表选择「加入游戏」。');
  }
  const steam = await import('@hagicode/steamworks.js').then(module => module.default).catch(cause => {
    throw new Error('Steam 联机组件无法加载。请先运行 npm ci --prefix steam。', { cause });
  });
  let origin, browser, session, initialized = false;
  let stopped = false;
  async function stop() {
    if (stopped) return;
    stopped = true;
    browser?.close();
    session?.close();
    if (initialized) steam.shutdown();
    await origin?.close();
  }
  try {
    let client;
    try { client = steam.init(appId); }
    catch (cause) { throw new Error('无法连接 Steam。请打开桌面客户端并登录后重试。', { cause }); }
    initialized = true;
    client.networkingUtils.initRelayNetworkAccess();
    origin = await startServer({ host: '127.0.0.1', port: 0, quiet: true, studio: false, assetIndex: false });
    session = createSteamSession(client, steam.SteamCallback, origin.url);
    browser = await startBrowser(origin.url, session.action, session.status);
    if (initialInvite) await session.join(initialInvite);
    const path = new URL('/duo/?steam=1', browser.url);
    console.log('本机游戏页面', path.href);
    onReady?.(path);
    process.once('SIGINT', () => void stop());
    process.once('SIGTERM', () => void stop());
  } catch (error) {
    await stop();
    throw error;
  }
}

export function createSteamSession(client, events, origin) {
  const self = client.localplayer.getSteamId().steamId64;
  let lobby, game, role, remoteCode, connecting;
  let closed = false;
  const reset = () => {
    game?.close();
    lobby?.leave();
    lobby = game = role = remoteCode = undefined;
  };
  const join = async id => {
    if (id === lobby?.id || connecting || closed) return;
    if (game) throw Error('请先离开当前 Steam 对抗房间。');
    connecting = client.matchmaking.joinLobby(id);
    let next;
    try {
      next = await connecting;
      const code = await gameCode(next);
      if (closed) { next.leave(); return; }
      const host = next.getOwner().steamId64;
      if (host === self) throw Error('该 Steam 大厅由当前账号创建。');
      const relay = guestRelay(client, host);
      lobby = next;
      game = relay;
      role = 'guest';
      remoteCode = code;
      console.log('已接受 Steam 加入请求。浏览器将自动进入对局。');
    } catch (error) {
      next?.leave();
      if (!closed) throw error;
    } finally { connecting = undefined; }
  };
  const accept = id => {
    if (id) void join(id).catch(error => console.error('Steam 加入失败。', error.message));
  };
  const handles = [
    client.callback.register(events.GameLobbyJoinRequested, payload => accept(lobbyNumber(payload?.lobby_steam_id))),
    client.callback.register(events.GameRichPresenceJoinRequested, payload => accept(presenceLobby(payload?.connect))),
  ];
  return {
    join,
    status: () => ({ role: role ?? 'idle', room: remoteCode ?? null }),
    async action(action) {
      if (closed || connecting) return requestError(503);
      if (!game && action.type === 'create') {
        const format = action.format ?? DEFAULT_FORMAT;
        if (!Object.hasOwn(MATCH_SEATS, format)) return requestError(400);
        connecting = client.matchmaking.createLobby(friendsOnly, MATCH_SEATS[format]);
        try {
          const next = await connecting;
          if (closed) { next.leave(); return requestError(503); }
          lobby = next;
          game = hostGame(client, lobby, origin);
          role = 'host';
        } catch (error) {
          reset();
          throw error;
        } finally { connecting = undefined; }
      }
      if (!game) return requestError(404);
      const result = await game.action(action);
      if (result.data.left || (role === 'host' && action.type === 'create' && !game.room) ||
        (role === 'guest' && [403, 404].includes(result.status) &&
        ['SEAT', 'ROOM'].includes(result.data.error))) reset();
      return result;
    },
    close() {
      closed = true;
      for (const handle of handles) handle.disconnect();
      reset();
    },
  };
}

export function reportSteamError(error) {
  console.error(error.message);
  if (error.cause) console.error(error.cause.message);
  process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  runSteam(process.argv.slice(2)).catch(reportSteamError);
}
