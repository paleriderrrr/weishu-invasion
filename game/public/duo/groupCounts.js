import { h } from '/vendor/preact.module.js';
import { useLayoutEffect, useRef } from '/vendor/hooks.module.js';
import { useStore } from '/duo/native/monster/public/js/store.js';

export function GroupCounts() {
  const player = useStore(s => s.match.private);
  const layer = useRef(null);
  const counts = new Map((player?.invasionWave ?? []).map(group => [group.uid, group.count]));
  const groups = player?.ready ? [] : (player?.board ?? []).filter(piece => counts.has(piece.uid));

  useLayoutEffect(() => {
    const labels = layer.current?.children;
    if (!labels?.length) return;
    let frame;
    function position() {
      const view = window.__SP_VIEW__;
      groups.forEach(({ row, col }, index) => {
        const label = labels[index];
        const corner = view?.tileScreen(row, col)?.poly?.[1];
        label.hidden = !corner;
        if (corner) {
          const offset = `translate(${Math.round(corner[0])}px, ${Math.round(corner[1])}px)`;
          if (label.style.transform !== offset) label.style.transform = offset;
        }
      });
      frame = requestAnimationFrame(position);
    }
    position();
    return () => cancelAnimationFrame(frame);
  }, [player]);

  return h('div', { class: 'duo-group-counts', ref: layer }, groups.map(piece =>
    h('span', { key: piece.uid, hidden: true }, '×' + counts.get(piece.uid))));
}
