import { UnitView } from '../units.js';
import { Rng } from '../vfx/rng.js';

/** Stable random foot positions inside a tile. Prefer room between bodies without spacing by model width. */
export function groupOffsets(uid, count) {
  const random = new Rng(uid);
  const offsets = [];
  for (let i = 0; i < count; i++) {
    let best, bestDistance = -1;
    for (let sample = 0; sample < (i ? 6 : 1); sample++) {
      const x = random.range(-0.36, 0.36);
      const y = random.range(-0.34, 0.34);
      const distance = offsets.reduce((closest, p) =>
        Math.min(closest, (x - p.x) ** 2 + 0.5 * (y - p.y) ** 2), Infinity);
      if (distance > bestDistance) {
        bestDistance = distance;
        best = { x, y };
      }
    }
    offsets.push(best);
  }
  return offsets;
}

// The card's UnitView still owns interaction. The displayed members use the native
// animated model and camera at their own positions inside that card's tile.
export class GroupFigures {
  constructor(ctx) {
    this.ctx = ctx;
    this.groups = new Map();
  }

  *members() {
    for (const group of this.groups.values()) {
      for (const member of group.members) yield member.view;
    }
  }

  hide(unit) {
    const group = this.groups.get(unit);
    if (!group?.visible) return;
    group.visible = false;
    for (const { view } of group.members) view.root.renderable = view.shadow.renderable = false;
    unit.body.renderable = unit.shadow.renderable = unit.hud.renderable = true;
  }

  remove(unit) {
    const group = this.groups.get(unit);
    if (!group) return;
    this.hide(unit);
    this.groups.delete(unit);
    for (const { view } of group.members) view.destroy();
  }

  update(unit, count, dt, camera, clock) {
    if (!unit.root.visible) {
      this.hide(unit);
      return;
    }
    let group = this.groups.get(unit);
    if (!group || group.members.length !== count) {
      this.remove(unit);
      const phases = new Rng(unit.uid ^ 0x9e3779b9);
      const members = groupOffsets(unit.uid, count).map(({ x, y }, i) => {
        const info = { ...unit.info, id: `${unit.id}:member:${i}`, uid: null };
        const view = new UnitView(this.ctx, info, { prep: true, lod: 'idle' });
        view.hud.renderable = false;
        view._showFacing = false;
        if (view.aura) view.aura.renderable = false;
        return { view, x, y, phase: phases.next(), actor: null };
      });
      group = { members, visible: false };
      this.groups.set(unit, group);
    }

    group.visible = true;
    unit.body.renderable = unit.shadow.renderable = unit.hud.renderable = false;
    for (const member of group.members) {
      const { view, x, y, phase } = member;
      view.root.renderable = view.shadow.renderable = true;
      view.setWorld(unit.x + x, unit.y + y, unit.z);
      view.setDir(unit.dir);
      view.lift = unit.lift;
      view.dimmed = unit.dimmed;
      if (view.actor && view.actor !== member.actor) {
        const track = view.actor.spine.state.getCurrent(0);
        if (track?.loop && Number.isFinite(track.animation?.duration)) {
          track.trackTime = phase * track.animation.duration;
        }
        member.actor = view.actor;
      }
      view.update(dt, camera, clock);
    }
  }
}
