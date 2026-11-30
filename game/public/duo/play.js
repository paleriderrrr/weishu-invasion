import { useState, useEffect, useRef, useLayoutEffect } from '../vendor/hooks.module.js';
import { Button, Modal, html } from '../js/ui/components.js';
import { GIcon } from '../js/ui/gameComponents.js';
import { t } from '../../shared/i18n.js';
import { DEFAULT_FORMAT, seatLabel } from '../../shared/duo.js';

let refresh;
let side = 'operator';
const steamMode = new URLSearchParams(location.search).get('steam') === '1';
const paint = () => refresh?.(v => v + 1);
let key, code, typed = '';
function restore() {
  key = sessionStorage.getItem('duo.key');
  if (!key) {
    key = Array.from(crypto.getRandomValues(new Uint8Array(24)), v => v.toString(16).padStart(2, '0')).join('');
    sessionStorage.setItem('duo.key', key);
  }
  typed = new URL(location.href).searchParams.get('room') || '';
  code = typed || sessionStorage.getItem('duo.room') || '';
}
let state,
  catalog,
  message = '',
  errorCode = '',
  pending = false;
const formats = ['1v1', '2v2', 'ffa'];
const formatName = format => format === '1v1' ? '1V1' : format === 'ffa' ? t('四人混战') : t('双人协防对抗');
const seatName = i => seatLabel(state?.format, i) + (state?.bots?.[i] ? ' · AI' : '');
const phaseName = () =>
  ({
    operator: t('干员部署'),
    waiting: t('等待玩家'),
    prep: t('攻防备战'),
    duel: t('单线对抗'),
    assist: t('队友协防'),
    over: t('对局结束'),
  })[state.phase];
function forget() {
  code = '';
  state = null;
  catalog = null;
  sessionStorage.removeItem('duo.room');
  paint();
}
let requests = Promise.resolve();
let queued = 0;
function send(type, extra = {}) {
  if (type === 'view' && (queued || pending)) return;
  const round = state?.round;
  queued++;
  requests = requests.then(() => request(type, extra, round)).finally(() => queued--);
  return requests;
}
async function request(type, extra, round) {
  pending = true;
  try {
    errorCode = '';
    const profile = type === 'create' || type === 'join'
      ? await (await import('./operatorProfile.js')).operatorProfile() : undefined;
    const response = await fetch('/duo/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Duo-Seat': key },
      body: JSON.stringify({ type, code, round, cursor: state?.operator?.cursor, profile, ...extra }),
      signal: AbortSignal.timeout(7000),
    });
    const result = await response.json();
    if (!response.ok) {
      errorCode = result.error;
      if (['ROOM', 'SEAT'].includes(result.error)) forget();
      const errors = {
        FULL: t('房间已满'),
        ROOM: t('房间不存在'),
        TILE: t('无法部署在此格'),
        LIMIT: t('无法部署在此格'),
        PACK_LIMIT: t('最多派遣八种敌人'),
        BAND: t('无法选择此策略'),
        SHOP_LEVEL: t('本部等级不足或已变更'),
        SHOP_STALE: t('请从当前候选敌人中选择'),
        SHOP_FUNDS: t('整备资金不足'),
        BOARD_FULL: t('已达到部署上限'),
        PHASE: t('当前阶段无法操作'),
      };
      throw new Error(errors[result.error] || t('操作失败'));
    }
    if (result.left) {
      forget();
      return true;
    }
    state = result;
    code = result.code;
    if (result.catalog) {
      catalog = result.catalog;
    }
    sessionStorage.setItem('duo.room', code);
    if (type !== 'view') message = '';
    return true;
  } catch (error) {
    message = error.message;
    return false;
  } finally {
    pending = false;
    paint();
  }
}
function enter(format, setFormat) {
  return html`<section class="room">
    <h2>${t('对抗模式')}</h2>
    <div class="duo-mode-picker" role="group" aria-label=${t('模式')}>
      ${formats.map(value => html`<${Button} key=${value} active=${value === format}
        aria-pressed=${value === format} onClick=${() => setFormat(value)}>${formatName(value)}<//>`)}
    </div>
    <div class="controls">
      <button class="primary" disabled=${pending} onClick=${() => send('create', { format })}>${t('创建房间')}</button>
      ${!steamMode && html`<input
        aria-label=${t('房间码')}
        maxlength="6"
        placeholder=${t('房间码')}
        value=${typed}
        onInput=${(e) => (typed = e.target.value.trim().toUpperCase())}
      />
      <button onClick=${() => send('join', { code: typed.toUpperCase() })}>${t('加入房间')}</button>`}
    </div>
  </section>`;
}
function CampScreen({camp, hidden}) {
  const host = useRef(null);
  useLayoutEffect(() => {
    host.current.duoSeat = () => ({state, catalog, send, message, errorCode});
    host.current.dispatchEvent(new Event('duo-update'));
  });
  return html`<iframe class="duo-monster-screen" hidden=${hidden} ref=${host} src=${'/duo/' + camp + '-screen'}
    title=${camp === 'monster' ? t('出怪阵型') : t('干员部署')} />`;
}
function room(prep) {
  const result = state.phase !== 'over' ? null :
    state.winner == null
      ? (state.operator?.result?.reason === 'duel-draw' ? t('平局') : t('对局结束'))
      : (state.format === '2v2' ? ['A', 'B'][state.winner] : seatName(state.winner)) + ' · ' + t('胜利');
  return html`${state.phase === 'waiting'
      ? html`<section class="panel">
          <h2>${formatName(state.format)} · ${state.ready.length}/${state.seatCount}</h2>
          <p><b>${steamMode ? 'Steam' : t('房间码') + ' ' + code}</b> · ${seatName(state.seat)}</p>
          <p>${state.ready.map((_, i) => html`<span class="seat">${seatName(i)}</span>`)}</p>
          ${state.seat === 0 && html`<button class="primary" disabled=${pending} onClick=${() => send('fillBots')}>${t('用 AI 补满空位')}</button>`}
          <button onClick=${() => send('leave')}>${t('离开房间')}</button>
        </section>`
      : null}
    ${state.operator && html`<${CampScreen} key="operator" camp="operator" hidden=${prep && side === 'monster'} />`}
    ${prep && side === 'monster' && html`<${CampScreen} key="monster" camp="monster" />`}
    ${state.phase === 'over' && html`<div class="bar"><b>${result}</b><button onClick=${forget}>${t('返回')}</button></div>`}`;
}
export function DuoScreen() {
  const [, update] = useState(() => { restore(); return 0; });
  const [format, setFormat] = useState(DEFAULT_FORMAT);
  const [settingsOpen, setSettingsOpen] = useState(false);
  useEffect(() => {
    refresh = update;
    if (code) send('join');
    const timer = setInterval(() => {
      if (state && state.phase !== 'over') send('view');
    }, 400);
    let checking = false;
    async function checkSteamJoin() {
      if (state || pending || queued || checking) return;
      checking = true;
      try {
        const reply = await fetch('/steam/session', { signal: AbortSignal.timeout(2000) });
        if (!reply.ok) return;
        const steam = await reply.json();
        if (steam.role === 'guest' && steam.room && !state && !queued) await send('join', { code: steam.room });
      } catch { /* The companion may be starting or shutting down. */ }
      finally { checking = false; }
    }
    const steamTimer = steamMode ? setInterval(checkSteamJoin, 1000) : null;
    if (steamMode) void checkSteamJoin();
    return () => { clearInterval(timer); clearInterval(steamTimer); refresh = null; };
  }, []);
  const prep = state?.phase === 'prep' && state.hp[state.seat] > 0;
  const closeSettings = () => setSettingsOpen(false);
  return html`<main class="duo-screen">
    <link rel="stylesheet" href="/duo/screen.css" />
    <div class="duo-toolbar">
      ${prep ? html`<nav class="duo-camps" aria-label=${t('攻防备战')}>
        ${[
          ['operator', 'shield', Number.isInteger(state.attackerSeat) && state.attackerSeat !== state.opponentSeat
            ? t('干员部署') + ' · ' + seatName(state.attackerSeat) : t('干员部署')],
          ['monster', 'sword', Number.isInteger(state.opponentSeat)
            ? t('出怪阵型') + ' · ' + seatName(state.opponentSeat) : t('出怪阵型')],
        ].map(([camp, icon, label]) => html`<${Button} key=${camp} size="sm"
          class=${'duo-camp duo-camp--' + camp} icon=${icon}
          aria-pressed=${side === camp ? 'true' : 'false'}
          onClick=${() => { side = camp; paint(); }}>${label}<//>`)}
      </nav>` : null}
      <${Button} size="sm" square=${true} class="duo-settings" title=${t('设置')} aria-label=${t('设置')}
        aria-haspopup="dialog" aria-expanded=${settingsOpen ? 'true' : 'false'}
        onClick=${() => setSettingsOpen(true)}><${GIcon} name="gear" class="btn__icon" /><//>
    </div>
    ${state && catalog ? room(prep) : enter(format, setFormat)}
    <output class="notice" role="status">${message}</output>
    <${Modal} open=${settingsOpen} onClose=${closeSettings} title=${t('设置')} class="duo-settings-dialog"
      actions=${html`<${Button} size="sm" variant="secondary" onClick=${closeSettings}>${t('关闭')}<//>`}>
      ${state ? html`<div class="duo-room-info">
        <div><b>${steamMode ? 'Steam' : t('房间码') + ' ' + code}</b> · ${formatName(state.format)} · ${seatName(state.seat)}</div>
        ${state.phase !== 'waiting' ? html`<div>${phaseName()} · ${t('回合')} ${state.round}/${state.maxRounds}</div>
          <div class="duo-room-score">${state.hp.map((n, i) => html`<span key=${i}>${seatName(i)} ${n}</span>`)}</div>` : null}
      </div>` : null}
      <${Button} size="sm" variant="danger" icon="exit" block=${true} onClick=${async () => {
        if (steamMode && state && !await send('leave')) return;
        location.assign(steamMode ? '/duo/?steam=1' : '/');
      }}>${t('返回大厅')}<//>
    <//>
  </main>`;
}
