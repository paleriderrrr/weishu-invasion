import { loadNativeData } from './nativeData.js';
// Mount the invasion client's original GameScreen. All its HUD, shop and pointer input live in that client.
import { render, h, Fragment } from '/vendor/preact.module.js';
import { GameScreen } from '/duo/native/monster/public/js/screens/game.js';
import { store } from '/duo/native/monster/public/js/store.js';
import { actions } from '/duo/native/monster/public/js/ui/gameActions.js';
import { net, NetError } from '/duo/native/monster/public/js/net.js';
import { data } from '/duo/native/monster/public/js/data.js';
import { contentSet } from '/duo/native/monster/public/js/content.js';
import { GAME_FILES } from '/duo/native/monster/public/js/ui/gameComponents.js';
import { ensurePixi } from '/duo/native/monster/public/js/render/app/pixi.js';
import { ToastHost } from '/duo/native/monster/public/js/ui/toasts.js';
import { UiHosts } from '/duo/native/monster/public/js/ui/components.js';
import { installOfficialUi } from '/duo/native/monster/public/js/ui/officialUi.js';
import { installDeviceSupport } from '/duo/native/monster/public/js/ui/device.js';
import { initLang } from '/duo/native/monster/public/js/ui/lang.js';
import { seedAssets } from '/duo/native/monster/public/js/ui/fieldHost.js';
import { boardArtListed, loadBoardPack, loadThree, webgl2Available } from '/duo/native/monster/public/js/render/board3d/load.js';
import { boardPreference } from '/duo/native/monster/public/js/render/app/view.js';
import { LOBBY_DEFAULT_VERSION } from '/duo/native/monster/shared/versions.js';

const host = window.frameElement;
const root = '/duo/native/monster';
async function start() {
  if (!host?.duoSeat) return;
  const { catalog } = host.duoSeat();
  const app = document.getElementById('app');
  // Start the same imports and asset requests the field view uses while the opening is still in progress.
  // The original mount still handles fallback and retries if warming fails.
  const nativeData = loadNativeData(root, catalog.versionDir, LOBBY_DEFAULT_VERSION, GAME_FILES, data, catalog.teamMonsterBalance);
  void ensurePixi().catch(() => {});
  void import('/duo/native/monster/public/js/render/app.js').catch(() => {});
  void Promise.all([nativeData, import('/duo/native/monster/public/js/assets.js')]).then(async ([, { assets }]) => {
    seedAssets(assets);
    const mode = boardPreference();
    if (mode !== '2d' && webgl2Available(mode === '3d') && await boardArtListed(assets)) {
      await Promise.all([loadThree(), loadBoardPack(assets)]);
    }
  }).catch(() => {});
  await nativeData;
  contentSet.set({ kind: 'version', version: LOBBY_DEFAULT_VERSION, status: 'ready' });
  window.__SP_CAMP__ = { ...window.__SP_CAMP__, camp: 'monster' };
  document.documentElement.dataset.camp = 'monster';
  await initLang();
  installDeviceSupport();
  installOfficialUi();
  let previous;
  function sync() {
    const { state, emotes, connection } = host.duoSeat();
    net.status = connection.status;
    if (store.get().connection !== connection) store.set({ connection });
    if (!state?.monster) {
      if (previous !== undefined) {
        previous = undefined;
        render(null, app);
      }
      return;
    }
    if (store.get().emotes !== emotes) store.set({ emotes });
    const { pub, priv } = state.operator;
    const fingerprint = JSON.stringify([state.round, state.monsterStage, state.monster, state.ready]);
    if (previous === fingerprint) return;
    const mount = previous === undefined;
    previous = fingerprint;
    data.setInvasionBondView?.(state.monsterBonds, 'duo/' + state.code);
    store.set({ me: { playerId: priv.playerId, name: pub.players[state.seat].name },
      room: { code: state.code, inMatch: true, mode: 'coop', version: pub.version, seats: pub.players },
      session: { entered: true },
      match: { public: { ...pub, stageId: state.monsterStage, disabledBonds: state.monsterDisabled, duoMonsterPrep: true },
        private: { ...state.monster, showGroupFigures: true }, field: null, result: null } });
    if (mount) {
      document.getElementById('boot')?.remove();
      render(h(Fragment, {}, h(GameScreen), h(ToastHost), h(UiHosts)), app);
    }
  }
  net.retryNow = () => host.duoSeat().send('view');
  net.request = async (intent, fields = {}) => {
    if (intent === 'g.watch' || intent === 'g.unitStats') return {};
    const { state, send } = host.duoSeat();
    const id = intent === 'g.buy' ? state.monster?.shop.slots[fields.slot]?.id : undefined;
    if (!await send('monster', { intent, fields, id, revision: state.monster?.revision })) {
      const { errorCode, message } = host.duoSeat();
      throw new NetError(errorCode, message);
    }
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
}
start().catch(error => {
  const bootError = document.getElementById('boot-err');
  if (bootError) bootError.textContent = error.message;
  console.error(error);
});
