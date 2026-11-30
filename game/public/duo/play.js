import { useState, useEffect, useRef, useLayoutEffect } from '../vendor/hooks.module.js';
import { NativeField, fieldClient } from './field.js';
import { Button, TierChip, html } from '../js/ui/components.js';
import { Img } from '../js/ui/gameComponents.js';
import { chessAvatarUrl } from '../js/ui/assetUrls.js';
import { t } from '../../shared/i18n.js';
import { partnerOf, teamOf } from '../../shared/duo.js';

let refresh;
let side = 'operator';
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
  selected,
  direction = 'RIGHT',
  message = '',
  pending = false;
const seatName = (i) => (teamOf(i) === 0 ? 'A' : 'B') + ((i % 2) + 1) + (state?.bots?.[i] ? ' · AI' : '');
const phaseName = () =>
  ({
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
  selected = undefined;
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
    const response = await fetch('/duo/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Duo-Seat': key },
      body: JSON.stringify({ type, code, round, ...extra }),
      signal: AbortSignal.timeout(7000),
    });
    const result = await response.json();
    if (!response.ok) {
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
        BUDGET: t('编队战力或容量不足'),
        PHASE: t('当前阶段无法操作'),
      };
      throw new Error(errors[result.error] || t('操作失败'));
    }
    if (result.left) {
      forget();
      return;
    }
    state = result;
    code = result.code;
    if (result.catalog) {
      catalog = result.catalog;
      selected ||= catalog.ops.find((o) => o.tier <= state.operatorShop.level)?.id;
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
function enter() {
  return html`<section class="room">
    <h2>${t('四人开局')}</h2>
    <div class="controls">
      <button class="primary" onClick=${() => send('create')}>${t('创建房间')}</button>
      <input
        aria-label=${t('房间码')}
        maxlength="6"
        placeholder=${t('房间码')}
        value=${typed}
        onInput=${(e) => (typed = e.target.value.trim().toUpperCase())}
      />
      <button onClick=${() => send('join', { code: typed.toUpperCase() })}>${t('加入房间')}</button>
    </div>
  </section>`;
}
function field() {
  const editable = () => state.phase === 'prep' && !state.ready[state.seat];
  function tile({row, col}) {
    if (!editable() || !catalog.tiles.some(t => t.row === row && t.col === col)) return;
    const placed = state.units.find(u => u.chessId === selected);
    if (placed && (placed.row !== row || placed.col !== col)) send('moveOperator', {id: selected, row, col});
    else send('tile', {row, col, id: selected, dir: direction});
  }
  function select(piece) {
    if (!editable()) return;
    selected = piece.id;
    direction = state.units.find(u => u.chessId === selected)?.dir || direction;
    paint();
  }
  function drop(piece, {row, col}) {
    if (editable() && piece) send('moveOperator', {id: piece.id, row, col});
  }
  return html`<${NativeField} side="operator" state=${state} catalog=${catalog}
    onTile=${tile} onPiece=${select} onDrop=${drop} />`;
}

function MonsterScreen() {
  const host = useRef(null);
  useLayoutEffect(() => {
    host.current.duoSeat = () => ({state, catalog, send, message});
    host.current.dispatchEvent(new Event('duo-update'));
  });
  return html`<iframe class="duo-monster-screen" ref=${host} src="/duo/monster-screen" title=${t('出怪阵型')} />`;
}
const arrows = { RIGHT: '→', LEFT: '←', UP: '↑', DOWN: '↓' };

function UnitCard({ unit, art, active, onClick }) {
  const record = art?.data.chess[unit.chessId || unit.id];
  const src = chessAvatarUrl(art?.assets.manifest, record);
  return html`<button type="button" class="duo-unit-card" aria-pressed=${active} onClick=${onClick}>
    <span class="duo-portrait"><${Img} src=${src} fallback=${unit.name[0]} />
      <${TierChip} tier=${unit.tier} size="sm" />
    </span>
    <span class="duo-unit-label">${unit.name}</span>
  </button>`;
}

function OperatorPreparation() {
  const [art, setArt] = useState(null);
  useEffect(() => {
    let mounted = true;
    fieldClient('operator', catalog.versionDir).then(client => { if (mounted) setArt(client); }).catch(() => {});
    return () => { mounted = false; };
  }, []);
  const locked = state.ready[state.seat], shop = state.operatorShop;
  const placed = state.units.find(u => u.chessId === selected);
  function card(unit) {
    function choose() {
      selected = unit.id;
      direction = state.units.find(u => u.chessId === selected)?.dir || direction;
      paint();
    }
    return html`<${UnitCard} key=${unit.id} unit=${unit} art=${art} active=${selected === unit.id} onClick=${choose} />`;
  }
  return html`<section class="duo-preparation">
    <div class="controls"><b>${t('干员本部')} Lv.${shop.level}</b> ${t('整备资金')} ${shop.funds}
      ${shop.upgradeCost !== null && html`<${Button} size="sm" disabled=${locked || shop.funds < shop.upgradeCost}
        onClick=${() => send('upgrade', {side: 'operator', level: shop.level})}>${t('升本')} · ${shop.upgradeCost}</${Button}>`}
    </div>
    <h2>${t('部署')} <small>${state.units.length}/${state.deployCap}</small></h2>
    <div class="duo-roster">${state.units.map(p => card(catalog.ops.find(o => o.id === p.chessId)))}</div>
    <h2>${t('本次候选')}</h2>
    <div class="duo-offers">${catalog.ops.filter(u => u.tier <= shop.level).map(card)}</div>
    <div class="controls"><select aria-label=${t('朝向')} value=${direction} disabled=${locked}
      onChange=${e => { direction = e.target.value; if (placed) send('tile', {id: selected, row: placed.row, col: placed.col, dir: direction}); }}>
      ${Object.entries(arrows).map(([dir, arrow]) => html`<option value=${dir}>${arrow}</option>`)}
    </select>${placed && html`<${Button} size="sm" disabled=${locked}
      onClick=${() => send('tile', {id: null, row: placed.row, col: placed.col})}>${t('撤下')}</${Button}>`}</div>
  </section>`;
}
function room() {
  const prep = state.phase === 'prep' && state.hp[state.seat] > 0,
    over = state.phase === 'over';
  const result =
    state.teamHp[0] === state.teamHp[1]
      ? t('平局')
      : (state.teamHp[0] > state.teamHp[1] ? 'A' : 'B') + ' · ' + t('胜利');
  return html`<div class="bar">
      <strong>${t('房间码')} ${code} · ${seatName(state.seat)}</strong
      ><span>${phaseName()} · ${state.round}/${state.maxRounds}</span>
      <span class="score"
        >${state.phase !== 'waiting' && state.hp.map((n, i) => seatName(i) + ' ' + n).join(' / ')}</span
      >
    </div>
    ${state.phase === 'waiting'
      ? html`<section class="panel">
          <h2>${t('等待玩家')} · ${state.ready.length}/4</h2>
          <p>${state.ready.map((_, i) => html`<span class="seat">${seatName(i)}</span>`)}</p>
          ${state.seat === 0 && html`<button class="primary" disabled=${pending} onClick=${() => send('fillBots')}>${t('用 AI 补满空位')}</button>`}
          <button onClick=${() => send('leave')}>${t('离开房间')}</button>
        </section>`
      : null}
    ${prep && side === 'operator' && state.round === 1
      ? html`<label class="controls"
          >${t('开局策略')}
          <select
            aria-label=${t('开局策略')}
            value=${state.bandId}
            disabled=${state.ready[state.seat]}
            onChange=${(e) => send('band', { id: e.target.value })}
          >
            ${catalog.bands.map(
              (b) =>
                html`<option value=${b.id} disabled=${b.id === state.partnerBand}>${b.name} · ${b.hp} HP</option>`,
            )}
          </select></label
        >`
      : null}
    ${prep
      ? html`<div class="bar" hidden=${side === 'monster'}>
            <span
              >${t('对手')} ${state.rival === null ? '—' : seatName(state.rival)} · ${t('队友')}
              ${seatName(partnerOf(state.seat))}</span
            >
            <button class="primary" onClick=${() => send('ready', { value: !state.ready[state.seat] })}>
              ${state.ready[state.seat] ? t('取消准备') : t('准备就绪')} ·
              ${state.ready.filter(Boolean).length}/${state.hp.filter((n) => n > 0).length}
            </button>
            <b>${Math.max(0, Math.ceil((state.deadline - Date.now()) / 1000))} s</b>
          </div>
          <nav class="controls duo-camps">${['operator', 'monster'].map(camp => html`<${Button} size="sm" active=${side === camp}
            onClick=${() => { side = camp; paint(); }}>${camp === 'operator' ? t('干员部署') : t('出怪阵型')}</${Button}>`)}</nav>
          ${side === 'monster' ? html`<${MonsterScreen} />` : html`<div class="duo-workspace">${field()}
            <aside class="duo-tools"><${OperatorPreparation} /></aside></div>`}`
      : null}
    ${state.battle ? field() : ['duel', 'assist'].includes(state.phase) && html`<p>${t('等待队友')}</p>`}
    ${over
      ? html`<h2>${result}</h2>
          <button onClick=${forget}>${t('返回')}</button>`
      : null}
    ${state.history.length
      ? html`<footer>
          <h2>${t('回合记录')}</h2>
          <ol>
            ${state.history.map(
              (h) =>
                html`<li>
                  ${t('首防漏怪')} ${h.leaks.map((n, i) => seatName(i) + ' × ' + n).join(' / ')} · ${t('协防失守')}
                  ${h.damage.map((n, i) => seatName(i) + ' −' + n).join(' / ')}
                </li>`,
            )}
          </ol>
        </footer>`
      : null}`;
}
export function DuoScreen() {
  const [, update] = useState(() => { restore(); return 0; });
  useEffect(() => {
    refresh = update;
    if (code) send('join');
    const timer = setInterval(() => {
      if (state && state.phase !== 'over') {
        const battle = state.battle;
        send('view', {fieldId: battle?.meta.fieldId, since: battle?.events.at(-1)?.gt});
      }
    }, 400);
    return () => { clearInterval(timer); refresh = null; };
  }, []);
  return html`<main class="duo-screen">
    <link rel="stylesheet" href="/duo/screen.css" />
    <header><h1>${t('双人协防对抗')}</h1><a href="/">${t('返回大厅')}</a></header>
    ${state && catalog ? room() : enter()}
    <output class="notice" role="status">${message}</output>
  </main>`;
}
