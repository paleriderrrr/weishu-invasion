import { loadBrowserSim } from '/duo/native/operator/public/js/battle/simLoader.js';
import { packDuoCombat } from './combatResult.js';

const base = new URL('/duo/native/operator/server/sim/', self.location.href).href;
let sim, jobs = new Map(), running = false;
const finished = new Map();

async function run() {
  if (running || !sim) return;
  running = true;
  try {
    const { spec: engine, ds, cs } = await sim;
    for (;;) {
      const job = [...jobs.values()].find(({ spec, lease }) => finished.get(spec.battleId) !== lease);
      if (!job) break;
      const { spec, lease } = job, { battleId } = spec;
      try {
        const battle = engine.createBattleFromSpec(spec, ds, { recordEvents: false, quiet: true });
        const current = () => jobs.get(battleId)?.lease === lease;
        while (!battle.finished && current()) {
          for (let i = 0; i < 120 && !battle.finished; i++) battle.step();
          await new Promise(resolve => setTimeout(resolve, 0));
        }
        if (!current()) continue;
        finished.set(battleId, lease);
        self.postMessage({ battleId, lease, cs, result: packDuoCombat(engine, battle.result(), battleId) });
      } catch (error) {
        finished.set(battleId, lease);
        self.postMessage({ battleId, lease, error: String(error.message || error) });
      }
    }
  } catch (error) {
    self.postMessage({ error: String(error.message || error) });
  } finally {
    running = false;
  }
}

self.onmessage = ({ data }) => {
  if (data.content) sim = loadBrowserSim({ ...data.content, base });
  else {
    jobs = new Map(data.jobs.map(job => [job.spec.battleId, job]));
    for (const id of finished.keys()) if (!jobs.has(id)) finished.delete(id);
  }
  void run();
};
