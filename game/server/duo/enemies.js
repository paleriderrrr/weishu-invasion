import { Match } from '../match/Match.js';
import { SharedPool } from '../match/pool.js';
import { boardOrder, tileKey } from '../match/board.js';
import { enemyKeyOfChess } from '../match/monsterWave.js';
import { prepareInvasion, groupWave, deployableSpecies, invasionPen } from './invasion.js';
import { duoGroupChess, duoTeamBonds } from '../../shared/duoGroups.js';

// Keep the original invasion shop, finite pool, inventory, rewards and elite merge.
export class EnemyMarket extends Match {
  constructor(options, operators) {
    const teamMonsterBalance = options.format === '2v2';
    const bonds = teamMonsterBalance ? duoTeamBonds(options.data.bonds) : options.data.bonds;
    super({ ...options, data: { ...options.data, teamMonsterBalance, bonds,
      chess: duoGroupChess(options.data.chess, teamMonsterBalance),
      duoGroupSpecies: deployableSpecies(operators.gd) } });
    this.operators = operators;
    this.stageId = operators.stageId;
    this.stage = operators.stage;
    this.plan = prepareInvasion(this.gd, this.rngSetup, operators.gd, this.bannedChess, this.stage);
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

  deployMapFor() {
    return new Map(this.plan.pen.tiles.map(({ r, c }) => [tileKey(r, c), 'melee']));
  }

  startMarketRound(round) {
    if (this.stageId !== this.operators.stageId) {
      this.stageId = this.operators.stageId;
      this.stage = this.operators.stage;
      this.plan.pen = invasionPen(this.stage);
    }
    this.round = round;
    for (const p of this.order) {
      if (!p.alive) continue;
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

  buyForBot(seat) {
    const p = this.order[seat];
    const available = this.plan.pen.tiles.filter(tile => !p.board.has(tile.r + ',' + tile.c));
    const deploy = () => {
      for (const piece of [...p.hand]) {
        if (!piece || piece.kind !== 'chess' || !available.length) continue;
        const tile = available[0], to = { area: 'board', row: tile.r, col: tile.c };
        if (p.move(piece.uid, to, 'LEFT').ok) available.shift();
      }
    };
    deploy();
    for (const [i, slot] of p.shop.slots.entries()) {
      if (slot?.kind === 'chess' && !slot.sold && p.buy(i).ok) deploy();
    }
    if (p.board.size && p.shop.upgradePrice <= p.funds) p.levelUp();
  }
}
