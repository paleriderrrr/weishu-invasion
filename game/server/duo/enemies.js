import { Match } from '../match/Match.js';
import { SharedPool } from '../match/pool.js';
import { boardOrder } from '../match/board.js';
import { enemyKeyOfChess } from '../match/monsterWave.js';
import { prepareInvasion, groupWave } from './invasion.js';
import { MAX_ENEMY_TYPES } from '../../shared/duo.js';

// Keep the original invasion shop, finite pool, inventory, rewards and elite merge.
export class EnemyMarket extends Match {
  constructor(options, operators) {
    super(options);
    this.plan = prepareInvasion(this.gd, this.rngSetup, operators.gd, this.bannedChess);
    const allowed = new Set(Object.values(this.plan.cards).map(c => c.chessId));
    this.pool = new SharedPool(this.gd, { banned: this.gd.visibleChess.filter(id => !allowed.has(id)) });
    this.gd.refreshInvasionBondBalance({ revision: 'duo', overrides: { invasionBonds: this.plan.overrides } });
    const byTier = new Map();
    for (const id of operators.gd.visibleChess) {
      const card = operators.gd.chess(id);
      if (!card.isGolden && !byTier.has(card.tier)) byTier.set(card.tier, id);
    }
    const counterpart = id => {
      const op = byTier.get(this.gd.tierOf(id));
      return this.gd.isGolden(id) ? operators.gd.goldenIdOf(op) : op;
    };
    this.gd.chessPrice = id => operators.gd.chessPrice(counterpart(id));
    this.gd.sellPrice = id => operators.gd.sellPrice(counterpart(id));
    this.gd.rewardOffer = () => operators.gd.rewardOffer();
    this.gd.mergeCount = () => 3;
    this.phase = 'PREP';
  }

  // Native 4v4 publishes through a cross-server file. These seats share their room in memory.
  _publishMonsterLineup() {}
  _baseMonsterSpawns() { return []; }

  startMarketRound(round) {
    this.round = round;
    for (const p of this.order) {
      if (round > 1) p.endPrep();
      p.startRound(round);
    }
  }

  group(piece) {
    return this.plan.groups[enemyKeyOfChess(this.gd.baseIdOf(piece.id), this.gd)];
  }

  lineup(seat) {
    return boardOrder(this.order[seat].board).flatMap(({r, c, piece}) => {
      if (piece.kind !== 'chess' || !this.group(piece)) return [];
      const tile = this.plan.pen.tiles.find(t => t.r === r && t.c === c);
      return tile ? [{ chessId: piece.id, uid: piece.uid, r, c, gateIndex: tile.gateIndex, sourcePlayerId: 'duo-' + seat }] : [];
    });
  }

  outgoing(seat, operators, round) {
    return groupWave(this.lineup(seat), this.plan, this.gd, operators, round);
  }

  preview(seat) {
    const entries = this.lineup(seat).map(unit => {
      const tile = this.plan.pen.tiles.find(t => t.r === unit.r && t.c === unit.c);
      const enemyKey = enemyKeyOfChess(unit.chessId, this.gd);
      return { uid: unit.uid, enemyKey, gate: tile.gateIndex ? 'lower' : 'upper',
        count: this.group({ id: unit.chessId }).size, time: tile.delay, interval: 0.25 };
    }).sort((a,b) => a.time - b.time || a.uid - b.uid);
    let batch = 0, last;
    return entries.map(entry => {
      if (entry.time !== last) batch++;
      last = entry.time;
      return { ...entry, batch };
    });
  }

  permitsMove(p, uid, to) {
    if (to?.area !== 'board' && to?.area !== 'hand') return true;
    const from = p.find(uid);
    if (!from || from.piece.kind !== 'chess') return true;
    const dest = to.area === 'board' ? p.board.get(to.row + ',' + to.col) : p.hand[to.idx];
    const projected = [...p.board.values()].filter(v => v.kind === 'chess' && v !== from.piece && v !== dest);
    if (to.area === 'board') projected.push(from.piece);
    if (from.area === 'board' && dest?.kind === 'chess' && dest !== from.piece) projected.push(dest);
    let cost = 0, space = 0;
    for (const piece of projected) {
      const group = this.group(piece);
      if (!group) return false;
      cost += group.cost;
      space += group.original;
    }
    const limits = this.plan.rounds[this.round];
    return projected.length <= MAX_ENEMY_TYPES && cost <= limits.budget && space <= limits.capacity;
  }

  buyForBot(seat) {
    const p = this.order[seat];
    const available = this.plan.pen.tiles.filter(tile => !p.board.has(tile.r + ',' + tile.c));
    const deploy = () => {
      for (const piece of [...p.hand]) {
        if (!piece || piece.kind !== 'chess' || !available.length) continue;
        const tile = available[0], to = { area: 'board', row: tile.r, col: tile.c };
        if (this.permitsMove(p, piece.uid, to) && p.move(piece.uid, to, 'LEFT').ok) available.shift();
      }
    };
    deploy();
    for (const [i, slot] of p.shop.slots.entries()) {
      if (slot?.kind === 'chess' && !slot.sold && p.buy(i).ok) deploy();
    }
    if (p.board.size && p.shop.upgradePrice <= p.funds) p.levelUp();
  }
}
