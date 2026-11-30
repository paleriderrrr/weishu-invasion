import { Match } from '../../../game_ops/server/match/Match.js';
import { previewOf, bountySpawns } from '../../../game_ops/server/match/waves.js';
import { FieldRunner } from '../../../game_ops/server/match/fields.js';
import { planUnite } from '../../../game_ops/server/match/unite.js';
import { partnerOf, rivalOf, PREP_MS } from '../../shared/duo.js';

export class OperatorMatch extends Match {
  // Native Match owns the draft, economy, preparation, AI, battles and settlement.
  // The room supplies attacking waves, assigns the helper and decides which team wins.
  enterPrep() {
    this.enemies.startMarketRound(this.round);
    for (const p of this.alivePlayers()) if (p.botControlled) this.enemies.buyForBot(p.seat);
    super.enterPrep();
    if (this.phase === 'PREP') this.setDeadline(Math.max(PREP_MS / 1000, this.gd.prepTime(this.round) + 30), () => this.prepDeadline());
  }

  rivals() {
    const ids = this.order.map(p => p.alive && this.order[rivalOf(p.seat)].alive ? rivalOf(p.seat) : null);
    const spare = this.alivePlayers().filter(p => ids[p.seat] === null);
    const a = spare.find(p => p.seat < 2), b = spare.find(p => p.seat >= 2);
    if (a && b) { ids[a.seat] = b.seat; ids[b.seat] = a.seat; }
    return ids;
  }

  nextEnemiesFor(p) {
    if (this.phase !== 'PREP' || !this.enemies || !this.wave) return super.nextEnemiesFor(p);
    if (!p.alive) return [];
    const attacker = this.rivals()[p.seat];
    const incoming = attacker == null ? { spawns: [], routes: [] } : this.enemies.outgoing(attacker, this.gd, this.round);
    const wave = { ...this.wave, ...incoming, actions: [] };
    return previewOf([...wave.spawns, ...bountySpawns(this.gd, this.round, wave, p.bounties, p.playerId)]);
  }

  _pullOpsWaveNow() {
    const rivals = this.rivals();
    this.wave = { ...this.wave, sourceId: null, actions: [], spawns: [], invasionWave: true, timeLimit: Math.max(90, this.wave.timeLimit) };
    this._duelWaves = new Map(this.alivePlayers().map(p => {
      const attacker = rivals[p.seat];
      const incoming = attacker === null ? { spawns: [], routes: [] } : this.enemies.outgoing(attacker, this.gd, this.round);
      return [p.seat, { ...this.wave, ...incoming }];
    }));
  }

  _afterCombat() {
    if (this.phase !== 'COMBAT') return;
    const lanes = [];
    for (const [id, result] of this.lastResults) {
      result.leaked = result.leaked.filter(l => l.counted !== false && l.goalReached === true);
      if (!result.leaked.length) continue;
      const p = this.players.get(id), helper = this.order[partnerOf(p.seat)];
      if (!p.alive || !helper.alive) continue;
      const other = this.lastResults.get(helper.playerId);
      const lane = planUnite(this, new Map([[id, result], [helper.playerId, { ...other, perfect: true, leaked: [] }]]));
      if (lane) lanes.push(lane);
    }
    if (!lanes.length) { this.settle(null, null); return; }
    const plan = { helpers: lanes.flatMap(l => l.helpers), leakers: lanes.flatMap(l => l.leakers),
      leaked: lanes.flatMap(l => l.leaked), notReentered: new Map(lanes.flatMap(l => [...l.notReentered])) };
    this.phase = 'UNITE';
    this.unitePlan = plan;
    this.fields = lanes.map(lane => {
      const helper = lane.helpers[0];
      const fieldId = 'u:' + helper.playerId;
      const opts = this._uniteOpts(lane, this.wave.timeLimit);
      opts.fieldId = fieldId;
      opts.flags.duelGateLeaks = true;
      return { fieldId, kind: 'unite', players: [helper.playerId], battle: this.newBattle(opts), live: true };
    });
    this.deadline = this.sched.now() + this.wave.timeLimit * 1000 / this.gameSpeed;
    this._defaultWatch();
    this.markPublic();
    this.runner = new FieldRunner(this, this.fields, { onDone: runner => {
      const perPlayer = {};
      for (const field of this.fields) {
        const result = runner.resultOf(field);
        this._collectSimErrors(field, result);
        const id = field.players[0], pp = result.perPlayer[id];
        if (pp) perPlayer[id] = { ...pp, leaked: pp.leaked.filter(l => l.goalReached === true) };
        if (result.synthetic) {
          const owner = this.order[partnerOf(this.players.get(id).seat)].playerId;
          plan.notReentered.set(owner, this.lastResults.get(owner).leaked.length);
        }
        field.live = false;
      }
      this.settle(plan, { perPlayer, unspawned: [] });
    } });
    this.runner.start();
  }

  afterSettle() {
    const totals = [0, 0];
    for (const p of this.order) totals[Math.floor(p.seat / 2)] += p.lp;
    if (totals.includes(0) || this.round >= this.gd.lastRound) {
      this.teamTotals = totals;
      this.finish({ victory: true, reason: 'completed' });
    } else super.afterSettle();
  }
}
