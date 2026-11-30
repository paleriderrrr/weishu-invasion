import { useEffect, useRef, useState } from '../vendor/hooks.module.js';
import { html } from '../js/ui/components.js';
import { settingsStore } from '../js/ui/settings.js';

const clients = new Map();
async function readJSON(url, assetBase) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(response.status + ' ' + url);
  if (!assetBase) return response.json();
  return JSON.parse(await response.text(), (_, v) =>
    typeof v === 'string' && v.startsWith('/assets/') ? assetBase + v : v);
}
export function fieldClient(side, versionDir) {
  const root = '/duo/native/' + side;
  const key = root + versionDir;
  if (!clients.has(key)) {
    const load = async () => {
      const [renderer, art, manifest, ...tables] = await Promise.all([
        import(root + '/public/js/render/app.js'), import(root + '/public/js/assets.js'),
        readJSON(root + '/data/assets.json', root + '/public'),
        ...['chess', 'stages', 'enemies', 'tokens', 'items', 'bonds'].map(async name =>
          [name, await readJSON(root + '/data/' + versionDir + name + '.json')]),
      ]);
      const assets = art.createAssets({ manifest, localUrl: root + '/data/local-assets.json',
        fetch: async (url) => ({ ok: true, json: () => readJSON(url, root + '/public') }) });
      return { renderer, data: Object.fromEntries(tables), assets };
    };
    clients.set(key, load().catch(error => { clients.delete(key); throw error; }));
  }
  return clients.get(key);
}

export function NativeField(props) {
  const host = useRef(null), latest = useRef(props), sync = useRef(null);
  const [error, setError] = useState('');
  latest.current = props;
  useEffect(() => {
    const abort = new AbortController();
    let view, resize, fieldId, lastFrame, lastPrep;
    setError('');
    async function mount() {
      const { side, catalog } = latest.current;
      const { data, assets, renderer } = await fieldClient(side, catalog.versionDir);
      abort.signal.throwIfAborted();
      view = await renderer.createFieldView(host.current, { data, assets, settings: settingsStore.get(), signal: abort.signal });
      if (abort.signal.aborted) { view.destroy(); return; }
      view.setStage(data.stages[catalog.stages[side]]);
      const update = () => {
        const p = latest.current;
        const { state } = p;
        if (p.side !== side) return;
        if (state.phase === 'prep') {
          const board = state.units.map(u => ({ ...u, id: u.chessId }));
          const locked = state.ready[state.seat];
          const signature = JSON.stringify([state.round, locked, board]);
          if (signature === lastPrep) return;
          if (!lastPrep) view.setCamera('prep', { instant: true, shop: false });
          lastPrep = signature;
          fieldId = null;
          const legal = catalog.tiles.map(t => [t.row, t.col]);
          view.setPrep({ board }, { editable: !locked,
            canPlace: (_, target) => target?.area === 'board' && legal.some(([r,c]) => r === target.row && c === target.col) });
          view.highlightTiles(legal, { group: 'deploy', color: 0x6bcec1, fill: 0.09, line: 0.38 });
          return;
        }
        const battle = state.battle;
        if (!battle) return;
        lastPrep = null;
        if (fieldId !== battle.meta.fieldId) {
          view.enterBattle(battle.meta);
          view.setCamera(battle.meta.kind, { rect: battle.meta.rect, instant: true });
          fieldId = battle.meta.fieldId;
          lastFrame = -1;
        }
        for (const frame of battle.events) if (frame.gt > lastFrame) {
          view.pushEvents(frame);
          lastFrame = frame.gt;
        }
        view.pushSnapshot(battle.snapshot);
      };
      sync.current = update;
      view.on('tileClick', tile => latest.current.onTile(tile));
      view.on('pieceClick', ({ piece }) => { if (piece) latest.current.onPiece(piece); });
      view.on('pieceDrop', ({ piece, target }) => {
        if (target?.area === 'board') latest.current.onDrop(piece, target);
      });
      resize = new ResizeObserver(() => view.resize());
      resize.observe(host.current);
      update();
    }
    mount().catch(e => { if (!abort.signal.aborted) setError(e.message); });
    return () => { sync.current = null; abort.abort(); resize?.disconnect(); view?.destroy(); };
  }, [props.side, props.catalog]);
  useEffect(() => { sync.current?.(); });
  return html`<div class="duo-arena"><div ref=${host} class="duo-field" data-side=${props.side}></div>
    ${error && html`<output class="field-note">${error}</output>`}</div>`;
}
