// Geometry of the enemy preview area in the original stage grid.
const isObj = (v) => !!v && typeof v === 'object';
const OFFICIAL_PEN_RECT = Object.freeze({ r0: 14, r1: 18, c0: 7, c1: 13 });

/** Parse a configBlackBoard rect "((r0,c0),(r1,c1))" → { r0, r1, c0, c1 } (null when malformed). */
export function parsePenRect(v) {
  if (typeof v !== 'string') return null;
  const n = v.replace(/[()\s]/g, '').split(',').map(Number);
  if (n.length !== 4 || !n.every(Number.isInteger)) return null;
  return { r0: Math.min(n[0], n[2]), r1: Math.max(n[0], n[2]), c0: Math.min(n[1], n[3]), c1: Math.max(n[1], n[3]) };
}

/**
 * The pen's two zones for a stage (defaults when the stage is missing or malformed): `{ rect, lower, upper }`, each
 * zone `{ anchor: [r, c], tiles: [[r, c]…] }` in row-major order (research 08 §4.2: low row first, then col).
 */
export function penZones(stage, fallbackRect = OFFICIAL_PEN_RECT) {
  const rect = parsePenRect(stage?.config?.enemy_place_rect) || { ...fallbackRect };
  const rows = Array.isArray(stage?.rows) ? stage.rows : null;
  const legend = isObj(stage?.tiles) ? stage.tiles : {};
  const glyph = (r, c) => (rows && typeof rows[r] === 'string' ? rows[r][c] : null);
  const anchors = [];
  const cand = [];
  for (let r = rect.r0; r <= rect.r1; r++) {
    for (let c = rect.c0; c <= rect.c1; c++) {
      const g = glyph(r, c);
      const def = g ? legend[g] : null;
      if (rows) {
        if (!def) continue;
        if (def.tileKey === 'tile_start') { anchors.push([r, c]); continue; }
        if (def.bb && def.bb.previewNotAlloed) continue;
        if (def.passable && def.passable !== 'ALL') continue;
        cand.push([r, c]);
      } else {
        // no stage: the official layout ((14,7),(18,13)), anchors (15,7) / (18,7), row 16 not allowed
        if (c === rect.c0 && (r === rect.r0 + 1 || r === rect.r1)) { anchors.push([r, c]); continue; }
        if (r === rect.r0 + 2) continue;
        cand.push([r, c]);
      }
    }
  }
  if (!anchors.length) anchors.push([rect.r0 + 1, rect.c0], [rect.r1, rect.c0]);
  anchors.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const zones = anchors.map((a) => ({ anchor: a, tiles: [] }));
  const dist = (a, t) => Math.abs(a[0] - t[0]) + Math.abs(a[1] - t[1]);
  for (const t of cand) {
    let best = zones[0], bd = Infinity;
    for (const z of zones) { const d = dist(z.anchor, t); if (d < bd) { bd = d; best = z; } }
    best.tiles.push(t);
  }
  // row-major, as the client lists them (the candidates are collected row by row; kept explicit for custom rects)
  for (const z of zones) z.tiles.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  return { rect, lower: zones[0], upper: zones[zones.length - 1], zones };
}
