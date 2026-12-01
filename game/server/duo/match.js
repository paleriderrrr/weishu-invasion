import { randomBytes } from 'node:crypto';
import { getVersionData as invasionData } from '../data.js';
import { getVersionData } from '../../../game_ops/server/data.js';
import { VirtualScheduler } from '../../../game_ops/server/match/scheduler.js';
import { KITTED_CHARS } from '../../../game_ops/server/sim/content/kits/index.js';
import { LOBBY_DEFAULT_VERSION as version, versionById } from '../../shared/versions.js';
import { DEFAULT_FORMAT, MATCH_SEATS, MAX_ENEMY_GROUPS, seatLabel, teamOf } from '../../shared/duo.js';
import { EnemyMarket } from './enemies.js';
import { operatorRoom } from './operatorRoom.js';
import { OperatorMatch } from './operators.js';

export class DuelError extends Error {}
const check = (okay, message) => { if (!okay) throw new DuelError(message); };
const idOf = seat => 'duo-' + seat;
const phaseName = p => ({ PREP: 'prep', COMBAT: 'duel', UNITE: 'assist', RESULT: 'over' })[p] || 'operator';

export class DuoMatch {
  constructor(raw = getVersionData(version), seed = randomBytes(4).readUInt32LE(), format = DEFAULT_FORMAT, { cs, clientCombat = true } = {}) {
    check(Object.hasOwn(MATCH_SEATS, format), 'ACTION');
    this.raw = raw;
    this.seed = seed;
    this.format = format;
    this.cs = cs;
    this.clientCombat = clientCombat;
    this.seatCount = MATCH_SEATS[format];
    this.players = [];
    this.profiles = new WeakMap();
    this.frames = [];
  }

  get phase() { return this.ops ? phaseName(this.ops.phase) : 'waiting'; }

  join(now, bot = false, profile) {
    check(!this.ops && this.players.length < this.seatCount, 'FULL');
    const seat = this.players.length;
    this.players.push({ seat, playerId: idOf(seat), name: seatLabel(this.format, seat),
      isBot: bot, connected: true });
    if (profile && !bot) this.profiles.set(this.players[seat], profile);
    if (this.players.length === this.seatCount) this.start(now);
    return seat;
  }

  fillBots(seat, now) {
    check(seat === 0 && !this.ops, 'PHASE');
    while (this.players.length < this.seatCount) this.join(now, true);
  }

  leaveWaiting(seat) {
    check(!this.ops, 'PHASE');
    this.players.splice(seat, 1);
    this.players.forEach((p, i) => Object.assign(p, { seat: i, playerId: idOf(i), name: seatLabel(this.format, i) }));
  }

  leaveMatch(seat, now) {
    this.tick(now);
    this.ops.onLeave(idOf(seat));
  }

  setConnected(seat, connected) {
    const player = this.players[seat];
    if (!player || player.connected === connected) return;
    player.connected = connected;
    if (connected) this.ops?.onReconnect(player.playerId);
    else this.ops?.onDisconnect(player.playerId);
  }

  start(now) {
    this.sched = new VirtualScheduler({ start: now, instantCombat: false });
    this.frames = this.players.map(() => ({ seq: 0, recent: [], field: null, snap: null, revision: 0 }));
    const options = { mode: 'coop', modeId: 'mode_multi_normal', difficulty: 'NORMAL', seed: this.seed, version,
      scheduler: this.sched, seats: this.players, clientCombat: false, botRehearsal: 0, onEnd() {}, broadcast() {}, send() { return true; } };
    const enemySeats = this.players.map(seat => ({ ...seat }));
    const operatorLobby = operatorRoom(this.raw, version, this.players, this.profiles);
    this.ops = new OperatorMatch({ ...options, data: this.raw, format: this.format, cs: this.cs, clientCombat: this.clientCombat,
      send: (id, msg) => this.capture(this.players.findIndex(p => p.playerId === id), msg),
      broadcast: msg => { for (const p of this.players) if (!p.isBot) this.capture(p.seat, msg); } });
    this.enemy = new EnemyMarket({ ...options, format: this.format, seats: enemySeats, fixedDeployCap: MAX_ENEMY_GROUPS,
      data: invasionData(version) }, this.ops);
    this.ops.enemies = this.enemy;
    operatorLobby.room.match = this.ops;
    this.operatorIntent = operatorLobby.handle;
    // The upstream operator service normally polls the separate 4v4 process for its preview.
    this.ops._previewPollAt = Infinity;
    this.ops.start();
  }

  capture(seat, msg) {
    const f = this.frames[seat];
    if (!f) return false;
    this.onUpdate?.();
    if (msg.t === 'b.start') { f.field = null; f.snap = null; return true; }
    if (msg.t === 'm.field') { f.field = msg; f.snap = null; }
    if (msg.t === 'b.snap') f.snap = msg;
    if (msg.t === 'm.public' || msg.t === 'm.private' || msg.t === 'm.result') return true;
    f.recent.push({ seq: ++f.seq, msg });
    if (f.recent.length > 80) f.recent.shift();
    return true;
  }

  tick(now) { if (this.ops && this.phase !== 'over') this.sched.advance(Math.max(0, now - this.sched.now())); }

  report(seat, a, now) {
    this.tick(now);
    check(!this.ops || this.ops.submitBattle(idOf(seat), a.round, a), 'BATTLE_RESULT');
  }

  edit(seat, a, now) {
    this.tick(now);
    check(this.ops && a.round === this.ops.round, 'PHASE');
    check(typeof a.intent === 'string', 'ACTION');
    const msg = { ...a.fields, t: a.intent };
    if (a.type === 'operator' || (a.type === 'monster' && (msg.t === 'g.ready' || msg.t === 'g.emote'))) {
      if (msg.t === 'g.ready' && msg.ready && this.phase === 'prep') check(this.enemy.order[seat].tempEmpty, 'TEMP_NOT_EMPTY');
      const result = this.operatorIntent(idOf(seat), msg);
      check(result?.ok, result?.error || 'ACTION');
      return;
    }
    check(a.type === 'monster' && this.phase === 'prep', 'PHASE');
    const p = this.enemy.order[seat], op = this.ops.order[seat], stream = this.frames[seat];
    check(op.alive && !op.ready, 'READY');
    const allowed = ['g.buy','g.sell','g.refresh','g.freeze','g.levelUp','g.move','g.reward','g.equip','g.destroy','g.unequip','g.art'];
    check(allowed.includes(msg.t), 'ACTION');
    if (msg.t === 'g.buy') {
      check(a.revision === stream.revision && p.shop.slots[msg.slot]?.id === a.id && !p.shop.slots[msg.slot]?.sold, 'SHOP_STALE');
    }
    const result = this.enemy.handle(idOf(seat), msg);
    check(result?.ok, result?.error || 'ACTION');
    stream.revision++;
  }

  catalog() {
    return { versionDir: versionById(version).dir, diyKitted: KITTED_CHARS,
      teamMonsterBalance: this.format === '2v2' };
  }

  view(seat, cursor) {
    const m = this.ops;
    const common = { seat, phase: this.phase, format: this.format, seatCount: this.seatCount,
      bots: this.players.map(p => p.isBot), ready: this.players.map(p => !!m?.order[p.seat]?.ready), history: [] };
    if (!m) return common;
    const op = m.order[seat], f = this.frames[seat];
    const hp = m.order.map(p => p.lp);
    const pub = m.publicView();
    const priv = op.privateView();
    const newFrames = f.recent.filter(e => e.seq > (Number.isInteger(cursor) ? cursor : f.seq)).map(e => e.msg);
    const teamHp = m.teamMode ? m.scores() : null;
    const won = playerSeat => m.winner === (m.teamMode ? teamOf(playerSeat) : playerSeat);
    const completedRounds = m.completedRounds ?? m.lastResultMsg?.roundsPassed;
    const result = m.lastResultMsg && {
      ...m.lastResultMsg, playerId: op.playerId, victory: won(seat),
      roundsPassed: completedRounds,
      players: m.lastResultMsg.players.map(p => ({
        ...p, victory: p.alive && !p.left && won(p.seat),
        roundsPassed: p.alive ? completedRounds : p.roundsPassed,
      })),
    };
    const operator = { pub, priv, result: result || null, cursor: f.seq, events: newFrames, ...m.combatView(op.playerId),
      field: m.phase === 'PREP' && !f.field?.prep ? null : f.field, snap: f.snap };
    let monster = null;
    if (m.phase === 'PREP') {
      const p = this.enemy.order[seat], view = p.privateView();
      view.shop.slots = view.shop.slots.map(s => s?.sold ? null : s);
      monster = { ...view, revision: f.revision, ready: op.ready, alive: op.alive, lp: op.lp,
        canReady: priv.canReady && p.tempEmpty, invasionWave: this.enemy.preview(seat) };
    }
    const targets = m.battleTargets ?? m.attackTargets();
    const attacker = targets.indexOf(seat);
    return { ...common, round: m.round, maxRounds: m.gd.lastRound, hp, teamHp, winner: m.winner,
      opponentSeat: targets[seat], attackerSeat: attacker < 0 ? null : attacker,
      deadline: m.deadline, operator, monster, monsterStage: this.enemy.stageId, monsterBonds: this.enemy.gd.invasionBondView, monsterDisabled: [...this.enemy.disabledBonds] };
  }

  dispose() { this.ops?.dispose(); this.enemy?.dispose(); this.sched?.dispose(); }
}
