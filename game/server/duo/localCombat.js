import { specBounds, validateClientResult } from '../../../game_ops/server/match/fields.js';
import { requiresTraitLayerAuthority } from '../../../game_ops/server/match/operatorTraits.js';
import { layerGainRoom } from '../../../game_ops/shared/constants.js';
import { isBattleResult } from '../../../game_ops/shared/protocol.js';

// The room checks the locked schedule and per-seat budgets. It never reruns the submitted battle.
export function validateDuoResult(spec, raw, gd) {
  if (!isBattleResult(raw) || raw.reason === 'forced') return { ok: false, reason: 'shape' };
  const traitLayers = requiresTraitLayerAuthority(spec, gd);
  const input = traitLayers ? { ...raw, perPlayer: Object.fromEntries(
    Object.entries(raw.perPlayer).map(([id, p]) => [id, { ...p, layerGains: {}, tempLayerGains: {} }]),
  ) } : raw;
  const boundsSpec = traitLayers ? { ...spec, flags: { ...spec.flags, layerGainsEnabled: false } } : spec;
  const checked = validateClientResult(boundsSpec, input, { gd });
  if (!checked.ok) return checked;
  const bounds = traitLayers ? specBounds(spec, gd) : null;
  for (const [id, p] of Object.entries(checked.result.perPlayer)) {
    const original = raw.perPlayer[id];
    for (const [i, leak] of p.leaked.entries()) {
      if (original.leaked[i].goalReached === true) leak.goalReached = true;
    }
    if (!bounds) continue;
    const own = bounds.players.get(id);
    for (const [bond, n] of Object.entries(original.layerGains)) {
      const cap = Math.min(bounds.layerCap + (own.layerAllow.get(bond) || 0), layerGainRoom(own.startLayers.get(bond) || 0, Infinity));
      if (!gd.bond(bond) || (n > 0 && own.bonds && !own.bonds.has(bond)) || n > cap) return { ok: false, reason: 'trait layers' };
    }
    for (const [bond, n] of Object.entries(original.tempLayerGains || {})) {
      if (!gd.bond(bond) || !Number.isInteger(n)) return { ok: false, reason: 'temporary layers' };
    }
    p.layerGains = original.layerGains;
    p.tempLayerGains = original.tempLayerGains || {};
  }
  return checked;
}
