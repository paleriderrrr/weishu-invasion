import { h, render } from '../vendor/preact.module.js';
import { net, NetError } from '/duo/native/operator/public/js/net.js';
import { store } from '/duo/native/operator/public/js/store.js';
import { contentSet } from '/duo/native/operator/public/js/content.js';
import { ResultView } from '/duo/native/operator/public/js/screens/result.js';
import { loadoutStore } from '/duo/native/operator/public/js/ui/loadoutSync.js';
import { t } from '/duo/native/operator/shared/i18n.js';
import { LOBBY_DEFAULT_VERSION as version } from '/duo/native/operator/shared/versions.js';
import { createLocalCombat } from './operatorCombat.js';

const host = window.frameElement;
window.__SP_CAMP__ = { camp: 'ops' };
const nativeRoot = '/duo/native/operator';
const { originalCs, ...content } = await (await fetch(nativeRoot + '/content')).json();
// Original modules use origin-relative URLs. A duo server also serves the monster
// edition at this origin, so resolve the operator client's data in its own edition.
const fetchResource = window.fetch.bind(window);
window.fetch = async (input, options) => {
  if (typeof input !== 'string' || !/^\/(?:cs|data)\//.test(input)) return fetchResource(input, options);
  const response = await fetchResource(nativeRoot + input, options);
  if (!response.ok || !/^\/data\/(?:local-assets|assets)\.json(?:\?|$)/.test(input)) return response;
  const manifest = JSON.parse(await response.text(), (_, value) =>
    typeof value === 'string' && value.startsWith('/assets/') ? nativeRoot + '/public' + value : value);
  return Response.json(manifest);
};

// The original application renders every phase and handles all match messages.
// Its transport is the same seat already authenticated in the containing 2v2 room.
let connecting;
net.connect = () => connecting ??= connectSeat();
net.attachBrowserHooks = () => {};
net.retryNow = () => host.duoSeat().send('view');
const sendNative = net.send.bind(net);
net.send = (intent, fields) => intent === 'b.progress' || sendNative(intent, fields);
net.request = async (intent, fields = {}) => {
  if (intent === 'b.result') {
    const { state, reportBattle } = host.duoSeat();
    const battle = state.operator.battle;
    if (battle?.battleId === fields.battleId && battle.authoritative) {
      await reportBattle(state.round, { ...fields, lease: battle.lease });
    }
    return {};
  }
  // The room takes ownership and DIY from the joining profile. Loadout stays editable through briefing.
  if (intent === 'room.ownership' || intent === 'room.diy') throw new NetError('ROOM_STARTED');
  if (intent === 'room.loadout' && host.duoSeat().state?.operator.pub.phase !== 'INFO_CHECK') throw new NetError('WRONG_PHASE');
  if (intent === 'room.contentReady' && fields.cs === content.cs) {
    const { room, me } = store.get();
    const status = fields.ok === false ? 'failed' : 'ready';
    if (room?.seats.some(seat => seat.playerId === me.playerId && seat.content !== status)) {
      store.patch('room', { seats: room.seats.map(seat => seat.playerId === me.playerId ? { ...seat, content: status } : seat) });
    }
    return {};
  }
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
  const syncKits = () => {
    if (loadoutStore.get().diyKitted !== catalog.diyKitted) loadoutStore.set({ diyKitted: catalog.diyKitted });
  };
  syncKits();
  const offKits = contentSet.subscribe(syncKits);
  store.set({ session: { entered: true }, me: { playerId: me.playerId, name: me.name },
    content: { ...store.get().content, vanilla: originalCs },
    room: { code: state.code, inMatch: true, mode: 'coop', version, content, hostId: players[0].playerId, seats: players } });
  let cursor, drawReport;
  const snapshots = new Map();
  function emit(msg) {
    net._emit(msg.t, msg);
    net._emit('*', msg);
  }
  const localCombat = createLocalCombat(host, emit);
  function snapshot(t, frame) {
    const previous = snapshots.get(t);
    const contents = JSON.stringify(frame);
    if (previous === contents) return;
    snapshots.set(t, contents);
    if (frame) emit({ ...frame, t });
    else if (t === 'm.field') store.patch('match', { field: null });
  }
  function sync() {
    const { state, emotes, connection } = host.duoSeat();
    net.status = connection.status;
    if (store.get().connection !== connection) store.set({ connection });
    const op = state?.operator;
    if (!op) return;
    if (store.get().emotes !== emotes) store.set({ emotes });
    snapshot('m.public', op.pub);
    snapshot('m.private', op.priv);
    snapshot('m.field', op.field);
    if (op.result?.reason === 'duel-draw') {
      // The original flow and its win/loss history are binary. Use its full report for a draw.
      if (!drawReport) {
        const app = document.getElementById('app');
        drawReport = document.createElement('div');
        app.after(drawReport);
        app.hidden = true;
        render(h(ResultView, { res: op.result, pub: op.pub, myId: me.playerId, content, version,
          quiet: true, slot: false, backLabel: t('返回'), onBack: () => host.duoSeat().send('leave') }), drawReport);
      }
    } else snapshot('m.result', op.result);
    localCombat.sync(op);
    if (cursor === undefined && op.snap) emit(op.snap);
    else if (cursor !== op.cursor) for (const msg of op.events) {
      if (msg.t !== 'm.field' && msg.t !== 'm.result' && msg.t !== 'm.emote') emit(msg);
    }
    cursor = op.cursor;
  }
  sync();
  host.addEventListener('duo-update', sync);
  window.addEventListener('pagehide', () => {
    localCombat.stop();
    offKits();
    host.removeEventListener('duo-update', sync);
  }, { once: true });
}

await import('/duo/native/operator/public/js/main.js');
