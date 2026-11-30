// [ASSUMED] Each entry replaces its native single-card offering in the 2v2 monster shop.
// The multiplier applies after reserving the species' bond bonuses in its base group.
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

export function duoGroupChess(chess) {
  const cards = { ...chess };
  for (const [species, pack] of Object.entries(packedSpecies)) {
    const id = 'chess_mon_' + species;
    const base = chess[id];
    if (!base) continue;
    cards[id] = { ...base, tier: pack.tier };
    if (chess[base.goldenId]) cards[base.goldenId] = { ...chess[base.goldenId], tier: pack.tier };
  }
  return cards;
}
