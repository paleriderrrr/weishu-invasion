// [ASSUMED] First playable format. Seats 0/1 and 2/3 form teams.
export const PREP_MS = 150_000;
export const DUO_COMBAT_PROTOCOL = 2;
export const DUO_LAUNCH_PORT = 31753;
export const MAX_ENEMY_GROUPS = 10;
export const DEFAULT_FORMAT = '2v2';
export const MATCH_SEATS = Object.freeze({ '1v1': 2, '2v2': 4, ffa: 4 });
export const teamOf = (seat) => Math.floor(seat / 2);
export const partnerOf = (seat) => seat ^ 1;
export const rivalOf = (seat) => seat ^ 2;
export const seatLabel = (format, seat) => format === '2v2'
  ? (teamOf(seat) === 0 ? 'A' : 'B') + (seat % 2 + 1)
  : 'P' + (seat + 1);
