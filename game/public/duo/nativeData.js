import { duoGroupChess } from '/duo/native/monster/shared/duoGroups.js';

export async function loadNativeData(root, versionDir, version, GAME_FILES, data) {
  const values = await Promise.all(GAME_FILES.map(async name => {
    const art = name === 'local' || name === 'assets';
    const file = art ? (name === 'local' ? 'local-assets' : 'assets') : versionDir + name;
    const res = await fetch(root + '/data/' + file + '.json');
    if (!res.ok) throw Error(res.status + ' ' + file);
    const value = art ? JSON.parse(await res.text(), (_,v) => typeof v === 'string' && v.startsWith('/assets/') ? root + '/public' + v : v) : await res.json();
    return [name, name === 'chess' ? duoGroupChess(value) : value];
  }));
  data.setContent({ id: version, values: new Map(values) });
}
