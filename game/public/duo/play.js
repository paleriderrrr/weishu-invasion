import { render } from '../vendor/preact.module.js';
import { html } from '../js/ui/components.js';
import { initLang } from '../js/ui/lang.js';
import { t } from '../../shared/i18n.js';
import { MAX_ENEMY_TYPES, fitsGroup, partnerOf, teamOf } from '../../shared/duo.js';

await initLang();
document.title = t('双人协防对抗');
const root = document.getElementById('duo');
let key = sessionStorage.getItem('duo.key');
if (!key) {
  key = Array.from(crypto.getRandomValues(new Uint8Array(24)), (v) => v.toString(16).padStart(2, '0')).join('');
  sessionStorage.setItem('duo.key', key);
}
let code = sessionStorage.getItem('duo.room') || '';
let typed = new URL(location.href).searchParams.get('room') || '';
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
const bondName = (id) => catalog?.traits[id]?.name || id;
let moving = null;
let query = '',
  picker = '';
function forget() {
  code = '';
  state = null;
  catalog = null;
  selected = undefined;
  moving = null;
  query = '';
  picker = '';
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
    if (moving && !state.packs[moving]) moving = null;
    code = result.code;
    if (result.catalog) {
      catalog = result.catalog;
      selected ||= catalog.ops.find((o) => o.tier <= state.operatorShop.level)?.id;
    }
    sessionStorage.setItem('duo.room', code);
    if (type !== 'view') message = '';
  } catch (error) {
    message = error.message;
  } finally {
    pending = false;
    paint();
  }
}
function enter() {
  return html`<section class="room">
    <h2>${t('四人开局')}</h2>
    <p>${t('每人守一条线，也向对手派兵。漏怪由队友再守一次。')}</p>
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
function shopControls(side) {
  const enemy = side === 'enemy';
  const shop = enemy ? state.enemyShop : state.operatorShop;
  const locked = state.ready[state.seat];
  return html`<div class="controls">
    <b>${enemy ? t('敌人本部') : t('干员本部')} Lv.${shop.level}</b>
    <span>${t('整备资金')} ${shop.funds}</span>
    ${shop.upgradeCost !== null &&
    html`<button
      disabled=${locked || shop.funds < shop.upgradeCost}
      onClick=${() => send('upgrade', { side, level: shop.level })}
    >
      ${t('升本')} · ${shop.upgradeCost}
    </button>`}
    ${enemy &&
    html`<button
      disabled=${locked || shop.funds < shop.refreshCost}
      onClick=${() => send('rerollEnemies', { revision: shop.revision })}
    >
      ${t('刷新敌人')} · ${shop.refreshCost}
    </button>`}
  </div>`;
}
function defense() {
  const cells = [];
  for (let row = 9; row <= 12; row++)
    for (let col = 2; col <= 10; col++) {
      const legal = catalog.tiles.some((v) => v.row === row && v.col === col);
      const placed = state.units.find((v) => v.row === row && v.col === col);
      const name = catalog.ops.find((v) => v.id === placed?.chessId)?.name;
      cells.push(
        html`<button
          class=${'tile ' + (!legal ? 'empty' : placed ? 'occupied' : '')}
          disabled=${!legal || state.ready[state.seat]}
          aria-label=${[row, col, name || ''].join(',')}
          onClick=${() => send('tile', { row, col, id: selected || null, dir: direction })}
        >
          ${name || (legal ? '·' : '')}
        </button>`,
      );
    }
  return html`<section class="panel">
    <h2>${t('干员部署')} · ${state.units.length}/${state.deployCap}</h2>
    ${shopControls('operator')}
    <div class="controls">
      <select aria-label=${t('干员')} value=${selected} onChange=${(e) => (selected = e.target.value)}>
        ${catalog.ops
          .filter((o) => o.tier <= state.operatorShop.level)
          .map((o) => html`<option value=${o.id}>Lv.${o.tier} · ${o.name}</option>`)}
        <option value="">${t('撤下')}</option>
      </select>
      <select aria-label=${t('朝向')} value=${direction} onChange=${(e) => (direction = e.target.value)}>
        ${[
          ['RIGHT', '→'],
          ['LEFT', '←'],
          ['UP', '↑'],
          ['DOWN', '↓'],
        ].map(([v, n]) => html`<option value=${v}>${n}</option>`)}
      </select>
    </div>
    <div class="grid">${cells}</div>
    <small>${t('选干员后点击地格，敌人从右侧进入。')}</small>
  </section>`;
}
function monsterBoard(picked) {
  const {bounds, tiles, gates} = catalog.pen;
  const cells = [];
  for (let r = bounds.r1; r >= bounds.r0; r--) {
    for (let c = bounds.c0; c <= bounds.c1; c++) {
      const index = tiles.findIndex(tile => tile.r === r && tile.c === c);
      const gate = gates.findIndex(g => g.r === r && g.c === c);
      if (index < 0) {
        cells.push(html`<span class="pen-wall">${gate < 0 ? '' : gate === 0 ? t('上门') : t('下门')}</span>`);
        continue;
      }
      const tile = tiles[index], id = state.slots[index];
      const enemy = picked.find(e => e.id === id);
      cells.push(html`<button class=${moving && moving === id ? 'chosen' : ''}
        disabled=${state.ready[state.seat] || (!moving && !id)}
        title=${[tile.gateIndex === 0 ? t('上门') : t('下门'), r + ',' + c].join(' · ')}
        onClick=${() => {
          if (moving && moving !== id) send('position', {id:moving, row:r, col:c});
          moving = moving ? null : id;
          paint();
        }}><b>${tile.delay} s</b>${enemy && html`<span>${enemy.name} × ${state.packs[id]}</span>`}</button>`);
    }
  }
  return html`<div class="formation" aria-label=${t('出怪阵型')}
    style=${{'--cols':bounds.c1-bounds.c0+1}}>${cells}</div>`;
}
function offense() {
  const { used, count: total, traits } = state.formation;
  const picked = catalog.enemies.filter((e) => state.packs[e.id] > 0);
  const offers = state.enemyShop.offers.map((id) => catalog.enemies.find((e) => e.id === id));
  const matches = offers.filter((e) =>
    [e.name, e.id, ...e.bonds.map(bondName)].some((v) => v.toLowerCase().includes(query.toLowerCase())),
  );
  if (!matches.some((e) => e.id === picker)) picker = matches[0]?.id || '';
  const visible = [...picked];
  if (picker && !state.packs[picker]) visible.push(matches.find((e) => e.id === picker));
  const outgoing = picked.find(e => e.id === moving);
  const visibleTags = new Set(visible.flatMap((e) => e.bonds));
  return html`<section class="panel">
    <h2>${t('编队战力')} · ${used}/${state.budget}</h2>
    <small>${t('实际出兵')} × ${total} · ${t('编队容量')} ${state.formation.space}/${state.capacity}</small>
    ${shopControls('enemy')}
    ${monsterBoard(picked)}
    <small>${t('点击怪物，再点目标格换位。格内秒数为整组开始出怪的时间。')}</small>
    <details>
      <summary>${t('羁绊效果')}</summary>
      ${[...visibleTags].map(tag => {
        const bond = catalog.traits[tag], members = traits[tag] || 0;
        return html`<p><b>${bondName(tag)} · ${members}${t('种')}</b> ·
          ${bond.thresholds.map(n => (members >= n ? '✓ ' : '') + n).join(' / ')}
          <br/><small class="bond-desc">${tag === 'mon_main_slug'
            ? t('源石虫达到第一档和第二档时，全组生命分别增加15%和30%。')
            : bond.desc}</small></p>`;
      })}
    </details>
    <div class="controls">
      <input
        type="search"
        aria-label=${t('搜索敌人')}
        placeholder=${t('搜索敌人')}
        value=${query}
        onInput=${(e) => {
          query = e.target.value.trim();
          paint();
        }}
      />
      <select
        aria-label=${t('敌人')}
        value=${picker}
        onChange=${(e) => {
          picker = e.target.value;
          paint();
        }}
      >
        ${matches.map(
          (e) =>
            html`<option value=${e.id}>
              Lv.${e.tier} · ${e.name} × ${e.group.size} · ${e.bonds.map(bondName).join('/')}
            </option>`,
        )}
      </select>
      <strong>${picked.length}/${MAX_ENEMY_TYPES} · ${t('本次候选')} ${matches.length}/${offers.length}</strong>
    </div>
    ${visible.map((e) => {
      const count = state.packs[e.id] || 0;
      const change = (v) => send('pack', { id: e.id, count: v });
      return html`<div class="pack">
        <div>
          ${e.name} × ${count}<small
            >Lv.${e.tier} ·
            ${e.bonds
              .map((b) => bondName(b) + (state.formation.tiers[b] ? ' ✓' : ''))
              .join(' / ') || '—'}
            · ${t('每组')} × ${e.group.size} · ${t('编队战力')} ${e.group.cost} · ${t('编队容量')}
            ${e.group.original}
            ${e.group.normalization < 1 &&
            html` · ${t('单体属性折算')} ${(e.group.normalization * 100).toFixed(1)}%`}</small
          >
        </div>
        <div class="row">
          ${!count && outgoing && html`<button
            disabled=${state.ready[state.seat] || !fitsGroup(state.formation, state, e.group, outgoing.group, state.packs[moving])}
            onClick=${() => send('replace', {id:e.id, out:moving, count:state.packs[moving]})}
          >${t('换入')} · ${outgoing.name} → ${e.name}</button>`}
          <button
            aria-label=${'− ' + e.name}
            disabled=${!count || state.ready[state.seat]}
            onClick=${() => change(count - e.group.size)}
          >
            −
          </button>
          <button
            aria-label=${'+ ' + e.name}
            disabled=${used + e.group.cost > state.budget ||
            state.formation.space + e.group.original > state.capacity ||
            (!count && picked.length >= MAX_ENEMY_TYPES) ||
            state.ready[state.seat]}
            onClick=${() => change(count + e.group.size)}
          >
            +
          </button>
        </div>
      </div>`;
    })}
  </section>`;
}
function battle() {
  return html`<section class="panel">
    <h2>${phaseName()} · ${seatName(state.seat)}</h2>
    <div class="field">
      ${state.board.map(
        (u) =>
          html`<span
            class=${'unit ' + u.side}
            title=${Math.ceil(u.hp) + ' / ' + Math.ceil(u.maxHp)}
            style=${{ left: ((u.x - 1.5) / 9) * 100 + '%', top: ((u.y - 8.5) / 4) * 100 + '%' }}
            >${u.name}</span
          >`,
      )}
    </div>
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
    ${prep && state.round === 1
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
      ? html`<div class="bar">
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
          <div class="panels">${defense()}${offense()}</div>`
      : null}
    ${['duel', 'assist'].includes(state.phase) ? battle() : null}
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
function paint() {
  render(
    html`<header>
        <h1>${t('双人协防对抗')}</h1>
        <a href="/">${t('返回大厅')}</a>
      </header>
      ${state && catalog ? room() : enter()}
      <p class="notice" role="status">${message}</p>`,
    root,
  );
}
paint();
if (code) await send('join');
setInterval(() => {
  if (state && state.phase !== 'over') send('view');
}, 500);
