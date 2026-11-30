// [ASSUMED] First playable format. Seats 0/1 and 2/3 form teams.
export const PREP_MS = 150_000;
export const MAX_ENEMY_TYPES = 8;
export const teamOf = (seat) => Math.floor(seat / 2);
export const partnerOf = (seat) => seat ^ 1;
export const rivalOf = (seat) => seat ^ 2;

// Cost and capacity after taking out an entire occupied slot and deploying one new group.
export function fitsGroup(formation, limits, group, removed, count = 0) {
  const copies = removed ? count / removed.size : 0;
  return formation.used + group.cost - copies * (removed?.cost || 0) <= limits.budget &&
    formation.space + group.original - copies * (removed?.original || 0) <= limits.capacity;
}
