// [ASSUMED] First playable format. Seats 0/1 and 2/3 form teams.
export const PREP_MS = 150_000;
export const MAX_ENEMY_GROUPS = 8;
export const teamOf = (seat) => Math.floor(seat / 2);
export const partnerOf = (seat) => seat ^ 1;
export const rivalOf = (seat) => seat ^ 2;
