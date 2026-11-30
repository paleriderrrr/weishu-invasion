import { UNIT } from '../style.js';

// A deployed group still has a single interactive UnitView. Share its on-board Spine pose
// among the little figures so a group does not each load and animate its own skeleton.
export class GroupFigures {
  constructor(P, renderer, layer) {
    this.P = P;
    this.renderer = renderer;
    this.layer = layer;
    this.groups = new Map();
  }

  hide(unit) {
    const group = this.groups.get(unit);
    if (!group) return;
    group.container.visible = false;
    unit.body.renderable = unit.hud.renderable = true;
  }

  remove(unit) {
    const group = this.groups.get(unit);
    if (!group) return;
    this.hide(unit);
    this.groups.delete(unit);
    group.container.destroy({ children: true });
    group.texture.destroy(true);
  }

  capture(unit, flip) {
    const spine = unit.actor.spine;
    const bounds = spine.getLocalBounds();
    if (!(bounds.width > 0 && bounds.height > 0)) return null;
    const scaleY = unit.modelKY || 1;
    const k = 128 / Math.max(bounds.width, bounds.height * scaleY);
    const width = Math.ceil(bounds.width * k);
    const height = Math.ceil(bounds.height * k * scaleY);
    const texture = this.P.RenderTexture.create({ width: width + 2, height: height + 2 });
    const originX = flip === -1 ? bounds.x + bounds.width : bounds.x;
    const matrix = new this.P.Matrix(k * flip, 0, 0, k * scaleY, 1 - k * flip * originX, 1 - k * scaleY * bounds.y);
    const { x, y, visible } = spine;
    const { x: sx, y: sy } = spine.scale;
    spine.position.set(0, 0);
    spine.scale.set(1);
    spine.visible = true;
    try {
      this.renderer.render(spine, { renderTexture: texture, clear: true, transform: matrix });
    } catch {
      texture.destroy(true);
      return null;
    } finally {
      spine.position.set(x, y);
      spine.scale.set(sx, sy);
      spine.visible = visible;
    }
    return { texture, pixelsPerUnit: k, feetX: matrix.tx / texture.width, feetY: matrix.ty / texture.height };
  }

  update(unit, count) {
    if (!unit.spineReady || !unit.actor?.spine || unit.swapT < 1 || !unit.root.visible) {
      this.hide(unit);
      return;
    }

    const flip = unit.modelFlip();
    let group = this.groups.get(unit);
    if (!group || group.count !== count || group.actor !== unit.actor || group.flip !== flip) {
      this.remove(unit);
      const snapshot = this.capture(unit, flip);
      if (!snapshot) return;
      const container = new this.P.Container();
      for (let i = 0; i < count; i++) {
        const figure = new this.P.Sprite(snapshot.texture);
        figure.anchor.set(snapshot.feetX, snapshot.feetY);
        container.addChild(figure);
      }
      this.layer.addChild(container);
      group = { count, actor: unit.actor, flip, container, ...snapshot };
      this.groups.set(unit, group);
    }

    const s = unit.screen.s;
    const scale = s * UNIT.modelScale * unit.modelK / group.pixelsPerUnit;
    group.container.position.copyFrom(unit.root.position);
    // Relative positions only change when the model or camera scale changes.
    if (group.screenScale !== s || group.scale !== scale) {
      const gap = Math.max(2, s * 0.04);
      const width = group.texture.width * scale + gap;
      const height = group.texture.height * scale + gap;
      const columns = Math.min(count, 3);
      const rows = Math.ceil(count / columns);
      group.container.children.forEach((figure, index) => {
        const row = Math.floor(index / columns);
        const members = Math.min(columns, count - row * columns);
        figure.position.set((index % columns - (members - 1) / 2) * width, (row - (rows - 1) / 2) * height);
        figure.scale.set(scale);
      });
      group.screenScale = s;
      group.scale = scale;
    }
    group.container.alpha = unit.root.alpha;
    group.container.zIndex = unit.root.zIndex;
    group.container.visible = true;
    unit.body.renderable = unit.hud.renderable = false;
  }
}
