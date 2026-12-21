// The fabric map's behaviour, without Vue and without a DOM: `FabricMapController` turns pointer
// and key input into view changes and selection changes. The component feeds it events and draws
// what it holds; tests feed it the same calls.

import type { FabricIndex } from "@/lib/fabricIndex";
import {
  NODE_SIZE,
  hitTest,
  lodAt,
  queryBox,
  type FabricLayout,
  type Lod,
} from "@/lib/fabricLayout";
import type { KeyInput, MapListener, PointerInput, SelectionChange } from "@/lib/fabricMapInput";
import { hitCoreLink } from "@/lib/fabricCoreWiring";
import { NodeSelection } from "@/lib/selection";
import {
  anchoredView,
  fitMargin,
  MAX_SCALE,
  NODE_PX_CAP,
  TOOLS_INSET,
  easeInOut,
  fitRect,
  fitView,
  lerpView,
  toWorld,
  type View,
  type ZoomLimits,
  zoomAt,
  zoomLimits,
} from "@/lib/fabricMapView";
import {
  CABLE_SLOP_PX,
  applyNodes,
  applyRanges,
  hitCable,
  modeOf,
  rangesOfHit,
  sameTarget,
  type HoverTarget,
} from "@/lib/fabricMapHit";

const FIT_MAX_SCALE = NODE_PX_CAP / NODE_SIZE;

const ANIMATION_MS = 200;
const ZOOM_STEP = 1.5;
const PAN_STEP = 60;
const CLICK_SLOP = 4;
/** Zooming in on a node past this scale (pixels per world unit: a node about 100 px wide) opens its interior. */
export const NODE_ENTER_K = 100;

export type { KeyInput, MapListener, PointerInput, SelectionChange } from "@/lib/fabricMapInput";

interface Drag {
  sx: number;
  sy: number;
  view: View;
  box: boolean;
  moved: boolean;
}

interface Animation {
  from: View;
  to: View;
  start: number;
  /** Milliseconds the move takes. */
  ms: number;
  /** The world point a camera flight aims at; the move is a plain blend of the views without it. */
  anchor: { x: number; y: number } | null;
}

export class FabricMapController {
  view: View = { x: 0, y: 0, k: 1 };
  hover: HoverTarget | null = null;
  /** The drag box in pixels while shift-dragging, else null. */
  box: { x0: number; y0: number; x1: number; y1: number } | null = null;
  width = 0;
  height = 0;
  private limits: ZoomLimits = { min: 0.01, max: MAX_SCALE };
  private fitted = true;
  private drag: Drag | null = null;
  private pinch: { distance: number } | null = null;
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private animation: Animation | null = null;
  private last: { x: number; y: number } | null = null;

  constructor(
    public layout: FabricLayout,
    public index: FabricIndex,
    public selection: NodeSelection | null,
    private readonly listener: MapListener,
    private readonly reducedMotion: () => boolean,
  ) {}

  get lod(): Lod {
    return lodAt(this.layout, this.view.k);
  }

  setSize(width: number, height: number): void {
    if (width <= 0 || height <= 0) return;
    const first = this.width === 0;
    const dx = (width - this.width) / 2;
    const dy = (height - this.height) / 2;
    this.width = width;
    this.height = height;
    this.limits = zoomLimits(this.layout, width, height);
    if (first || this.fitted) {
      this.view = this.fitTarget();
      this.fitted = true;
    } else {
      this.view = { ...this.view, x: this.view.x + dx, y: this.view.y + dy };
    }
    this.listener.invalidate();
  }

  // Moving the view

  private goTo(target: View, animate: boolean): void {
    this.fitted = false;
    if (!animate || this.reducedMotion()) {
      this.animation = null;
      this.view = target;
      this.refreshHover();
      this.listener.invalidate();
      return;
    }
    this.animation = {
      from: { ...this.view },
      to: target,
      start: -1,
      ms: ANIMATION_MS,
      anchor: null,
    };
    this.listener.invalidate();
  }

  /**
   * The camera's flight: the view goes to `target` in `ms`, aimed at a world point (the node the
   * map is zooming into), which stays on screen all the way. A reduced-motion setting cuts to the
   * target. A pointer that grabs the map, or the wheel, ends the flight where it is.
   */
  flyTo(target: View, ms: number, anchor: { x: number; y: number }): void {
    this.fitted = false;
    if (this.reducedMotion() || ms <= 0) {
      this.animation = null;
      this.view = target;
      this.refreshHover();
      this.listener.invalidate();
      return;
    }
    this.animation = { from: { ...this.view }, to: target, start: -1, ms, anchor };
    this.listener.invalidate();
  }

  /** Advance the zoom animation; true while another frame is needed. */
  step(now: number): boolean {
    const a = this.animation;
    if (a === null) return false;
    if (a.start < 0) a.start = now;
    const t = (now - a.start) / a.ms;
    if (t >= 1) {
      this.view = a.to;
      this.animation = null;
      this.refreshHover();
      return false;
    }
    const eased = easeInOut(Math.max(0, t));
    this.view =
      a.anchor !== null
        ? anchoredView(a.from, a.to, eased, a.anchor)
        : lerpView(a.from, a.to, eased, this.width, this.height);
    return true;
  }

  /** The whole map in view; a tiny fabric is not blown up past `FIT_MAX_SCALE`. */
  private fitTarget(): View {
    const margin = fitMargin(this.layout);
    return fitView(
      this.layout.world,
      this.width,
      this.height,
      margin,
      FIT_MAX_SCALE,
      Math.max(TOOLS_INSET, margin),
    );
  }

  fit(animate = true): void {
    this.goTo(this.fitTarget(), animate);
    this.fitted = true;
  }

  zoomBy(factor: number, px = this.width / 2, py = this.height / 2, animate = true): void {
    const base = this.animation ? this.animation.to : this.view;
    this.goTo(zoomAt(base, px, py, factor, this.limits), animate);
  }

  zoomToGroup(group: number, animate = true): void {
    const g = this.layout.groups[group];
    if (!g || !g.placed) return;
    // A zoomed group shows its nodes at most `NODE_PX_CAP` wide; the wheel can still go further in.
    const max = Math.min(this.limits.max, NODE_PX_CAP / NODE_SIZE);
    this.goTo(fitRect(g, this.width, this.height, 40, max), animate);
  }

  // Looking

  private pick(px: number, py: number): HoverTarget | null {
    const w = toWorld(this.view, px, py);
    const lod = this.lod;
    const hit = hitTest(this.layout, w.x, w.y, lod);
    if (hit) return hit;
    const cable = hitCable(
      this.layout,
      this.index,
      w.x,
      w.y,
      CABLE_SLOP_PX / this.view.k,
      lod,
      this.view.k,
    );
    if (cable >= 0) return { kind: "cable", cable };
    const link = hitCoreLink(this.layout, this.index, w.x, w.y, CABLE_SLOP_PX / this.view.k);
    return link >= 0 ? { kind: "bundle", link } : null;
  }

  private setHover(target: HoverTarget | null): void {
    if (sameTarget(this.hover, target)) return;
    this.hover = target;
    this.listener.hover(target);
    this.listener.invalidate();
  }

  private refreshHover(): void {
    if (this.last && !this.drag) this.setHover(this.pick(this.last.x, this.last.y));
  }

  // Pointer input

  pointerDown(p: PointerInput): void {
    if (p.button !== 0) return;
    this.pointers.set(p.id, { x: p.x, y: p.y });
    this.animation = null;
    if (this.pointers.size === 2) {
      this.drag = null;
      this.box = null;
      this.pinch = { distance: this.pinchDistance() };
      return;
    }
    this.drag = { sx: p.x, sy: p.y, view: { ...this.view }, box: p.shift, moved: false };
  }

  private pinchDistance(): number {
    const [a, b] = [...this.pointers.values()];
    return Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
  }

  pointerMove(p: PointerInput): void {
    this.last = { x: p.x, y: p.y };
    if (this.pointers.has(p.id)) this.pointers.set(p.id, { x: p.x, y: p.y });
    if (this.pinch && this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      const distance = this.pinchDistance();
      this.view = zoomAt(
        this.view,
        (a.x + b.x) / 2,
        (a.y + b.y) / 2,
        distance / this.pinch.distance,
        this.limits,
      );
      this.pinch.distance = distance;
      this.fitted = false;
      this.listener.invalidate();
      return;
    }
    const drag = this.drag;
    if (drag === null) {
      this.setHover(this.pick(p.x, p.y));
      return;
    }
    if (!drag.moved && Math.hypot(p.x - drag.sx, p.y - drag.sy) < CLICK_SLOP) return;
    drag.moved = true;
    if (drag.box) {
      this.box = { x0: drag.sx, y0: drag.sy, x1: p.x, y1: p.y };
    } else {
      this.fitted = false;
      this.view = { ...drag.view, x: drag.view.x + p.x - drag.sx, y: drag.view.y + p.y - drag.sy };
    }
    this.listener.invalidate();
  }

  pointerUp(p: PointerInput): void {
    this.pointers.delete(p.id);
    if (this.pinch) {
      if (this.pointers.size < 2) this.pinch = null;
      this.drag = null;
      return;
    }
    const drag = this.drag;
    this.drag = null;
    if (drag === null) return;
    if (!drag.moved) {
      this.click(p);
    } else if (drag.box && this.box) {
      this.boxSelect(this.box, p);
    }
    this.box = null;
    this.listener.invalidate();
  }

  pointerCancel(p: PointerInput): void {
    this.pointers.delete(p.id);
    this.pinch = null;
    this.drag = null;
    this.box = null;
    this.listener.invalidate();
  }

  pointerLeave(): void {
    this.last = null;
    this.setHover(null);
  }

  wheel(p: PointerInput, deltaY: number, deltaMode: number): void {
    const pixels = deltaMode === 1 ? deltaY * 16 : deltaY;
    this.animation = null;
    this.view = zoomAt(this.view, p.x, p.y, Math.exp(-pixels * 0.0016), this.limits);
    this.fitted = false;
    this.last = { x: p.x, y: p.y };
    this.refreshHover();
    this.listener.invalidate();
    // Keep zooming in on a node and the map goes one level deeper: into the node.
    if (deltaY < 0 && this.view.k >= NODE_ENTER_K && this.hover?.kind === "node") {
      this.listener.openNode(this.hover.node);
    }
  }

  doubleClick(p: PointerInput): void {
    const target = this.pick(p.x, p.y);
    if (target === null || target.kind === "cable" || target.kind === "bundle") return;
    if (target.kind === "node") this.listener.openNode(target.node);
    else this.zoomToGroup(target.group);
  }

  // Selecting

  private emit(action: SelectionChange["action"], label: string): void {
    if (this.selection === null) return;
    this.listener.select({ action, selected: this.selection.count(), label });
    this.listener.invalidate();
  }

  /** Esc: take every node out of the selection (one undo step), which also puts the links out. */
  private clearSelection(): void {
    const selection = this.selection;
    if (selection === null || selection.count() === 0) return;
    const before = selection.version;
    applyRanges(selection, [], "replace", "clear");
    if (selection.version !== before) this.emit("replace", "clear");
  }

  private click(p: PointerInput): void {
    const selection = this.selection;
    if (selection === null) return;
    const target = this.pick(p.x, p.y);
    if (target !== null && (target.kind === "cable" || target.kind === "bundle")) return;
    const mode = modeOf(p.shift, p.alt);
    const before = selection.version;
    if (target === null) {
      if (mode !== "replace") return;
      applyRanges(selection, [], "replace", "clear");
      if (selection.version !== before) this.emit("replace", "clear");
      return;
    }
    const label =
      target.kind === "node" ? this.index.hosts[target.node] : this.index.groups[target.group].id;
    applyRanges(selection, rangesOfHit(this.index, target), mode, label);
    if (selection.version !== before) this.emit(mode, label);
  }

  private boxSelect(
    box: { x0: number; y0: number; x1: number; y1: number },
    p: PointerInput,
  ): void {
    const selection = this.selection;
    if (selection === null) return;
    const a = toWorld(this.view, box.x0, box.y0);
    const b = toWorld(this.view, box.x1, box.y1);
    const nodes = queryBox(this.layout, a.x, a.y, b.x, b.y);
    const mode = p.alt ? "subtract" : "add";
    const before = selection.version;
    applyNodes(selection, nodes, mode, "box");
    if (selection.version !== before) this.emit(mode, "box");
  }

  /** The group list's Space: select the group, or take it out if it is all selected already. */
  toggleGroup(group: number): void {
    const selection = this.selection;
    if (selection === null) return;
    const g = this.index.groups[group];
    const mode = selection.groupState(g.ranges) === "all" ? "subtract" : "add";
    const before = selection.version;
    applyRanges(selection, g.ranges, mode, g.id);
    if (selection.version !== before) this.emit(mode, g.id);
  }

  // Keys. True when the key was used, so the caller stops the browser's own handling.

  key(k: KeyInput): boolean {
    const lower = k.key.toLowerCase();
    if (k.ctrl && (lower === "z" || lower === "y")) {
      const redo = lower === "y" || k.shift;
      const selection = this.selection;
      if (selection === null) return true;
      const label = (redo ? selection.redoLabel() : selection.undoLabel()) ?? "";
      if (redo ? selection.redo() : selection.undo()) this.emit(redo ? "redo" : "undo", label);
      return true;
    }
    if (k.ctrl || k.alt) return false;
    switch (k.key) {
      case "+":
      case "=":
        this.zoomBy(ZOOM_STEP);
        return true;
      case "-":
      case "_":
        this.zoomBy(1 / ZOOM_STEP);
        return true;
      case "0":
        this.fit();
        return true;
      case "Escape":
        this.drag = null;
        this.box = null;
        this.setHover(null);
        this.clearSelection();
        this.listener.invalidate();
        return true;
      case "Enter":
        return this.openFocused();
      case "ArrowLeft":
        return this.panBy(PAN_STEP, 0);
      case "ArrowRight":
        return this.panBy(-PAN_STEP, 0);
      case "ArrowUp":
        return this.panBy(0, PAN_STEP);
      case "ArrowDown":
        return this.panBy(0, -PAN_STEP);
      default:
        return false;
    }
  }

  private panBy(dx: number, dy: number): boolean {
    this.animation = null;
    this.view = { ...this.view, x: this.view.x + dx, y: this.view.y + dy };
    this.fitted = false;
    this.refreshHover();
    this.listener.invalidate();
    return true;
  }

  /** Enter: open the hovered node, else the one selected node. */
  private openFocused(): boolean {
    const hovered = this.hover;
    if (hovered !== null && hovered.kind === "node") {
      this.listener.openNode(hovered.node);
      return true;
    }
    if (this.selection !== null && this.selection.count() === 1) {
      this.listener.openNode(this.selection.indices()[0]);
      return true;
    }
    return false;
  }
}
