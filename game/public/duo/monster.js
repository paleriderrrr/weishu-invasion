import { loadNativeData } from './nativeData.js';
import { GroupPortraits } from './groupPortraits.js';
// Mount the invasion client's original GameScreen. All its HUD, shop and pointer input live in that client.
import { render, h, Fragment } from '/vendor/preact.module.js';
import { GameScreen } from '/duo/native/monster/public/js/screens/game.js';
import { store } from '/duo/native/monster/public/js/store.js';
import { actions } from '/duo/native/monster/public/js/ui/gameActions.js';
import { net } from '/duo/native/monster/public/js/net.js';
import { data } from '/duo/native/monster/public/js/data.js';
import { contentSet } from '/duo/native/monster/public/js/content.js';
import { GAME_FILES } from '/duo/native/monster/public/js/ui/gameComponents.js';
import { ToastHost } from '/duo/native/monster/public/js/ui/toasts.js';
import { UiHosts } from '/duo/native/monster/public/js/ui/components.js';
import { installOfficialUi } from '/duo/native/monster/public/js/ui/officialUi.js';
import { installDeviceSupport } from '/duo/native/monster/public/js/ui/device.js';
import { initLang } from '/duo/native/monster/public/js/ui/lang.js';
import { LOBBY_DEFAULT_VERSION } from '/duo/native/monster/shared/versions.js';

const host = window.frameElement;
const root = '/duo/native/monster';
async function start() {
  if (!host?.duoSeat) return;
  const { catalog } = host.duoSeat();
  await loadNativeData(root, catalog.versionDir, LOBBY_DEFAULT_VERSION, GAME_FILES, data);
  contentSet.set({ kind: 'version', version: LOBBY_DEFAULT_VERSION, status: 'ready' });
  window.__SP_CAMP__ = { ...window.__SP_CAMP__, camp: 'monster' };
  document.documentElement.dataset.camp = 'monster';
  await initLang();
  installDeviceSupport();
  installOfficialUi();
  let previous;
  function sync() {
    const { state } = host.duoSeat();
    if (!state.monster) return;
    const { pub, priv } = state.operator;
    const fingerprint = JSON.stringify([state.round, state.monster, state.ready]);
    if (previous === fingerprint) return;
    previous = fingerprint;
    data.setInvasionBondView?.(state.monsterBonds, 'duo/' + state.code);
    store.set({ me: { playerId: priv.playerId, name: pub.players[state.seat].name },
      room: { code: state.code, inMatch: true, mode: 'coop', version: pub.version, seats: pub.players },
      session: { entered: true }, connection: { status: 'online', everOnline: true },
      match: { public: { ...pub, stageId: state.monsterStage, disabledBonds: state.monsterDisabled }, private: state.monster, field: null, result: null } });
  }
  net.request = async (intent, fields = {}) => {
    if (intent === 'g.watch' || intent === 'g.unitStats') return {};
    const { state, send } = host.duoSeat();
    const id = intent === 'g.buy' ? state.monster?.shop.slots[fields.slot]?.id : undefined;
    if (!await send('monster', { intent, fields, id, revision: state.monster?.revision })) throw Error(host.duoSeat().message);
    return {};
  };
  // In 2v2 the spawn clock starts in combat. Animate ready players while others prepare,
  // and acknowledge the native button immediately so a farthest-tile group only waits once.
  const ready = actions.ready;
  actions.ready = (value, wave) => {
    if (value && wave) window.__SP_VIEW__?.marchIntoGates?.(wave);
    return ready(value);
  };
  sync();
  host.addEventListener('duo-update', sync);
  window.addEventListener('pagehide', () => host.removeEventListener('duo-update', sync), {once: true});
  document.getElementById('boot')?.remove();
  render(h(Fragment, {}, h('link', { rel: 'stylesheet', href: '/duo/groupPortraits.css' }),
    h(GameScreen), h(GroupPortraits), h(ToastHost), h(UiHosts)), document.getElementById('app'));
}
start().catch(error => { document.getElementById('boot-err').textContent = error.message; console.error(error); });
