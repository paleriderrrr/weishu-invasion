import { InPageSimHost } from '/duo/native/operator/public/js/battle/simHost.js';
import { contentFor } from '/duo/native/operator/public/js/content.js';
import { packDuoCombat } from './combatResult.js';

// Keep the original battle runner, camera, controls, effects and combat statistics.
const compactResult = InPageSimHost.prototype.compactResult;
InPageSimHost.prototype.compactResult = function (options = {}) {
  return this.spec?.flags?.duelGateLeaks
    ? packDuoCombat(this.sim.spec, this.battle.result(), options.battleId)
    : compactResult.call(this, options);
};

export function createLocalCombat(host, emit) {
  let worker, ready, active = new Map(), viewed = '', disposed = false;

  async function prepareWorker(cs) {
    if (ready) return ready;
    ready = (async () => {
      const content = await contentFor(cs);
      if (disposed) return;
      if (!content || content.cs !== cs) throw Error('Duo battle data unavailable');
      const instance = worker = new Worker('/duo/combatWorker.js', { type: 'module' });
      const reset = () => {
        instance.terminate();
        if (worker === instance) { worker = null; ready = null; }
      };
      instance.onmessage = ({ data }) => {
        if (data.error) {
          console.warn('[duo]', data.error);
          if (!data.battleId) reset();
          return;
        }
        const job = active.get(data.battleId);
        if (!job || job.lease !== data.lease) return;
        const { state, reportBattle } = host.duoSeat();
        void reportBattle(state.round, data).catch(err => console.warn('[duo] result delivery', err));
      };
      instance.onerror = err => { console.warn('[duo] battle worker', err.message); reset(); };
      instance.postMessage({ content: { data: content.data, cs: content.cs, bounds: content.bounds ?? null } });
    })().catch(err => { ready = null; throw err; });
    return ready;
  }

  return {
    sync({ battle, jobs = [] }) {
      const key = battle ? JSON.stringify([battle.battleId, battle.watch, battle.lease, battle.authoritative, battle.done]) : '';
      if (key !== viewed) {
        viewed = key;
        if (battle) emit(battle);
      }
      const next = new Map(jobs.map(job => [job.spec.battleId, job]));
      const changed = active.size !== next.size || [...next].some(([id, job]) => active.get(id)?.lease !== job.lease);
      if (!changed && (ready || !jobs.length)) return;
      active = next;
      if (!jobs.length) { worker?.postMessage({ jobs: [] }); return; }
      void prepareWorker(jobs[0].spec.cs).then(() => {
        if (active === next) worker?.postMessage({ jobs });
      }).catch(err => console.warn('[duo] battle data', err));
    },
    stop() { disposed = true; active.clear(); worker?.terminate(); },
  };
}
