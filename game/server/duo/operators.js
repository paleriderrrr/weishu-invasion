import { Match } from '../../../game_ops/server/match/Match.js';
import { previewOf, bountySpawns } from '../../../game_ops/server/match/waves.js';
import { FieldRunner } from '../../../game_ops/server/match/fields.js';
import { planUnite } from '../../../game_ops/server/match/unite.js';
import { uniteLeft } from '../../../game_ops/server/sim/spec.js';
import { DEFAULT_FORMAT, partnerOf, rivalOf, teamOf, PREP_MS } from '../../shared/duo.js';
import { validateDuoResult } from './localCombat.js';

const reachedGate = leak => leak.goalReached === true && leak.counted !== false && !leak.uniteRuntime;

export class OperatorMatch extends Match {
  constructor(options) {
    super(options);
    // OPS_MODE enables the operator runtime, including the legacy 4v4 income bonus.
    this.gd.allianceEconomy = false;
    this.format = options.format ?? DEFAULT_FORMAT;
    this.teamMode = this.format === '2v2';
    this.battleTargets = null;
  }

  // Native Match owns the draft, economy, preparation, AI, battles and settlement.
  // The room supplies attacking waves, assigns the helper and decides which team wins.
  enterPrep() {
    this.enemies.startMarketRound(this.round);
    for (const p of this.alivePlayers()) if (p.botControlled) this.enemies.buyForBot(p.seat);
    super.enterPrep();
    if (this.phase === 'PREP') this.setDeadline(Math.max(PREP_MS / 1000, this.gd.prepTime(this.round) + 30), () => this.prepDeadline());
  }

  attackTargets() {
    const alive = this.alivePlayers().map(p => p.seat);
    const ids = this.order.map(() => null);
    if (!this.teamMode) {
      if (alive.length === 4) {
        const offset = 1 + (Math.max(1, this.round) - 1) % 3;
        for (const seat of alive) ids[seat] = seat ^ offset;
      } else if (alive.length > 1) {
        // A three-seat ring gives each survivor one attacker and one target.
        const offset = alive.length === 3 && this.round % 2 === 0 ? 2 : 1;
        alive.forEach((seat, i) => { ids[seat] = alive[(i + offset) % alive.length]; });
      }
      return ids;
    }
    for (const seat of alive) if (alive.includes(rivalOf(seat))) ids[seat] = rivalOf(seat);
    const spare = alive.filter(seat => ids[seat] === null);
    const a = spare.find(seat => teamOf(seat) === 0), b = spare.find(seat => teamOf(seat) === 1);
    if (a !== undefined && b !== undefined) { ids[a] = b; ids[b] = a; }
    return ids;
  }

  _startRoundAfterOffers(round) {
    this._duelWaves = null;
    this.battleTargets = null;
    super._startRoundAfterOffers(round);
    if (this.wave) this.wave = this.waveFrom(null);
  }

  waveFrom(attacker) {
    const incoming = attacker == null || attacker < 0 ? { spawns: [], routes: [] }
      : this.enemies.outgoing(attacker, this.gd, this.round);
    return { ...this.wave, ...incoming, sourceId: null, actions: [], invasionWave: true,
      timeLimit: Math.max(90, this.wave.timeLimit) };
  }

  nextEnemiesFor(p) {
    if (!this.enemies || !this.wave || this._duelWaves) return super.nextEnemiesFor(p);
    if (!p.alive) return [];
    const wave = this.waveFrom(this.attackTargets().indexOf(p.seat));
    return previewOf([...wave.spawns, ...bountySpawns(this.gd, this.round, wave, p.bounties, p.playerId)]);
  }

  _normalOpts(p, options) {
    if (!options?.preview) return super._normalOpts(p, options);
    const base = this.wave;
    // The native rehearsal reads the shared template. Give it this defender's matchup for the synchronous build.
    this.wave = this._duelWaves?.get(p.seat) ?? this.waveFrom(this.attackTargets().indexOf(p.seat));
    try { return super._normalOpts(p, options); }
    finally { this.wave = base; }
  }

  _pullOpsWaveNow() {
    this.battleTargets = this.attackTargets();
    this.wave = this.waveFrom(null);
    this._duelWaves = new Map();
    for (const attacker of this.alivePlayers()) {
      const defender = this.battleTargets[attacker.seat];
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
        if (p.connected) {
          if (field.cc) this._sendStart(p.playerId, field, { watch: !field.players.includes(p.playerId) });
          else this._sendField(p.playerId, field.fieldId);
        }
      }
    }
  }

  _uniteLeft(p) {
    if (this.phase !== 'UNITE') return null;
    const id = p?.playerId;
    const field = this.fields.find(f => f.leakerId === id);
    if (!field) return null;
    const extra = this.unitePlan.notReentered.get(id) || 0;
    const sent = this.unitePlan.leaked.filter(l => l.sourcePlayerId === id).length;
    if (field.cc) return extra + (field.done ? this.assistLeaks(field, field.result).length : sent);
    if (field.battle.finished) {
      const result = this.runner?.resultOf(field) ?? field.battle.result();
      if (result.synthetic) return this.lastResults.get(id).leaked.length;
      return extra + this.assistLeaks(field, result).length;
    }
    const standing = uniteLeft(field.battle)?.[id] ?? (field.battle.started ? 0 : sent);
    return extra + Math.min(standing, sent);
  }

  assistLeaks(field, result) {
    const leaks = result.perPlayer[field.players[0]]?.leaked || [];
    return leaks.filter(leak => leak.sourcePlayerId === field.leakerId && reachedGate(leak));
  }

  _afterCombat() {
    if (this.phase !== 'COMBAT') return;
    for (const result of this.lastResults.values()) result.leaked = result.leaked.filter(reachedGate);
    if (!this.teamMode) { this.settle(null, null); return; }
    const lanes = [];
    for (const [id, result] of this.lastResults) {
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
    const fields = lanes.map(lane => {
      const helper = lane.helpers[0];
      const fieldId = 'u:' + helper.playerId;
      const opts = this._uniteOpts(lane, this.wave.timeLimit);
      opts.fieldId = fieldId;
      opts.flags.duelGateLeaks = true;
      const info = { fieldId, kind: 'unite', players: [helper.playerId] };
      return { ...(this.clientCombat ? this._ccField({ ...info, opts }) : { ...info, battle: this.newBattle(opts), live: true }),
        leakerId: lane.leakers[0].playerId };
    });
    if (this.clientCombat) this._launch(fields);
    else this.fields = fields;
    this.deadline = this.sched.now() + this.wave.timeLimit * 1000 / this.gameSpeed;
    this._defaultWatch();
    this.markPublic();
    if (this.clientCombat) return;
    this.runner = new FieldRunner(this, this.fields, { onTick: runner => {
      if (runner.ticks % 30 === 0) this.markPublic();
    }, onDone: runner => this._settleAssist(field => runner.resultOf(field)) });
    this.runner.start();
  }

  _finishUniteClient() { this._settleAssist(field => field.result); }

  _settleAssist(resultOf) {
    const plan = this.unitePlan;
    const perPlayer = {};
    for (const field of this.fields) {
      const result = resultOf(field);
      this._collectSimErrors(field, result);
      const id = field.players[0], pp = result.perPlayer[id];
      if (pp) perPlayer[id] = { ...pp, leaked: this.assistLeaks(field, result) };
      if (result.synthetic) plan.notReentered.set(field.leakerId, this.lastResults.get(field.leakerId).leaked.length);
      field.live = false;
    }
    this.settle(plan, { perPlayer, unspawned: [] });
  }

  _launch(fields) {
    this.fields = fields;
    for (const f of fields) this._assignDuoField(f);
  }

  _assignDuoField(f, exclude = null) {
    const online = this.order.filter(p => !p.isBot && !p.left && p.connected && p.playerId !== exclude);
    const load = p => this.fields.filter(q => !q.result && q !== f && q.authority === p.playerId).length;
    const owner = online.find(p => f.players.includes(p.playerId)) ?? online.sort((a, b) => load(a) - load(b))[0];
    if (!owner) return false;
    f.lease = (f.lease || 0) + 1;
    this._assignClient(f, owner.playerId);
    return true;
  }

  _armDeadline(f) {
    if (f.deadlineTimer) this.cancel(f.deadlineTimer);
    const wait = 20_000 + (f.spec.timeLimit || 90) * 1000 / this.gameSpeed;
    f.deadlineTimer = this.later(wait, () => {
      f.deadlineTimer = null;
      if (f.result || f.done) return;
      if (this._assignDuoField(f, f.authority)) this.markPublic();
      else if (!f.offscreen) this._runOnServer(f);
      else this._armDeadline(f);
    });
  }

  // Override the native takeover hook: a field can move to another browser or wait for reconnect.
  _runOnServer(f) {
    if (!f || f.done || f.result) return;
    const previous = f.authority;
    this._clearFieldTimers(f);
    f.authority = null;
    if (!this._assignDuoField(f, previous)) {
      f.offscreen = true;
      f.mode = 'waiting';
      f.waitTimer = this.later(5000, () => { f.waitTimer = null; if (!f.authority && this._assignDuoField(f)) this.markPublic(); });
    }
    this.markPublic();
  }

  _authorityLost(p) {
    for (const f of this.fields) if (f.cc && f.authority === p.playerId) this._runOnServer(f);
  }

  onReconnect(playerId) {
    super.onReconnect(playerId);
    this.guard(() => {
      for (const f of this.fields) {
        if (f.cc && !f.authority && !f.result && this._assignDuoField(f)) this.markPublic();
      }
    });
  }

  combatView(pid) {
    const visible = this.fields.find(f => f.cc && f.fieldId === this.watchers.get(pid));
    const assigned = f => !f.result && f.authority === pid;
    const battle = visible ? { ...this._startMsg(visible, pid, { watch: !visible.players.includes(pid) }),
      authoritative: assigned(visible) && !visible.offscreen, lease: visible.lease } : null;
    const jobs = this.fields.filter(f => f.cc && (f !== visible || f.offscreen) && assigned(f)).map(f => ({ spec: f.spec, lease: f.lease }));
    return { battle, jobs };
  }

  submitBattle(pid, round, { battleId, lease, result, cs }) {
    if (round !== this.round || !['COMBAT', 'UNITE'].includes(this.phase)) return true;
    const f = this.fields.find(field => field.cc && field.battleId === battleId);
    if (!f || f.result || f.authority !== pid || f.lease !== lease) return true;
    const checked = cs === (this.cs ?? undefined) ? validateDuoResult(f.spec, result, this.gd) : { reason: 'content version' };
    if (!checked.ok) {
      this.log.warn?.(`[duo] rejected ${battleId} from ${pid}: ${checked.reason}`);
      this.guard(() => this._runOnServer(f));
      return false;
    }
    this.guard(() => {
      f.result = checked.result;
      f.resultSource = 'client';
      f.endGt = f.result.time;
      const { killed, total, resolved, time, perPlayer } = f.result;
      const leaks = Object.values(perPlayer).flatMap(p => p.leaked).filter(reachedGate).length;
      f.progress = { ...f.progress, killed, total, resolved, gt: time, leaks };
      if (f.deadlineTimer) { this.cancel(f.deadlineTimer); f.deadlineTimer = null; }
      this.markPublic();
      this._armRelease(f);
    });
    return true;
  }

  enterSpDraft() {
    super.enterSpDraft();
    if (!this.teamMode) for (const card of this.sp?.cards ?? []) if (card.team) card.team = false;
  }

  scores() {
    if (!this.teamMode) return this.order.map(p => p.lp);
    const totals = [0, 0];
    for (const p of this.order) totals[teamOf(p.seat)] += p.lp;
    return totals;
  }

  finishOnLife(scores, completedRounds = Math.max(0, this.round - 1)) {
    const best = Math.max(...scores), lead = scores.indexOf(best);
    this.winner = best > 0 && scores.lastIndexOf(best) === lead ? lead : null;
    this.completedRounds = completedRounds;
    const victory = this.winner !== null;
    this.finish({ victory, reason: victory ? 'duel-finished' : 'duel-draw' });
  }

  releaseEliminatedMonsters() {
    for (const p of this.order) {
      const market = this.enemies.order[p.seat];
      if (!p.alive && market.alive) market.eliminate(this.round);
    }
  }

  eliminateBroken() {
    super.eliminateBroken();
    this.releaseEliminatedMonsters();
  }

  _quit(p) {
    super._quit(p);
    this.releaseEliminatedMonsters();
    if (!this.teamMode && !this.ended && this.alivePlayers().length === 1) this.finishOnLife(this.scores());
  }

  afterSettle() {
    const scores = this.scores();
    if (scores.filter(lp => lp > 0).length <= 1 || this.round >= this.gd.lastRound) this.finishOnLife(scores, this.round);
    else super.afterSettle();
  }
}
