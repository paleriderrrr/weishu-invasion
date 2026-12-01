import { useState, useEffect, useRef, useLayoutEffect } from '../vendor/hooks.module.js';
import { Button, Modal, html } from '../js/ui/components.js';
import { GIcon } from '../js/ui/gameComponents.js';
import { copyText } from '../js/ui/clipboard.js';
import { t } from '../../shared/i18n.js';
import { DEFAULT_FORMAT, seatLabel } from '../../shared/duo.js';

let refresh;
let side = 'operator';
let warmedMonsterRoom;
const paint = () => refresh?.(v => v + 1);
let key, code, typed = '';
let manualInvite = '';
let stream;
function restore() {
  key = sessionStorage.getItem('duo.key');
  if (!key) {
    key = Array.from(crypto.getRandomValues(new Uint8Array(24)), v => v.toString(16).padStart(2, '0')).join('');
    sessionStorage.setItem('duo.key', key);
  }
  typed = new URL(location.href).searchParams.get('room')?.trim().toUpperCase() || '';
  code = typed || sessionStorage.getItem('duo.room') || '';
}
let state,
  catalog,
  emotes = [],
  emoteSeq = 0,
  connection = { status: 'idle', ping: null, attempt: 0, retryAt: 0, everOnline: false },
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
  warmedMonsterRoom = null;
  stream?.abort();
  stream = null;
  code = '';
  state = null;
  catalog = null;
  emotes = [];
  manualInvite = '';
  message = '';
  side = 'operator';
  sessionStorage.removeItem('duo.room');
  const url = new URL(location.href);
  if (url.searchParams.has('room')) {
    url.searchParams.delete('room');
    history.replaceState(history.state, '', url);
  }
  paint();
}
async function copyInvite() {
  const origin = document.querySelector('meta[name="duo-invite-origin"]')?.content || location.href;
  const url = new URL('/duo/', origin);
  url.searchParams.set('room', code);
  const copied = await copyText(url.href);
  manualInvite = copied ? '' : url.href;
  message = copied ? t('已复制邀请链接') : t('复制失败，请手动复制');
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
function leaveRoom() {
  return state?.phase === 'waiting' ? send('leave') : send('operator', { intent: 'g.leave' });
}
function acceptState(result) {
  const previous = state?.code === result.code ? state : null;
  if (previous && result.stateVersion <= previous.stateVersion) return;
  if (!previous) emotes = [];
  const events = result.operator?.events || [];
  const last = previous?.operator?.cursor;
  if (Number.isInteger(last) && result.operator) {
    const overlap = last - (result.operator.cursor - events.length);
    result.operator.events = events.slice(Math.max(0, overlap));
  }
  const incoming = result.operator?.events?.filter(msg => msg.t === 'm.emote');
  if (incoming?.length) {
    const at = Date.now();
    emotes = [...emotes, ...incoming.map(({ playerId, id }) => ({ playerId, id, at, seq: ++emoteSeq }))].slice(-20);
  }
  state = result;
  code = result.code;
  if (result.catalog) catalog = result.catalog;
  sessionStorage.setItem('duo.room', code);
}

async function readEvents(signal, room) {
  const params = new URLSearchParams({ room });
  if (Number.isInteger(state?.operator?.cursor)) params.set('cursor', String(state.operator.cursor));
  const controller = new AbortController();
  let timeout;
  const watch = () => {
    clearTimeout(timeout);
    timeout = setTimeout(() => controller.abort(), 10000);
  };
  watch();
  try {
    const response = await fetch('/duo/events?' + params, {
      headers: { 'X-Duo-Seat': key },
      signal: AbortSignal.any([signal, controller.signal]),
    });
    if ([403, 404].includes(response.status)) { forget(); return; }
    if (!response.ok || !response.body) throw Error('Room updates unavailable');
    let buffer = '';
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      watch();
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf('\n\n')) !== -1) {
        const event = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (!event.startsWith('data: ')) continue;
        const data = JSON.parse(event.slice(6));
        if (data.error === 'SEAT') { forget(); return; }
        if (data.code !== room || signal.aborted) continue;
        if (connection.status === 'reconnecting') message = '';
        connection = { ...connection, status: 'online', attempt: 0, retryAt: 0, everOnline: true };
        acceptState(data);
        paint();
        if (state.phase === 'over') { stream?.abort(); stream = null; return; }
      }
    }
  } finally { clearTimeout(timeout); }
}

function startEvents() {
  if (stream || state?.phase === 'over') return;
  const { signal } = stream = new AbortController();
  const room = code;
  void (async () => {
    while (!signal.aborted && code === room) {
      try { await readEvents(signal, room); }
      catch { /* Recover the same seat and replay recent events from the last cursor. */ }
      if (signal.aborted || code !== room) return;
      const attempt = connection.attempt + 1;
      const delay = Math.min(5000, 500 * attempt);
      connection = { ...connection, status: 'reconnecting', ping: null, attempt, retryAt: Date.now() + delay };
      message = t('连接中断，请稍候重试');
      paint();
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  })();
}
async function request(type, extra, round) {
  pending = true;
  let received = false;
  try {
    errorCode = '';
    const profile = type === 'create' || type === 'join'
      ? await (await import('./operatorProfile.js')).operatorProfile() : undefined;
    const started = performance.now();
    const response = await fetch('/duo/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Duo-Seat': key },
      body: JSON.stringify({ type, code, round, cursor: state?.operator?.cursor, profile, ...extra }),
      signal: AbortSignal.timeout(7000),
    });
    const ping = Math.round(performance.now() - started);
    const result = await response.json();
    received = true;
    if (connection.status === 'reconnecting') message = '';
    connection = { status: 'online', ping, attempt: 0, retryAt: 0, everOnline: true };
    if (!response.ok) {
      errorCode = result.error;
      if (type === 'operator' && extra.intent === 'room.loadout' && ['PHASE', 'WRONG_PHASE'].includes(errorCode)) {
        errorCode = 'WRONG_PHASE';
        return false;
      }
      if (['ROOM', 'SEAT'].includes(result.error)) forget();
      const errors = {
        FULL: t('房间已满'),
        ROOM: t('房间不存在'),
        TILE: t('无法部署在此格'),
        LIMIT: t('无法部署在此格'),
        BAND: t('无法选择此策略'),
        SHOP_LEVEL: t('本部等级不足或已变更'),
        SHOP_STALE: t('请从当前候选敌人中选择'),
        SHOP_FUNDS: t('整备资金不足'),
        BOARD_FULL: t('已达到部署上限'),
        PHASE: t('当前阶段无法操作'),
        RATE: t('操作过于频繁'),
      };
      throw new Error(errors[result.error] || t('操作失败'));
    }
    if (result.left) {
      forget();
      return true;
    }
    if (state && state.code !== result.code) {
      stream?.abort();
      stream = null;
    }
    acceptState(result);
    startEvents();
    if (type !== 'view') message = '';
    return true;
  } catch (error) {
    if (!received) {
      connection = { ...connection, status: 'reconnecting', ping: null, attempt: connection.attempt + 1, retryAt: Date.now() + 400 };
      errorCode = error.name === 'TimeoutError' ? 'TIMEOUT' : 'OFFLINE';
      message = errorCode === 'TIMEOUT' ? t('请求超时，请重试') : t('连接中断，请稍候重试');
      return false;
    }
    message = error.message;
    return false;
  } finally {
    pending = false;
    paint();
  }
}

async function reportBattle(round, fields) {
  const room = code;
  const body = JSON.stringify({ type: 'battleResult', code: room, round, ...fields });
  const current = () => state?.code === room && state.round === round &&
    (state.operator.battle?.battleId === fields.battleId && state.operator.battle.lease === fields.lease && state.operator.battle.authoritative
      || state.operator.jobs?.some(job => job.spec.battleId === fields.battleId && job.lease === fields.lease));
  while (current()) {
    try {
      const response = await fetch('/duo/api', {
        method: 'POST', body, signal: AbortSignal.timeout(7000),
        headers: { 'Content-Type': 'application/json', 'X-Duo-Seat': key },
      });
      if (response.ok || (response.status >= 400 && response.status < 500 && response.status !== 429)) return;
    } catch { /* Retain the finished result while this browser still owns the field. */ }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
}
function enter(format, setFormat) {
  return html`<section class="duo-room-menu brackets">
    <h1>${t('对抗模式')}</h1>
    <div class="duo-mode-picker" role="group" aria-label=${t('模式')}>
      ${formats.map(value => html`<${Button} key=${value} active=${value === format}
        aria-pressed=${value === format} onClick=${() => setFormat(value)}>${formatName(value)}<//>`)}
    </div>
    <${Button} variant="primary" icon="plus" block=${true} disabled=${pending}
      onClick=${() => send('create', { format })}>${t('创建房间')}<//>
    <form class="duo-join" onSubmit=${(e) => { e.preventDefault(); send('join', { code: typed }); }}>
      <input
        aria-label=${t('房间码')}
        autocomplete="off"
        spellcheck=${false}
        required
        pattern="[0-9A-Fa-f]{6}"
        maxlength="6"
        placeholder=${t('房间码')}
        value=${typed}
        onInput=${(e) => (typed = e.target.value.trim().toUpperCase())}
        onPaste=${(e) => {
          const pasted = e.clipboardData?.getData('text/plain').trim();
          const invite = pasted && URL.canParse(pasted) ? new URL(pasted).searchParams.get('room')?.toUpperCase() : null;
          if (invite && /^[0-9A-F]{6}$/.test(invite)) {
            e.preventDefault();
            typed = invite;
            paint();
          }
        }}
      />
      <${Button} type="submit" icon="key">${t('加入房间')}<//>
    </form>
  </section>`;
}
function CampScreen({camp, hidden}) {
  const host = useRef(null);
  useLayoutEffect(() => {
    host.current.duoSeat = () => ({state, catalog, emotes, connection, send, reportBattle, message, errorCode});
    host.current.dispatchEvent(new Event('duo-update'));
  });
  return html`<iframe class="duo-monster-screen" hidden=${hidden} inert=${hidden} ref=${host} src=${'/duo/' + camp + '-screen'}
    title=${camp === 'monster' ? t('进攻配置') : t('干员部署')} />`;
}
function room(prep) {
  const pub = state.operator?.pub;
  const player = pub?.players.find(p => p.seat === state.seat);
  if (prep && player?.alive) warmedMonsterRoom = state.code;
  const warmMonster = player?.alive && state.phase !== 'over' && warmedMonsterRoom === state.code;
  const showMonster = prep && side === 'monster';
  const draw = state.operator?.result?.reason === 'duel-draw';
  const result = state.phase !== 'over' || draw ? null :
    state.winner == null
      ? t('对局结束')
      : (state.format === '2v2' ? ['A', 'B'][state.winner] : seatName(state.winner)) + ' · ' + t('胜利');
  return html`${state.phase === 'waiting'
      ? html`<section class="duo-room-menu brackets">
          <h2>${formatName(state.format)} · ${state.ready.length}/${state.seatCount}</h2>
          <p><b>${t('房间码')} ${code}</b> · ${seatName(state.seat)}</p>
          <p>${state.ready.map((_, i) => html`<span class="seat">${seatName(i)}</span>`)}</p>
          <div class="duo-room-actions">
            <${Button} icon="link" onClick=${copyInvite}>${t('复制链接')}<//>
            ${state.seat === 0 && html`<${Button} variant="primary" icon="robot" disabled=${pending} onClick=${() => send('fillBots')}>${t('用 AI 补满空位')}<//>`}
            <${Button} icon="exit" onClick=${leaveRoom}>${t('离开房间')}<//>
          </div>
          ${manualInvite && html`<input readOnly aria-label=${t('复制链接')} value=${manualInvite}
            onFocus=${(event) => event.target.select()} />`}
        </section>`
      : null}
    ${(state.operator || warmMonster) && html`<div class="duo-camp-stack" hidden=${!state.operator} key=${state.code}>
      ${state.operator && html`<${CampScreen} key="operator" camp="operator" hidden=${showMonster} />`}
      ${(warmMonster || showMonster) && html`<${CampScreen} key="monster" camp="monster" hidden=${!showMonster} />`}
    </div>`}
    ${result && html`<div class="bar"><b>${result}</b><button onClick=${leaveRoom}>${t('返回')}</button></div>`}`;
}
export const hasDuoRoom = () => Boolean(state);

export function DuoScreen() {
  const [, update] = useState(() => { restore(); return 0; });
  const [format, setFormat] = useState(DEFAULT_FORMAT);
  const [settingsOpen, setSettingsOpen] = useState(false);
  useEffect(() => {
    refresh = update;
    if (code) send('join');
    return () => { stream?.abort(); stream = null; refresh = null; };
  }, []);
  const prep = state?.phase === 'prep' && state.hp[state.seat] > 0;
  const closeSettings = () => setSettingsOpen(false);
  return html`<main class="duo-screen">
    <div class="duo-toolbar">
      ${prep ? html`<nav class="duo-camps" aria-label=${t('攻防备战')}>
        ${[
          ['operator', 'shield', Number.isInteger(state.attackerSeat) && state.attackerSeat !== state.opponentSeat
            ? t('干员部署') + ' · ' + seatName(state.attackerSeat) : t('干员部署')],
          ['monster', 'sword', t('进攻配置')],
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
        <div><b>${t('房间码')} ${code}</b> · ${formatName(state.format)} · ${seatName(state.seat)}</div>
        ${state.phase !== 'waiting' ? html`<div>${phaseName()} · ${t('回合')} ${state.round}/${state.maxRounds}</div>
          <div class="duo-room-score">${state.hp.map((n, i) => html`<span key=${i}>${seatName(i)} ${n}</span>`)}</div>` : null}
      </div>` : null}
      <${Button} size="sm" variant="danger" icon="exit" block=${true} onClick=${async () => {
        if (state && !await leaveRoom()) return;
        location.assign('/duo/');
      }}>${t('返回大厅')}<//>
    <//>
  </main>`;
}
