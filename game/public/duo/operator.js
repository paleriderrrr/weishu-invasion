import { net, NetError } from '/duo/native/operator/public/js/net.js';
import { store } from '/duo/native/operator/public/js/store.js';
import { data } from '/duo/native/operator/public/js/data.js';
import { contentSet } from '/duo/native/operator/public/js/content.js';
import { GAME_FILES } from '/duo/native/operator/public/js/ui/gameComponents.js';
import { LOBBY_DEFAULT_VERSION as version } from '/duo/native/operator/shared/versions.js';
import { loadNativeData } from './nativeData.js';

const host = window.frameElement;
window.__SP_CAMP__ = { camp: 'ops' };

// The original application renders every phase and handles all match messages.
// Its transport is the same seat already authenticated in the containing 2v2 room.
let connecting;
net.connect = () => connecting ??= connectSeat();
net.attachBrowserHooks = () => {};
net.request = async (intent, fields = {}) => {
  if (!await host.duoSeat().send('operator', { intent, fields })) {
    const { errorCode, message } = host.duoSeat();
    throw new NetError(errorCode, message);
  }
  return {};
};

async function connectSeat() {
  const { state, catalog } = host.duoSeat();
  const { players } = state.operator.pub;
  const me = players.find(player => player.seat === state.seat);
  net.status = 'online';
  store.set({ session: { entered: true }, me: { playerId: me.playerId, name: me.name },
    room: { code: state.code, inMatch: true, mode: 'coop', version, hostId: players[0].playerId, seats: players },
    connection: { status: 'online', everOnline: true } });
  await loadNativeData('/duo/native/operator', catalog.versionDir, version, GAME_FILES, data);
  contentSet.set({ kind: 'version', version, status: 'ready' });
  let cursor;
  const snapshots = new Map();
  function emit(msg) {
    net._emit(msg.t, msg);
    net._emit('*', msg);
  }
  function snapshot(t, frame) {
    const previous = snapshots.get(t);
    const contents = JSON.stringify(frame);
    if (previous === contents) return;
    snapshots.set(t, contents);
    if (frame) emit({ ...frame, t });
    else if (t === 'm.field') store.patch('match', { field: null });
  }
  function sync() {
    const op = host.duoSeat().state?.operator;
    if (!op) return;
    snapshot('m.public', op.pub);
    snapshot('m.private', op.priv);
    snapshot('m.field', op.field);
    snapshot('m.result', op.result);
    if (cursor === undefined && op.snap) emit(op.snap);
    else if (cursor !== op.cursor) for (const msg of op.events) {
      if (msg.t !== 'm.field' && msg.t !== 'm.result') emit(msg);
    }
    cursor = op.cursor;
  }
  sync();
  host.addEventListener('duo-update', sync);
  window.addEventListener('pagehide', () => host.removeEventListener('duo-update', sync), { once: true });
}

await import('/duo/native/operator/public/js/main.js');
