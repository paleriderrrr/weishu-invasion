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
const seatId = i => 'duo-' + i;
let active;
function nativeState(s, c) {
  const playerId = seatId(s.seat);
  const player = (hp, i) => ({ playerId: seatId(i), seat: i, name: (i < 2 ? 'A' : 'B') + (i % 2 + 1),
    lp: hp, alive: hp > 0, ready: s.ready[i], bot: s.bots[i], bandId: i === s.seat ? s.bandId : null });
  const players = s.hp.map(player);
  const cards = new Map(c.enemies.map((v, i) => [v.id, { ...v, uid: i + 1 }]));
  const board = [], invasionWave = [];
  for (const [i, id] of s.slots.entries()) {
    if (!id) continue;
    const card = cards.get(id), tile = c.pen.tiles[i];
    board.push({ kind: 'chess', uid: card.uid, id: card.chessId, row: tile.r, col: tile.c,
      dir: s.monsterDirs[id] || 'LEFT', items: [], tier: card.tier });
    invasionWave.push({ uid: card.uid, enemyKey: id, count: s.packs[id], time: tile.delay, interval: 0.25,
      gate: tile.gateIndex ? 'lower' : 'upper', batch: i + 1 });
  }
  invasionWave.sort((a, b) => a.time - b.time || a.batch - b.batch);
  let batch = 0, previousTime;
  for (const entry of invasionWave) {
    if (entry.time !== previousTime) batch++;
    entry.batch = batch;
    previousTime = entry.time;
  }
  const hand = s.bench.map(v => v && ({ ...v, kind: 'chess', id: cards.get(v.id).chessId, items: [] }));
  const shop = s.enemyShop;
  const priv = { playerId, seat: s.seat, alive: true, lp: s.hp[s.seat], bandId: s.bandId,
    ready: s.ready[s.seat], canReady: true, funds: shop.funds, board, hand, temp: [],
    deployCap: 8, deployCount: board.length, effects: [], nextEnemies: [], invasionWave,
    bonds: Object.entries(s.formation.traits).map(([bondId,count]) => {
      const tier = s.formation.tiers[bondId] || 0;
      return { bondId, count, tier, active: tier > 0, layers: 0, thresholds: c.traits[bondId].thresholds };
    }),
    shop: { level: shop.level, maxLevel: 6, frozen: !!shop.frozen, upgradePrice: shop.upgradeCost ?? 0,
      refreshPrice: shop.refreshCost, freeRefreshes: 0, layout: {chess: shop.offers.length, item: 0},
      slots: shop.offers.map(id => ({kind: 'chess', id: cards.get(id).chessId, price: 0, basePrice: 0, sold: false})) } };
  const pub = { phase: 'PREP', version: LOBBY_DEFAULT_VERSION, stageId: c.stages.monster, modeId: 'mode_multi_normal',
    round: s.round, lastRound: s.maxRounds, deadline: s.deadline, players, factions: [], fields: [], disabledBonds: [] };
  return { me: {playerId, name: players[s.seat].name}, room: {id: s.code, inMatch: true, mode: 'coop', players},
    session: { entered: true }, connection: { status: 'online', everOnline: true },
    match: {public: pub, private: priv, field: null, battle: null, result: null} };
}

async function start() {
  if (!host?.duoSeat) return;
  const { catalog } = host.duoSeat();
  const values = await Promise.all(GAME_FILES.map(async name => {
    const art = name === 'local' || name === 'assets';
    const file = art ? (name === 'local' ? 'local-assets' : 'assets') : catalog.versionDir + name;
    const res = await fetch(root + '/data/' + file + '.json');
    if (!res.ok) throw Error(res.status + ' ' + file);
    const value = art ? JSON.parse(await res.text(), (_,v) => typeof v === 'string' && v.startsWith('/assets/') ? root + '/public' + v : v) : await res.json();
    return [name, value];
  }));
  data.setContent({ id: LOBBY_DEFAULT_VERSION, values: new Map(values) });
  // Duo funds carry between rounds for every opening band.
  data.setView('config', cfg => ({ ...cfg, economy: { ...cfg.economy, leftoverFundsKeptByBands: catalog.bands.map(b => b.id) } }));
  contentSet.set({ kind: 'version', version: LOBBY_DEFAULT_VERSION, status: 'ready' });
  window.__SP_CAMP__ = { ...window.__SP_CAMP__, camp: 'monster' };
  document.documentElement.dataset.camp = 'monster';
  await initLang();
  installDeviceSupport();
  installOfficialUi();
  let previous;
  function sync() {
    const { state } = host.duoSeat();
    if (state.phase !== 'prep') return;
    const fingerprint = JSON.stringify([state.round, state.ready, state.hp, state.bandId, state.enemyShop,
      state.slots, state.packs, state.bench, state.monsterDirs]);
    if (fingerprint === previous) return;
    previous = fingerprint;
    active = state;
    store.set(nativeState(state, catalog));
  }
  net.request = async (intent, fields = {}) => {
    const shop = active.enemyShop;
    const send = host.duoSeat().send;
    let result;
    if (intent === 'g.refresh') result = await send('rerollEnemies', {revision: shop.revision});
    else if (intent === 'g.levelUp') result = await send('upgrade', {side: 'enemy', level: shop.level});
    else if (intent === 'g.ready') result = await send('ready', {value: fields.ready});
    else if (intent === 'g.watch' || intent === 'g.unitStats') return {};
    else {
      const id = intent === 'g.buy' ? shop.offers[fields.slot]
        : active.bench.find(v => v?.uid === fields.uid)?.id || catalog.enemies[fields.uid - 1]?.id;
      result = await send('monster', { ...fields, id, intent, revision: shop.revision });
    }
    if (!result) throw Error(host.duoSeat().message);
    sync();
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
  render(h(Fragment, {}, h(GameScreen), h(ToastHost), h(UiHosts)), document.getElementById('app'));
}
start().catch(error => { document.getElementById('boot-err').textContent = error.message; console.error(error); });
