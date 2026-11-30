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
    unit.body.renderable = unit.shadow.renderable = unit.hud.renderable = true;
  }

  remove(unit) {
    const group = this.groups.get(unit);
    if (!group) return;
    this.hide(unit);
    this.groups.delete(unit);
    group.container.destroy({ children: true });
    group.texture.destroy(true);
  }

  capture(unit) {
    const spine = unit.actor.spine;
    const bounds = spine.getLocalBounds();
    if (!(bounds.width > 0 && bounds.height > 0)) return null;
    const scaleY = unit.modelKY || 1;
    const k = 128 / Math.max(bounds.width, bounds.height * scaleY);
    const width = Math.ceil(bounds.width * k);
    const height = Math.ceil(bounds.height * k * scaleY);
    const texture = this.P.RenderTexture.create({ width: width + 2, height: height + 2 });
    const flip = unit.visFacing < 0 ? -1 : 1;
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
    return texture;
  }

  update(unit, count, camera) {
    if (!unit.spineReady || !unit.actor?.spine || unit.swapT < 1 || !unit.root.visible) {
      this.hide(unit);
      return;
    }

    let group = this.groups.get(unit);
    if (!group || group.count !== count || group.actor !== unit.actor || group.facing !== unit.visFacing) {
      this.remove(unit);
      const texture = this.capture(unit);
      if (!texture) return;
      const container = new this.P.Container();
      for (let i = 0; i < count; i++) {
        const figure = new this.P.Sprite(texture);
        figure.anchor.set(0.5);
        container.addChild(figure);
      }
      this.layer.addChild(container);
      group = { count, actor: unit.actor, facing: unit.visFacing, texture, container };
      this.groups.set(unit, group);
    }

    const { x, y, z } = unit;
    const tl = camera.project(x - 0.46, y + 0.46, z);
    const tr = camera.project(x + 0.46, y + 0.46, z);
    const bl = camera.project(x - 0.46, y - 0.46, z);
    const br = camera.project(x + 0.46, y - 0.46, z);
    const left = Math.max(tl.x, bl.x), right = Math.min(tr.x, br.x);
    const top = Math.max(tl.y, tr.y), bottom = Math.min(bl.y, br.y);
    const columns = count <= 3 ? count : Math.ceil(Math.sqrt(count));
    const rows = Math.ceil(count / columns);
    const width = (right - left) / columns, height = (bottom - top) / rows;
    if (!(width > 0 && height > 0)) { this.hide(unit); return; }
    const scale = Math.min(width / group.texture.width, height / group.texture.height) * 0.90;
    group.container.children.forEach((figure, index) => {
      const row = Math.floor(index / columns);
      const members = Math.min(columns, count - row * columns);
      const x0 = (left + right - members * width) / 2;
      figure.position.set(x0 + (index % columns + 0.5) * width, top + (row + 0.5) * height);
      figure.scale.set(scale);
    });
    group.container.zIndex = unit.root.zIndex;
    group.container.visible = true;
    unit.body.renderable = unit.shadow.renderable = unit.hud.renderable = false;
  }
}
