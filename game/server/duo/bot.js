import { positionClass } from '../../../game_ops/server/match/board.js';
import { MAX_ENEMY_TYPES } from '../../shared/duo.js';

function defend(m, p, act) {
  const level = p.operatorShop.level;
  const cap = Math.min(m.gd.deployCap, m.round + 2);
  const choices = p.shopRng.shuffle(m.ops.filter(id => m.gd.tierOf(id) <= level))
    .sort((a, b) => m.gd.tierOf(b) - m.gd.tierOf(a));
  // Cover both routes, starting near the centre so ranged units can face the entrances.
  const distance = t => Math.abs(t.col - 6) + Math.min(Math.abs(t.row - 9), Math.abs(t.row - 12));
  const tiles = [...m.base.maps[0]].sort((a, b) => distance(a) - distance(b));
  for (const {row, col, type} of tiles) {
    const old = p.units.find(u => u.row === row && u.col === col);
    if (!old && p.units.length >= cap) continue;
    const id = choices.find(id => {
      if (old && m.gd.tierOf(id) <= m.gd.tierOf(old.chessId)) return false;
      if (p.units.some(u => u.chessId === id)) return false;
      const pos = positionClass(m.raw.chess[id]);
      return pos === 'melee' ? type === 'melee' : pos !== 'high' || type === 'ranged';
    });
    if (id) act({type:'tile', row, col, id, dir:'RIGHT'});
  }
}

function attack(m, p, seat, act) {
  const {cards, groups, pen, rounds} = m.plan;
  const pool = [...new Set([...Object.keys(p.packs), ...p.enemyShop.offers])];
  const target = {}, bonds = new Set();
  let {budget, capacity} = rounds[m.round];
  while (true) {
    const options = pool.filter(id => groups[id].cost <= budget && groups[id].original <= capacity &&
      (target[id] || Object.keys(target).length < MAX_ENEMY_TYPES));
    if (!options.length) break;
    const score = id => groups[id].cost / groups[id].original *
      (target[id] ? 1 : 1.3 + 0.35 * cards[id].bonds.filter(b => bonds.has(b)).length);
    const id = options.reduce((best, id) => score(id) > score(best) ? id : best);
    const group = groups[id];
    target[id] = (target[id] || 0) + group.size;
    for (const bond of cards[id].bonds) bonds.add(bond);
    capacity -= group.original;
    budget -= group.cost;
  }
  // Release unwanted groups before adding others, so every intermediate army is legal.
  for (const [id, count] of Object.entries(p.packs)) {
    if (count > (target[id] || 0)) act({type:'pack', id, count:target[id] || 0});
  }
  for (const [id, count] of Object.entries(target)) {
    if (count > (p.packs[id] || 0)) act({type:'pack', id, count});
  }
  // Tough monsters lead; supporting groups follow on alternating routes.
  const order = Object.keys(target).sort((a,b) => cards[b].stats.maxHp - cards[a].stats.maxHp);
  const taken = new Set();
  for (const [i,id] of order.entries()) {
    const lane = (seat + i) % 2;
    const delay = Math.floor(i / 2) * 7.5;
    const options = pen.tiles.filter(t => t.gateIndex === lane && !taken.has(t));
    const tile = options.reduce((best,t) => Math.abs(t.delay-delay) < Math.abs(best.delay-delay) ? t : best);
    act({type:'position', id, row:tile.r, col:tile.c});
    taken.add(tile);
  }
}

export function prepareBot(m, seat, now) {
  const p = m.players[seat];
  const act = action => m.edit(seat, { ...action, round:m.round }, now);
  for (const [side, shop, gd] of [['operator',p.operatorShop,m.gd], ['enemy',p.enemyShop,m.inv]]) {
    const cost = gd.upgradeBase(shop.level);
    if (cost !== null && cost <= shop.funds) act({type:'upgrade',side,level:shop.level});
  }
  defend(m,p,act);
  attack(m,p,seat,act);
  act({type:'ready',value:true});
}
