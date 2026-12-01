// Preserve the gate marker that the stock compact format omits. A timeout can
// remove standing enemies without those enemies actually reaching a gate.
export function packDuoCombat(engine, raw, battleId) {
  const packed = engine.compactResult(raw);
  for (const [id, p] of Object.entries(packed.perPlayer)) {
    const original = raw.perPlayer[id].leaked.slice(0, 400)
      .filter(l => l && /^[A-Za-z0-9_.:-]{1,64}$/.test(l.enemyKey));
    for (const [index, l] of p.leaked.entries()) if (original[index].goalReached) l.goalReached = true;
  }
  return engine.fitResult(packed, { battleId });
}
