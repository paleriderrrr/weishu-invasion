import { h } from '/vendor/preact.module.js';
import { useLayoutEffect, useRef } from '/vendor/hooks.module.js';
import { data } from '/duo/native/monster/public/js/data.js';
import { useStore } from '/duo/native/monster/public/js/store.js';
import { chessAvatarUrl, chessPortraitUrl, enemyIconUrl } from '/duo/native/monster/public/js/ui/assetUrls.js';

// Fit the pictures inside the projected tile, including at the edges of the perspective view.
function portraitBox(poly) {
  if (!poly) return null;
  const [tl, tr, br, bl] = poly;
  const left = Math.ceil(Math.max(tl[0], bl[0]));
  const right = Math.floor(Math.min(tr[0], br[0]));
  const top = Math.ceil(Math.max(tl[1], tr[1]));
  const bottom = Math.floor(Math.min(bl[1], br[1]));
  return right > left && bottom > top ? { left, top, width: right - left, height: bottom - top } : null;
}

export function GroupPortraits() {
  const player = useStore(s => s.match.private);
  const layer = useRef(null);
  const waves = new Map((player?.invasionWave ?? []).map(group => [group.uid, group]));
  const assets = data.get('assets');
  const cards = data.get('chess');
  const groups = (player?.ready ? [] : player?.board ?? []).flatMap(piece => {
    const wave = waves.get(piece.uid);
    if (!wave) return [];
    const chess = cards?.[piece.id];
    const icon = chessAvatarUrl(assets, chess) ?? enemyIconUrl(assets, wave.enemyKey);
    const portrait = chessPortraitUrl(assets, chess) ?? icon;
    return portrait ? [{ ...piece, count: wave.count, portrait, icon }] : [];
  });

  useLayoutEffect(() => {
    const displays = Array.from(layer.current?.children ?? []);
    if (!displays.length) return;
    let frame;
    let lastView;
    const restore = view => {
      for (const { uid } of groups) view?.hidePrepModelForPortrait?.(uid, null);
    };
    function position() {
      const view = window.__SP_VIEW__;
      if (view !== lastView) { restore(lastView); lastView = view; }
      groups.forEach((group, index) => {
        const display = displays[index];
        const box = portraitBox(view?.tileScreen(group.row, group.col)?.poly);
        const loaded = box && Array.from(display.children).every(img => img.complete && img.naturalWidth > 0);
        const show = view?.hidePrepModelForPortrait?.(group.uid, loaded ? group : null);
        display.hidden = !show;
        if (!show || !box) return;
        const position = `translate(${box.left}px, ${box.top}px)`;
        if (display.style.transform !== position) display.style.transform = position;
        display.style.width = box.width + 'px';
        display.style.height = box.height + 'px';
      });
      frame = requestAnimationFrame(position);
    }
    position();
    return () => { cancelAnimationFrame(frame); restore(lastView); };
  }, [player]);

  return h('div', { class: 'duo-group-portraits', ref: layer, 'aria-hidden': 'true' }, groups.map(group => {
    const columns = group.count <= 3 ? group.count : Math.ceil(Math.sqrt(group.count));
    const rows = Math.ceil(group.count / columns);
    return h('div', { key: group.uid, 'data-uid': group.uid, hidden: true, style: {
      gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
      gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`,
    } }, Array.from({ length: group.count }, (_, index) => h('img', {
      key: index, src: group.portrait, alt: '', draggable: false,
      onError: e => {
        if (group.icon && e.currentTarget.getAttribute('src') !== group.icon) e.currentTarget.src = group.icon;
      },
    })));
  }));
}
