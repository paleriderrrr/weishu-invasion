import { getVersionData as invasionData } from '../data.js';
import { GameData as InvasionData } from '../match/gamedata.js';
import { randomBytes } from 'node:crypto';
import { GEO } from '../../shared/constants.js';
import { prepareBot } from './bot.js';
import { prepareInvasion, formationCost, formationStats, invasionSpawns } from './invasion.js';
import { createRng } from '../sim/rng.js';
import { getVersionData } from '../../../game_ops/server/data.js';
import { LOBBY_DEFAULT_VERSION } from '../../shared/versions.js';
import { GameData } from '../../../game_ops/server/match/gamedata.js';
import { buildUniteWave } from '../../../game_ops/server/match/waves.js';
import { buildConsoleScenario } from '../../../game_ops/server/studio/console.js';
import { createBattleFromSpec } from '../../../game_ops/server/sim/spec.js';
import { DataSource } from '../../../game_ops/server/sim/simdata.js';
import { newScenario } from '../../shared/studio/scenario.js';
import { PREP_MS, MAX_ENEMY_TYPES, fitsGroup, partnerOf, rivalOf } from '../../shared/duo.js';

export class DuelError extends Error {}
const requireRule = (valid, reason) => {
  if (!valid) throw new DuelError(reason);
};
export class DuoMatch {
  constructor(raw = getVersionData(LOBBY_DEFAULT_VERSION), seed = randomBytes(4).readUInt32LE()) {
    this.raw = raw;
    this.ds = new DataSource(raw);
    this.gd = new GameData(raw, 'mode_multi_normal');
    this.scenario = { ...newScenario(), stageId: this.gd.mode.stages[0], modeId: this.gd.mode.modeId };
    this.base = buildConsoleScenario(this.scenario, raw);
    this.inv = new InvasionData(invasionData(LOBBY_DEFAULT_VERSION), 'mode_multi_normal');
    this.plan = prepareInvasion(this.inv, createRng(seed), this.gd);
    this.shopSeeds = createRng(seed);
    this.tiers = Object.fromEntries(Object.entries(this.plan.cards).map(([id, card]) => [id, card.tier]));
    this.ops = Object.values(raw.chess)
      .filter((e) => e.visible && !e.isGolden && !e.isDiy)
      .map((e) => e.chessId);
    this.phase = 'waiting';
    this.players = [];
    this.round = 1;
    this.hp = Array(4).fill(0);
    this.bands = this.gd.bandIds();
    this.deadline = 0;
    this.history = [];
    this.fields = [];
  }

  join(now, bot = false) {
    requireRule(this.players.length < 4, 'FULL');
    const seat = this.players.length;
    this.players.push({
      bot,
      ready: false,
      bandId: null,
      units: [],
      bench: Array(GEO.HAND_SIZE).fill(null),
      monsterDirs: {},
      nextBenchUid: 10000,
      packs: this.plan.starter ? { [this.plan.starter]: this.plan.groups[this.plan.starter].size } : {},
      slots: Array.from({ length: this.plan.pen.tiles.length }, (_, i) => i === 0 ? this.plan.starter ?? null : null),
      enemyShop: { level: 1, funds: 0, offers: [], revision: 0 },
      operatorShop: { level: 1, funds: 0 },
      shopRng: createRng(this.shopSeeds.int(0x100000000)),
    });
    if (seat === 3) this.prepare(now);
    return seat;
  }

  fillBots(seat, now) {
    requireRule(seat === 0 && this.phase === 'waiting', 'PHASE');
    while (this.players.length < 4) this.join(now, true);
  }

  openingBands() {
    const picks = this.players.map((p) => p.bandId);
    const timeout = this.gd.bandDraft.timeoutBandId;
    for (let i = 0; i < picks.length; i++) {
      if (!picks[i]) {
        const taken = picks[partnerOf(i)];
        picks[i] =
          this.gd.bandAllowed(timeout) && timeout !== taken ? timeout : this.bands.find((id) => id !== taken);
      }
    }
    return picks;
  }

  prepare(now) {
    if (this.phase === 'waiting') this.hp = this.openingBands().map((id) => this.gd.startLp(id));
    // Preserve the two original pairs. A surviving opponent in the other lane takes the vacant duel.
    this.rivals = this.players.map((_, seat) => (this.hp[seat] && this.hp[rivalOf(seat)] ? rivalOf(seat) : null));
    const free = [0, 1].map((team) =>
      [2 * team, 2 * team + 1].filter((s) => this.hp[s] && this.rivals[s] === null),
    );
    if (free[0].length && free[1].length) {
      const [a, b] = free.map((seats) => seats[0]);
      this.rivals[a] = b;
      this.rivals[b] = a;
    }
    this.phase = 'prep';
    this.deadline = now + Math.max(PREP_MS, (this.gd.roundCfg(this.round).prepTime + 30) * 1000);
    for (const [seat, p] of this.players.entries()) {
      p.ready = false;
      if (!this.hp[seat]) continue;
      p.enemyShop.funds += this.inv.income(this.round);
      p.operatorShop.funds += this.gd.income(this.round);
      if (!p.enemyShop.frozen) this.rollEnemies(p);
      p.enemyShop.frozen = false;
    }
    this.fields = [];
    for (const [seat, p] of this.players.entries()) {
      if (p.bot && this.hp[seat]) prepareBot(this, seat, now);
    }
  }

  // Retain a current-tier offer and, when possible, one playable new species.
  rollEnemies(p) {
    const shop = p.enemyShop;
    const pool = Object.keys(this.tiers).filter((id) => this.tiers[id] <= shop.level);
    const newest = pool.filter((id) => this.tiers[id] === shop.level);
    const occupied = Object.entries(p.packs);
    const limits = this.plan.rounds[this.round];
    const groups = this.plan.groups;
    const formation = formationCost(p.packs, groups);
    const playable = pool.filter(id => !p.packs[id] && (
      (occupied.length < MAX_ENEMY_TYPES && fitsGroup(formation, limits, groups[id])) ||
      occupied.some(([out, count]) => fitsGroup(formation, limits, groups[id], groups[out], count))
    ));
    const newestPlayable = playable.filter(id => this.tiers[id] === shop.level);
    const head = p.shopRng.pick(newestPlayable.length ? newestPlayable : newest);
    const offers = head ? [head] : [];
    if (!playable.includes(head) && playable.length) offers.push(p.shopRng.pick(playable));
    const shuffled = p.shopRng.shuffle(pool.filter(id => !offers.includes(id)));
    shop.offers = [...offers, ...shuffled].slice(0, this.inv.shopSlots(shop.level).chess);
    shop.revision++;
  }

  edit(seat, action, now) {
    requireRule(this.phase === 'prep' && now < this.deadline && action.round === this.round, 'PHASE');
    const p = this.players[seat];
    requireRule(this.hp[seat] > 0, 'PHASE');
    if (action.type === 'ready') {
      if (action.value === true && this.round === 1) p.bandId = this.openingBands()[seat];
      p.ready = action.value === true;
      if (this.players.every((player, i) => !this.hp[i] || player.ready)) this.startFirst();
      return;
    }
    requireRule(!p.ready, 'READY');
    if (action.type === 'monster') {
      this.monsterAction(p, action);
    } else if (action.type === 'upgrade') {
      requireRule(['enemy', 'operator'].includes(action.side), 'ACTION');
      const shop = action.side === 'enemy' ? p.enemyShop : p.operatorShop;
      const cost = (action.side === 'enemy' ? this.inv : this.gd).upgradeBase(shop.level);
      requireRule(action.level === shop.level && cost !== null, 'SHOP_LEVEL');
      requireRule(shop.funds >= cost, 'SHOP_FUNDS');
      shop.funds -= cost;
      shop.level++;
      if (action.side === 'enemy') this.rollEnemies(p);
    } else if (action.type === 'rerollEnemies') {
      requireRule(action.revision === p.enemyShop.revision, 'SHOP_STALE');
      requireRule(p.enemyShop.funds >= this.inv.refreshPrice, 'SHOP_FUNDS');
      p.enemyShop.funds -= this.inv.refreshPrice;
      this.rollEnemies(p);
    } else if (action.type === 'band') {
      requireRule(this.round === 1 && this.gd.bandAllowed(action.id), 'BAND');
      requireRule(this.players[partnerOf(seat)].bandId !== action.id, 'BAND');
      p.bandId = action.id;
      this.hp = this.openingBands().map((id) => this.gd.startLp(id));
    } else if (action.type === 'position') {
      const from = p.slots.indexOf(action.id);
      const to = this.plan.pen.tiles.findIndex(tile => tile.r === action.row && tile.c === action.col);
      requireRule(typeof action.id === 'string' && from >= 0 && to >= 0, 'PACK');
      [p.slots[from], p.slots[to]] = [p.slots[to], p.slots[from]];
    } else if (action.type === 'replace') {
      const { id, out, count } = action;
      requireRule(typeof out === 'string' && Object.hasOwn(p.packs, out) && p.packs[out] === count, 'SHOP_STALE');
      requireRule(!Object.hasOwn(p.packs, id) && p.enemyShop.offers.includes(id), 'SHOP_STALE');
      const incoming = this.plan.groups[id];
      const formation = formationCost(p.packs, this.plan.groups);
      requireRule(fitsGroup(formation, this.plan.rounds[this.round], incoming, this.plan.groups[out], count), 'BUDGET');
      p.slots[p.slots.indexOf(out)] = id;
      delete p.packs[out];
      p.packs[id] = incoming.size;
    } else if (action.type === 'pack') {
      const { id, count } = action;
      requireRule(
        typeof id === 'string' && Object.hasOwn(this.tiers, id) && Number.isSafeInteger(count) && count >= 0,
        'PACK',
      );
      if (count > 0) {
        requireRule(this.tiers[id] <= p.enemyShop.level, 'SHOP_LEVEL');
        requireRule(Object.hasOwn(p.packs, id) || p.enemyShop.offers.includes(id), 'SHOP_STALE');
      }
      const packs = { ...p.packs, [id]: count };
      if (!count) delete packs[id];
      requireRule(Object.keys(packs).length <= MAX_ENEMY_TYPES, 'PACK_LIMIT');
      const ref = this.plan.rounds[this.round];
      requireRule(count % this.plan.groups[id].size === 0, 'PACK');
      const formation = formationCost(packs, this.plan.groups);
      requireRule(formation.used <= ref.budget && formation.space <= ref.capacity, 'BUDGET');
      if (count && !p.packs[id]) {
        const slot = action.row === undefined && action.col === undefined
          ? p.slots.indexOf(null)
          : this.plan.pen.tiles.findIndex(t => t.r === action.row && t.c === action.col);
        requireRule(slot >= 0 && p.slots[slot] === null, 'TILE');
        p.slots[slot] = id;
      }
      if (!count && p.packs[id]) p.slots[p.slots.indexOf(id)] = null;
      p.packs = packs;
    } else if (action.type === 'moveOperator') {
      const from = p.units.find(u => u.chessId === action.id);
      const { row, col } = action;
      requireRule(from && this.base.maps[0].some(t => t.row === row && t.col === col), 'TILE');
      const units = p.units.map(u => {
        if (u === from) return { ...u, row, col, uid: row * 16 + col };
        if (u.row !== row || u.col !== col) return u;
        return { ...u, row: from.row, col: from.col, uid: from.uid };
      });
      const check = structuredClone(this.scenario);
      check.players[0].units = units;
      buildConsoleScenario(check, this.raw);
      p.units = units;
    } else if (action.type === 'tile') {
      const { id, row, col, dir } = action;
      requireRule(
        this.base.maps[0].some((tile) => tile.row === row && tile.col === col),
        'TILE',
      );
      const units = p.units.filter((u) => u.row !== row || u.col !== col);
      if (id !== null) {
        requireRule(this.ops.includes(id) && ['UP', 'DOWN', 'LEFT', 'RIGHT'].includes(dir), 'TILE');
        requireRule(this.gd.tierOf(id) <= p.operatorShop.level, 'SHOP_LEVEL');
        requireRule(units.length < this.gd.deployCap && !units.some((u) => u.chessId === id), 'LIMIT');
        units.push({ uid: row * 16 + col, kind: 'chess', chessId: id, row, col, dir, items: [] });
      }
      const check = structuredClone(this.scenario);
      check.players[0].units = units;
      buildConsoleScenario(check, this.raw);
      p.units = units;
    } else throw new DuelError('ACTION');
  }

  monsterAction(p, action) {
    const { intent, id, revision, to, uid, dir } = action;
    if (intent === 'g.freeze') {
      p.enemyShop.frozen = !p.enemyShop.frozen;
      return;
    }
    if (intent === 'g.buy') {
      requireRule(revision === p.enemyShop.revision && p.enemyShop.offers[action.slot] === id && this.plan.groups[id], 'SHOP_STALE');
      const idx = p.bench.indexOf(null);
      requireRule(idx >= 0, 'LIMIT');
      p.bench[idx] = { uid: p.nextBenchUid++, id, count: this.plan.groups[id].size };
      return;
    }
    const index = p.bench.findIndex(v => v && v.uid === uid && v.id === id);
    const slot = p.slots.indexOf(id);
    const onBoard = index < 0 && slot >= 0 && uid === Object.keys(this.tiers).indexOf(id) + 1;
    requireRule(typeof id === 'string' && (index >= 0 || onBoard), 'SHOP_STALE');
    const count = onBoard ? p.packs[id] : p.bench[index].count;
    const packs = { ...p.packs }, slots = [...p.slots], bench = [...p.bench];
    if (onBoard) { delete packs[id]; slots[slot] = null; } else bench[index] = null;
    if (intent === 'g.move' && to?.area === 'board') {
      const dest = this.plan.pen.tiles.findIndex(t => t.r === to.row && t.c === to.col);
      requireRule(dest >= 0, 'TILE');
      const other = slots[dest];
      if (other && other !== id) {
        if (onBoard) slots[slot] = other;
        else { bench[index] = { uid, id: other, count: packs[other] }; delete packs[other]; }
      }
      const existing = slots.indexOf(id);
      if (existing >= 0) slots[existing] = null;
      slots[dest] = id;
      packs[id] = (packs[id] || 0) + count;
    } else if (intent === 'g.move' && to?.area === 'hand') {
      requireRule(Number.isInteger(to.idx) && to.idx >= 0 && to.idx < bench.length, 'TILE');
      const other = bench[to.idx];
      if (other && onBoard) {
        const existing = slots.indexOf(other.id);
        if (existing >= 0) slots[existing] = null;
        slots[slot] = other.id;
        packs[other.id] = (packs[other.id] || 0) + other.count;
      } else if (other) bench[index] = other;
      bench[to.idx] = { uid: onBoard ? p.nextBenchUid : uid, id, count };
    } else requireRule(intent === 'g.sell', 'ACTION');
    const cost = formationCost(packs, this.plan.groups);
    const limits = this.plan.rounds[this.round];
    requireRule(Object.keys(packs).length <= MAX_ENEMY_TYPES, 'PACK_LIMIT');
    requireRule(cost.used <= limits.budget && cost.space <= limits.capacity, 'BUDGET');
    if (onBoard && to?.area === 'hand') p.nextBenchUid++;
    if (to?.area === 'board' && ['LEFT', 'RIGHT', 'UP', 'DOWN'].includes(dir)) p.monsterDirs[id] = dir;
    p.bench = bench;
    p.slots = slots;
    p.packs = packs;
  }

  makeField(seat, spawns, routes, assist = false) {
    const prior = assist ? this.first[seat]?.unitsEnd || [] : [];
    const units = this.players[seat].units.map((u) => {
      const end = prior.find((e) => e.uid === u.uid);
      return end ? { ...u, carryState: end.alive ? { hpPct: end.hpPct, sp: end.sp } : { down: true } } : u;
    });
    const spec = {
      ...this.base.spec,
      fieldId: [this.round, seat, assist ? 'assist' : 'duel'].join('-'),
      version: LOBBY_DEFAULT_VERSION,
      round: this.round,
      seed: this.round,
      timeLimit: Math.max(90, this.gd.combatTimeLimit(this.round)),
      kind: assist ? 'unite' : 'normal',
      spawns,
      routes,
      flags: {
        ...this.base.spec.flags,
        duelGateLeaks: true,
        ...(assist ? { invasionBondUses: this.first[partnerOf(seat)]?.invasionBondUses || {} } : {}),
      },
      players: [
        {
          ...this.base.spec.players[0],
          bandId: this.players[seat].bandId,
          units,
          contentInfo: {
            ...this.base.spec.players[0].contentInfo,
            round: this.round,
            kind: assist ? 'unite' : 'normal',
          },
        },
      ],
    };
    const battle = createBattleFromSpec(spec, this.ds, { quiet: true });

    battle.duoEvents = [];
    battle.start();
    return battle;
  }

  startFirst() {
    if (this.round === 1) {
      const picks = this.openingBands();
      this.players.forEach((p, i) => {
        p.bandId = picks[i];
      });
    }
    this.fields = this.players.map((_, seat) => {
      const attacker = this.rivals[seat];
      if (attacker === null) return null;
      const { packs, slots } = this.players[attacker];
      const { spawns, routes } = invasionSpawns(packs, slots, this.plan, this.inv, this.gd, attacker, this.round);
      return this.makeField(seat, spawns, routes);
    });
    this.phase = 'duel';
  }

  tick(now, steps = 3) {
    if (this.phase === 'prep' && now >= this.deadline) this.startFirst();
    if (this.phase !== 'duel' && this.phase !== 'assist') return;
    for (const b of this.fields) {
      if (!b || b.finished) continue;
      for (let i = 0; i < steps && !b.finished; i++) b.step();
      const ev = b.drainEvents();
      if (ev.length) b.duoEvents.push({ gt: b.time, ev });
      while (b.duoEvents.length && b.duoEvents[0].gt < b.time - 2) b.duoEvents.shift();
    }
    if (this.fields.some((b) => b && !b.finished)) return;
    if (this.phase === 'duel') {
      this.first = this.fields.map(b => {
        if (!b) return null;
        const result = b.result().perPlayer['console-1'];
        return { ...result, leaked: result.leaked.filter(l => l.counted !== false && l.goalReached === true) };
      });
      for (const [seat, result] of this.first.entries()) {
        this.players[seat].operatorShop.funds += result?.coins || 0;
      }
      this.fields = this.players.map((_, seat) => {
        if (!this.hp[seat] || !this.first[partnerOf(seat)]) return null;
        const leaks = this.first[partnerOf(seat)].leaked;
        if (!leaks.length) return null;
        const wave = buildUniteWave(this.gd, leaks, 1, this.gd.combatTimeLimit(this.round));
        return this.makeField(seat, wave.spawns, wave.routes, true);
      });
      this.phase = 'assist';
      if (this.fields.some(Boolean)) return;
    }
    const leaks = this.first.map((f) => f?.leaked.length || 0);
    const damage = leaks.map((n, seat) => (this.hp[partnerOf(seat)] ? 0 : n));
    for (const [seat, battle] of this.fields.entries()) {
      if (!battle) continue;
      const result = battle.result();
      this.players[seat].operatorShop.funds += result.perPlayer['console-1'].coins || 0;
      damage[partnerOf(seat)] =
        result.perPlayer['console-1'].leaked.filter(l => l.counted !== false && !l.uniteRuntime && l.goalReached === true).length;
    }
    for (let i = 0; i < damage.length; i++) damage[i] = Math.min(damage[i], this.gd.lpCapPerRound);
    this.history.push({
      round: this.round,
      leaks,
      damage,
    });
    this.hp = this.hp.map((hp, i) => Math.max(0, hp - damage[i]));
    if (this.teamLife().includes(0) || this.round >= this.gd.lastRound) {
      this.phase = 'over';
      this.fields = [];
    } else {
      this.round++;
      this.prepare(now);
    }
  }

  teamLife() {
    return [this.hp[0] + this.hp[1], this.hp[2] + this.hp[3]];
  }

  view(seat, fieldId, since) {
    const p = this.players[seat];
    const b = this.fields[seat];
    const ref = this.plan.rounds[this.round];
    const formation = formationStats(p.packs, this.plan, this.inv, seat);
    return {
      phase: this.phase,
      round: this.round,
      hp: this.hp,
      teamHp: this.teamLife(),
      rival: this.rivals?.[seat] ?? null,
      bandId: this.players[seat].bandId || (this.phase === 'prep' ? this.openingBands()[seat] : null),
      partnerBand: this.players[partnerOf(seat)]?.bandId || null,
      maxRounds: this.gd.lastRound,
      deployCap: this.gd.deployCap,
      deadline: this.deadline,
      bots: this.players.map(v => v.bot),
      ready: this.players.map((v) => v.ready),
      seat,
      units: p.units,
      bench: p.bench,
      monsterDirs: p.monsterDirs,
      packs: p.packs,
      slots: p.slots,
      enemyShop: {
        ...p.enemyShop,
        upgradeCost: this.inv.upgradeBase(p.enemyShop.level),
        refreshCost: this.inv.refreshPrice,
      },
      operatorShop: { ...p.operatorShop, upgradeCost: this.gd.upgradeBase(p.operatorShop.level) },
      history: this.history,
      budget: ref.budget,
      referenceCount: ref.count,
      formation,
      capacity: ref.capacity,
      battle: b ? {
        meta: b.fieldMeta(),
        snapshot: b.snapshot(),
        events: b.duoEvents.filter(f => fieldId !== b.fieldId || !Number.isFinite(since) || f.gt > since),
      } : null,
    };
  }
}
