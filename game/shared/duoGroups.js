// [ASSUMED] Each entry replaces its native single-card offering in the 2v2 monster shop.
// 1v1 and free-for-all multiply the base group after reserving its bond bonuses.
export const packedSpecies = Object.freeze({
  enemy_1000_gopro_2: { tier: 3, multiplier: 2 },
  enemy_1009_lurker: { tier: 4, multiplier: 2 },
  enemy_1165_duhond: { tier: 4, multiplier: 2 },
  enemy_1148_dssbr: { tier: 4, multiplier: 2 },
  enemy_1251_lysyta: { tier: 4, multiplier: 2 },
  enemy_1169_duphlx: { tier: 5, multiplier: 5 },
  enemy_1191_krgrg: { tier: 5, multiplier: 4 },
  enemy_1422_lrsldr: { tier: 5, multiplier: 5 },
  enemy_1010_demon: { tier: 5, multiplier: 3 },
  enemy_1292_duskld: { tier: 6, multiplier: 4 },
  enemy_1376_ltndru_2: { tier: 6, multiplier: 2 },
  enemy_9008_acbunn: { tier: 6, multiplier: 2 },
});

export function duoGroupChess(chess, team = false) {
  const cards = { ...chess };
  for (const [species, pack] of Object.entries(packedSpecies)) {
    const id = 'chess_mon_' + species;
    const base = chess[id];
    if (!base) continue;
    cards[id] = { ...base, tier: pack.tier };
    if (chess[base.goldenId]) cards[base.goldenId] = { ...chess[base.goldenId], tier: pack.tier };
  }
  if (team) {
    for (const [id, card] of Object.entries(cards)) {
      if (!id.startsWith('chess_mon_')) continue;
      const bonds = card.bonds?.filter(teamBond) ?? [];
      const substitute = teamBondSubstitutes[card.baseId ?? id];
      cards[id] = { ...card, bonds: bonds.length || !substitute ? bonds : [substitute] };
    }
  }
  return cards;
}

// [ASSUMED] Preserve faction identities and the native combat hooks for the retained traits.
export const teamBondEffects = Object.freeze({
  mon_main_yan: { damagePct1: 22, damagePct2: 36 },
  mon_main_seaborn: { neuralPct: 15, burstPct1: 30, burstPct2: 65 },
  mon_main_slug: { extraPerUnit1: 5, extraPerUnit2: 9 },
  mon_main_court: { markSeconds: 6, damagePct1: 18, damagePct2: 32 },
  mon_main_decay: { decayPct1: 18, decayPct2: 32 },
  mon_main_reunion: { radius: 2.5, reductionPct1: 17, reductionPct2: 27, attackPct1: 18, attackPct2: 30 },
  mon_main_drone: { shieldPct1: 30, shieldPct2: 50, shieldSeconds: 8 },
  mon_main_witchking: { firstDelay: 3, variationSeconds1: 6, variationSeconds2: 9 },
  mon_main_phantasm: { damagePct1: 36, damagePct2: 60, cooldown: 5 },
  mon_main_infection: { duration: 5, damagePct1: 16, damagePct2: 28 },
  mon_main_abyss: { radius: 1.5, defensePct1: 18, defensePct2: 28 },
  mon_minor_special: { statMultiplier1: 1.50, statMultiplier2: 1.85 },
  mon_minor_theater: { duration1: 6, duration2: 10, neuralPct1: 22, neuralPct2: 38 },
  mon_minor_water: { erosionPct1: 12, erosionPct2: 22, movePct: 28 },
  mon_sub_special: { reductionPct1: 35, reductionPct2: 55 },
  mon_sub_fly: { movePct1: 20, movePct2: 35 },
  mon_sub_element: { elementPct1: 22, elementPct2: 36 },
  mon_sub_invisible: { damagePct1: 120, damagePct2: 175 },
  mon_sub_critic: { damagePct1: 22, damagePct2: 35 },
  mon_sub_reborn: { healPct1: 6, healPct2: 10 },
});

const teamBond = id => Object.hasOwn(teamBondEffects, id);
const teamBondSubstitutes = Object.freeze({
  chess_mon_enemy_10087_hlchgr: 'mon_sub_critic',
  chess_mon_enemy_10122_uacann_2: 'mon_sub_critic',
  chess_mon_enemy_1172_dugago: 'mon_sub_special',
});

export function duoTeamBonds(bonds) {
  return Object.fromEntries(Object.entries(bonds).filter(([id]) => !id.startsWith('mon_') || teamBond(id)));
}
