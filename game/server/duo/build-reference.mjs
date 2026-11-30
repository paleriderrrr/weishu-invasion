// Run with Node from a checkout prepared by setup-duo.py.
import { writeFileSync } from 'node:fs';
import { getVersionData } from '../../../game_ops/server/data.js';
import { GameData } from '../../../game_ops/server/match/gamedata.js';
import { buildNormalWave, buildBossWave, setupMatchWaves } from '../../../game_ops/server/match/waves.js';
import { createRng } from '../sim/rng.js';
import { getVersionData as monsterData } from '../data.js';
import { LOBBY_DEFAULT_VERSION as version } from '../../shared/versions.js';
import { GameData as MonsterData } from '../match/gamedata.js';
import { enemyKeyOfChess } from '../match/monsterWave.js';

delete process.env.OPS_MODE;
const gd = new GameData(getVersionData(version), 'mode_multi_normal');
const inv = new MonsterData(monsterData(version), 'mode_multi_normal');
const tiers = new Map(inv.visibleChess.map(id => [enemyKeyOfChess(id, inv), inv.chess(id).tier]));
const counts = {}, tiersCounts = {}, rounds = [null];
const report = ['# 规程双人标准模式出怪样本', '', '使用 v1.2.0 发行包的干员侧波次生成器。下表固定种子 1，末轮各领袖分列。参考值取种子 1 至 8 的均值。', '',
  '| 回合 | 模板 | 总量 | 种类 × 数量 |', '|---:|---|---:|---|'];
for (let seed = 1; seed <= 8; seed++) {
  const rng = createRng(seed), setup = setupMatchWaves(gd, rng);
  for (let r = 1; r <= gd.lastRound; r++) {
    const cfg = gd.roundCfg(r);
    const waves = cfg.template ? [buildNormalWave(gd, rng, setup, r)] : Object.keys(cfg.bossTemplates)
      .map(bossId => buildBossWave(gd, createRng(seed), setup, r, { bossId, solo: true }));
    const ref = rounds[r] ??= { count: 0, budget: 0, window: 0 };
    for (const wave of waves) {
      const entries = wave.spawns.filter(s => s.count > 0);
      if (entries.length) {
        const first = Math.min(...entries.map(s => s.time));
        const last = Math.max(...entries.map(s => s.time + (s.count - 1) * s.interval));
        ref.window += (last - first) / (8 * waves.length);
      }
      const sample = new Map();
      for (const { enemyKey, count } of wave.spawns) {
        const e = gd.enemy(enemyKey);
        if (!e || !count) continue;
        const s = e.stats;
        const weight = count / (8 * waves.length);
        ref.count += weight;
        ref.budget += weight * (s.maxHp + 5 * s.atk + 3 * s.def + 3 * s.res) / (100 * (e.beFactor || 1));
        (counts[enemyKey] ??= []).push(count);
        if (tiers.has(enemyKey)) (tiersCounts[tiers.get(enemyKey)] ??= []).push(count);
        sample.set(e.name, (sample.get(e.name) || 0) + count);
      }
      if (seed === 1) report.push('| ' + [r, wave.templateId, [...sample.values()].reduce((a,b) => a+b, 0),
        [...sample].map(([name,n]) => name + ' × ' + n).join('、')].join(' | ') + ' |');
    }
  }
}
let budget = 0, capacity = 0;
for (const r of rounds.slice(1)) {
  r.window = Math.round(r.window * 10) / 10;
  r.count = Math.round(r.count);
  r.budget = budget = Math.max(budget, Math.floor(r.budget));
  r.capacity = capacity = Math.max(capacity, r.count);
}
const median = values => values.sort((a,b) => a-b)[Math.floor((values.length-1)/2)];
const byTier = Object.fromEntries(Object.entries(tiersCounts).map(([tier, ns]) => [tier, median(ns)]));
const groups = {};
for (const [id,tier] of tiers) {
  const cap = tier === 1 ? rounds[1].capacity : capacity;
  groups[id] = tier === 6 ? 1 : Math.max(1, Math.min(cap, counts[id] ? median(counts[id]) : byTier[tier] ?? 1));
}
writeFileSync(new URL('./reference.json', import.meta.url), JSON.stringify({version, rounds, groups, byTier}, null, 2) + '\n');
report.push('', '| 回合 | 平均只数 | 编队容量 | 原版参考战力 | 平均出怪跨度（模拟秒） |','|---:|---:|---:|---:|---:|',
  ...rounds.slice(1).map((r,i) => '| ' + [i+1, r.count,r.capacity,r.budget,r.window].join(' | ') + ' |'));
writeFileSync(new URL('../../docs/DUO-WAVES.md', import.meta.url), report.join('\n') + '\n');
