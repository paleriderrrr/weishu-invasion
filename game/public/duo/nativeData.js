import { duoGroupChess, duoTeamBonds } from '/duo/native/monster/shared/duoGroups.js';
import { penZones } from '/duo/native/monster/shared/penLayout.js';
import { GEO } from '/duo/native/monster/shared/constants.js';

function invasionStages(stages) {
  const ready = { ...stages };
  for (const [key, stage] of Object.entries(stages)) {
    if (!key.startsWith('arena_')) continue;
    const id = key.slice('arena_'.length);
    const { rect, upper, lower } = penZones(stage);
    const { HAND_ROW: row, HAND_C0: first, HAND_SIZE: size } = GEO;
    const rows = [...stage.rows];
    // Preserve the invasion client's reserve slots below the original enemy preview area.
    rows[row] = rows[row].slice(0, first) + stages[id].rows[row].slice(first, first + size) + rows[row].slice(first + size);
    const devices = stage.devices?.filter(({ pos }) => pos?.[0] !== row || pos[1] < first || pos[1] >= first + size);
    ready[id] = { ...stage, id, rows, devices, duoPen: { rect, gates: [upper.anchor, lower.anchor], benchRow: row },
      deployTiles: { ...stage.deployTiles, normal: { melee: [...upper.tiles, ...lower.tiles], rangedOnly: [] } } };
  }
  return ready;
}

export async function loadNativeData(root, versionDir, version, GAME_FILES, data, teamMonsterBalance) {
  const values = await Promise.all(GAME_FILES.map(async name => {
    const art = name === 'local' || name === 'assets';
    const file = art ? (name === 'local' ? 'local-assets' : 'assets') : versionDir + name;
    const res = await fetch(root + '/data/' + file + '.json');
    if (!res.ok) throw Error(res.status + ' ' + file);
    const value = art ? JSON.parse(await res.text(), (_,v) => typeof v === 'string' && v.startsWith('/assets/') ? root + '/public' + v : v) : await res.json();
    if (name === 'chess') return [name, duoGroupChess(value, teamMonsterBalance)];
    if (name === 'bonds' && teamMonsterBalance) return [name, duoTeamBonds(value)];
    if (name === 'stages') return [name, invasionStages(value)];
    return [name, value];
  }));
  data.setContent({ id: version, values: new Map(values) });
}
