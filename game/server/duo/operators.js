import { Match } from '../../../game_ops/server/match/Match.js';
import { previewOf, bountySpawns } from '../../../game_ops/server/match/waves.js';
import { FieldRunner } from '../../../game_ops/server/match/fields.js';
import { planUnite } from '../../../game_ops/server/match/unite.js';
import { uniteLeft } from '../../../game_ops/server/sim/spec.js';
import { partnerOf, rivalOf, PREP_MS } from '../../shared/duo.js';

const reachedGate = leak => leak.goalReached === true && leak.counted !== false && !leak.uniteRuntime;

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

  _startRoundAfterOffers(round) {
    this._duelWaves = null;
    super._startRoundAfterOffers(round);
    if (this.wave) this.wave = this.waveFrom(null);
  }

  waveFrom(attacker) {
    const incoming = attacker == null ? { spawns: [], routes: [] } : this.enemies.outgoing(attacker, this.gd, this.round);
    return { ...this.wave, ...incoming, sourceId: null, actions: [], invasionWave: true,
      timeLimit: Math.max(90, this.wave.timeLimit) };
  }

  nextEnemiesFor(p) {
    if (!this.enemies || !this.wave || this._duelWaves) return super.nextEnemiesFor(p);
    if (!p.alive) return [];
    const wave = this.waveFrom(this.rivals()[p.seat]);
    return previewOf([...wave.spawns, ...bountySpawns(this.gd, this.round, wave, p.bounties, p.playerId)]);
  }

  _normalOpts(p, options) {
    if (!options?.preview) return super._normalOpts(p, options);
    const base = this.wave;
    // The native rehearsal reads the shared template. Give it this defender's matchup for the synchronous build.
    this.wave = this._duelWaves?.get(p.seat) ?? this.waveFrom(this.rivals()[p.seat]);
    try { return super._normalOpts(p, options); }
    finally { this.wave = base; }
  }

  _pullOpsWaveNow() {
    const rivals = this.rivals();
    this.wave = this.waveFrom(null);
    this._duelWaves = new Map();
    for (const attacker of this.alivePlayers()) {
      const defender = rivals[attacker.seat];
      if (defender !== null) this._duelWaves.set(defender, this.waveFrom(attacker.seat));
    }
  }

  _defaultWatch() {
    if (this.phase !== 'UNITE') return super._defaultWatch();
    this.watchers.clear();
    for (const p of this._viewers()) {
      const field = this.fields.find(f => f.players.includes(p.playerId)) ??
        this.fields.find(f => f.leakerId === p.playerId) ??
        this._watchTargetField(p, this.fields) ?? this.fields[0];
      if (field) {
        this.watchers.set(p.playerId, field.fieldId);
        if (p.connected) this._sendField(p.playerId, field.fieldId);
      }
    }
  }

  _uniteLeft(p) {
    if (this.phase !== 'UNITE') return null;
    const id = p?.playerId;
    const field = this.fields.find(f => f.leakerId === id);
    if (!field) return null;
    const extra = this.unitePlan.notReentered.get(id) || 0;
    if (field.battle.finished) {
      const result = this.runner?.resultOf(field) ?? field.battle.result();
      if (result.synthetic) return this.lastResults.get(id).leaked.length;
      return extra + this.assistLeaks(field, result).length;
    }
    const sent = this.unitePlan.leaked.filter(l => l.sourcePlayerId === id).length;
    const standing = uniteLeft(field.battle)?.[id] ?? (field.battle.started ? 0 : sent);
    return extra + Math.min(standing, sent);
  }

  assistLeaks(field, result) {
    const leaks = result.perPlayer[field.players[0]]?.leaked || [];
    return leaks.filter(leak => leak.sourcePlayerId === field.leakerId && reachedGate(leak));
  }

  _afterCombat() {
    if (this.phase !== 'COMBAT') return;
    const lanes = [];
    for (const [id, result] of this.lastResults) {
      result.leaked = result.leaked.filter(reachedGate);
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
      return { fieldId, kind: 'unite', players: [helper.playerId], leakerId: lane.leakers[0].playerId,
        battle: this.newBattle(opts), live: true };
    });
    this.deadline = this.sched.now() + this.wave.timeLimit * 1000 / this.gameSpeed;
    this._defaultWatch();
    this.markPublic();
    this.runner = new FieldRunner(this, this.fields, { onTick: runner => {
      if (runner.ticks % 30 === 0) this.markPublic();
    }, onDone: runner => {
      const perPlayer = {};
      for (const field of this.fields) {
        const result = runner.resultOf(field);
        this._collectSimErrors(field, result);
        const id = field.players[0], pp = result.perPlayer[id];
        if (pp) perPlayer[id] = { ...pp, leaked: this.assistLeaks(field, result) };
        if (result.synthetic) plan.notReentered.set(field.leakerId, this.lastResults.get(field.leakerId).leaked.length);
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
