// What the map does with a pointer, the wheel and the keys, without Vue and without a DOM. It owns the
// camera, what is under the pointer and what is pinned. Nothing on the pointer path waits on a timer:
// the pick is made in the event itself, and again on every frame the camera moves.
//
// A click goes one level in (the machine, an island or a core group, a leaf, a node, the node
// itself), Esc or a click on bare stage one level out. Shift and Alt select, as on the old maps.

import type { FabricIndex } from "@/lib/fabricIndex";
import { applyNodes, applyRanges, modeOf, rangesOfHit } from "@/lib/fabricMapHit";
import type { KeyInput, PointerInput, SelectionChange } from "@/lib/fabricMapInput";
import {
  DEFAULT_MARGIN,
  KEY_INSET,
  TOOLS_INSET,
  easeInOut,
  zoomAt,
  type View,
} from "@/lib/fabricMapView";
import { TIER_CORE, TIER_LEAF, type Scene } from "@/lib/fabricSceneModel";
import { groupLabel, nounHint } from "@/lib/fabricNames";
import type { ZoomCrumb } from "@/lib/fabricZoomPath";
import { clampCamera, CAMERA_MAX_K } from "@/lib/stage/camera";
import { flightMs, flightTarget, flightView } from "@/lib/stage/flight";
import {
  coastFrame,
  glideScale,
  releaseVelocity,
  type PointerSample,
  type Velocity,
} from "@/lib/stage/glide";
import { cellNodes, gridStep, rangesOfList, unitPlace } from "@/lib/stage/grid";
import { lookupOf } from "@/lib/stage/lookup";
import { pickStage, rectNodes, tierOf, worldRect, type StageTarget } from "@/lib/stage/pick";
import type { Rect, StageLayout, Tier } from "@/lib/stage/types";
import { NodeSelection, type IndexRange } from "@/lib/selection";

export type { StageTarget } from "@/lib/stage/pick";
export type { KeyInput, SelectionChange } from "@/lib/fabricMapInput";

/** A pointer event with the time it happened, so a double click needs no timer. */
export type Pointer = PointerInput & { t: number };

export interface Rig {
  scene: Scene;
  layout: StageLayout;
}

export interface Listener {
  /** The camera, the hover, the pin or the drag box changed: draw a frame. */
  redraw(): void;
  hover(target: StageTarget | null): void;
  select(change: SelectionChange): void;
  openNode(host: number): void;
}

export const ZOOM_STEP = 1.5;
/** A wheel notch of 100 px scales by about 1.22. */
const WHEEL = 0.002;
const CLICK_SLOP = 4;
/** A second press this soon at the same spot belongs to a double click, not to another step in. */
const DOUBLE_MS = 450;
/** A step in or out is a step only when it changes the scale by at least this. */
const STEP = 1.15;
/** The widest a fitted leaf or island may show a tile, css px. */
const TILE_MAX_PX = 420;
/** Zoom out stops this far below the fit. */
const BELOW_FIT = 0.7;

interface Flight {
  from: View;
  to: View;
  start: number;
  ms: number;
  /** A flight to an opened node: the camera counts as at it on arrival. */
  node: boolean;
}

interface Drag {
  sx: number;
  sy: number;
  view: View;
  box: boolean;
  moved: boolean;
}

export function sameTarget(a: StageTarget | null, b: StageTarget | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.kind !== b.kind) return false;
  if (a.kind === "node") return a.node === (b as typeof a).node;
  if (a.kind === "switch") return a.sw === (b as typeof a).sw;
  if (a.kind === "cores" || a.kind === "plane" || a.kind === "unit") {
    return a.of === (b as typeof a).of;
  }
  if (a.kind === "leaf" || a.kind === "group") return a.group === (b as typeof a).group;
  return false;
}

export class StageController {
  view: View = { x: 0, y: 0, k: 1 };
  width = 0;
  height = 0;
  tier: Tier = "machine";
  /** What is under the pointer, or where the arrow keys stand. */
  hover: StageTarget | null = null;
  /** A clicked switch: its cables stay lit. */
  pinned: StageTarget | null = null;
  /** The nodes a job was framed for (host indices): they and their paths stay lit. */
  framed: ArrayLike<number> | null = null;
  /** The drag box in css px of the stage. */
  marquee: Rect | null = null;
  /** In jobs mode: the nodes of the job on a node, or null. */
  jobOf: ((host: number) => ArrayLike<number> | null) | null = null;

  private pinVersion = -1;
  private fitted = true;
  private drag: Drag | null = null;
  private pinch: number | null = null;
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private at: { x: number; y: number } | null = null;
  private deep = false;
  private flight: Flight | null = null;
  private glide: { k: number; px: number; py: number } | null = null;
  private coast: Velocity | null = null;
  private stepped = -1;
  private samples: PointerSample[] = [];
  private beforeNode: { host: number; view: View } | null = null;
  private clicked: { x: number; y: number; t: number; target: StageTarget | null } | null = null;
  private opened: number | null = null;
  private returnView: View | null = null;
  private atNode = false;

  constructor(
    public rig: Rig,
    public index: FabricIndex,
    public selection: NodeSelection | null,
    private readonly listener: Listener,
    private readonly reducedMotion: () => boolean,
  ) {}

  get tileWidth(): number {
    return this.rig.layout.tileW * this.view.k;
  }

  get moving(): boolean {
    return (this.flight ?? this.glide ?? this.coast) !== null || this.drag?.moved === true;
  }

  get flying(): boolean {
    return this.flight !== null;
  }

  get openedNode(): number | null {
    return this.opened;
  }

  // The stage

  setSize(width: number, height: number): void {
    if (width <= 0 || height <= 0) return;
    this.still();
    const first = this.width === 0;
    const dx = (width - this.width) / 2;
    const dy = (height - this.height) / 2;
    this.width = width;
    this.height = height;
    const at = this.opened !== null && this.atNode ? this.nodeView(this.opened) : null;
    if (at !== null && !first) this.view = at;
    else if (first || this.fitted) {
      this.view = this.fitTarget();
      this.fitted = true;
    } else this.view = this.clamp({ ...this.view, x: this.view.x + dx, y: this.view.y + dy });
    this.moved();
  }

  /** The node nearest the middle of the stage, where the middle is from it (in tiles), how big. */
  private place(): { node: number; dx: number; dy: number; tile: number } | null {
    const { layout } = this.rig;
    const { x, y, k } = this.view;
    const cx = (this.width / 2 - x) / k - layout.tileW / 2;
    const cy = (this.height / 2 - y) / k - layout.tileH / 2;
    let node = -1;
    let best = Infinity;
    for (let n = 0; n < layout.nodes.x.length; n++) {
      const d = (layout.nodes.x[n] - cx) ** 2 + (layout.nodes.y[n] - cy) ** 2;
      if (d < best) {
        best = d;
        node = n;
      }
    }
    if (node < 0) return null;
    return {
      node,
      dx: (cx - layout.nodes.x[node]) / layout.tileW,
      dy: (cy - layout.nodes.y[node]) / layout.tileH,
      tile: layout.tileW * k,
    };
  }

  /**
   * The map was laid out again (another stage shape or other data of the same fabric). A zoomed
   * view stays on the node it was on: only a view at fit follows the new fit.
   */
  setRig(rig: Rig): void {
    this.still();
    this.flight = null;
    const held = this.fitted || this.width <= 0 ? null : this.place();
    this.rig = rig;
    this.returnView = null;
    this.pinned = null;
    this.hover = null;
    if (this.width <= 0) return;
    const at = this.opened !== null ? this.nodeView(this.opened) : null;
    this.atNode = at !== null;
    const { layout } = rig;
    if (at === null && held !== null && held.node < layout.nodes.x.length) {
      const k = held.tile / layout.tileW;
      const cx = layout.nodes.x[held.node] + (held.dx + 0.5) * layout.tileW;
      const cy = layout.nodes.y[held.node] + (held.dy + 0.5) * layout.tileH;
      this.view = this.clamp({ k, x: this.width / 2 - cx * k, y: this.height / 2 - cy * k });
    } else {
      this.fitted = at === null;
      this.view = at ?? this.fitTarget();
    }
    this.listener.hover(null);
    this.moved();
  }

  // The camera

  /** The whole map in view; a small cluster is not blown up past the layout's tile size. */
  fitTarget(): View {
    const b = this.rig.layout.bounds;
    return this.viewOf(
      b,
      this.rig.layout.fitTilePx / this.rig.layout.tileW,
      TOOLS_INSET + this.rig.layout.headroom,
      KEY_INSET,
    );
  }

  private viewOf(r: Rect, maxK: number, top: number, bottom: number): View {
    const w = this.width - 2 * DEFAULT_MARGIN;
    const h = this.height - top - bottom;
    const k = Math.max(1e-6, Math.min(maxK, w / Math.max(1, r.w), h / Math.max(1, r.h)));
    return {
      k,
      x: this.width / 2 - (r.x + r.w / 2) * k,
      y: top + h / 2 - (r.y + r.h / 2) * k,
    };
  }

  /** The view that shows one thing as large as it is worth showing. */
  private fitOf(r: Rect): View {
    const max = TILE_MAX_PX / this.rig.layout.tileW;
    return this.viewOf(r, max, TOOLS_INSET, KEY_INSET);
  }

  private get limits() {
    return {
      minK: this.fitTarget().k * BELOW_FIT,
      // An opened node may run a little past the stage, no further.
      maxK: Math.min(
        CAMERA_MAX_K,
        (this.width * 1.2) / this.rig.layout.tileW,
        (this.height * 1.3) / this.rig.layout.tileH,
      ),
    };
  }

  private clamp(view: View): View {
    const b = this.rig.layout.bounds;
    const box = { x0: b.x, y0: b.y, x1: b.x + b.w, y1: b.y + b.h };
    return clampCamera(view, box, this.width, this.height, this.limits);
  }

  /** The camera moved: note the tier and pick again under the resting pointer. */
  private moved(): void {
    this.tier = tierOf(this.tileWidth, this.tier);
    if (this.at !== null && !this.drag?.box) this.look();
    this.listener.redraw();
  }

  private still(): void {
    this.glide = null;
    this.coast = null;
  }

  private fly(to: View, animate = true, node = false): void {
    this.still();
    this.fitted = false;
    this.atNode = false;
    const target = this.clamp(to);
    if (!animate || this.reducedMotion()) {
      this.flight = null;
      this.view = target;
      this.atNode = node && this.opened !== null;
      this.moved();
      return;
    }
    const ms = flightMs(this.view, target);
    this.flight = { from: { ...this.view }, to: target, start: -1, ms, node };
    this.listener.redraw();
  }

  /** One frame of whatever the camera is doing. True while there is more to come. */
  step(now: number): boolean {
    const f = this.flight;
    if (f !== null) {
      if (f.start < 0) f.start = now;
      const t = (now - f.start) / f.ms;
      if (t >= 1) {
        this.view = f.to;
        this.flight = null;
        this.atNode = f.node && this.opened !== null;
      } else {
        this.view = flightView(f.from, f.to, easeInOut(Math.max(0, t)), this.width, this.height);
      }
      this.moved();
      return this.flight !== null;
    }
    if (this.glide === null && this.coast === null) return false;
    const dt = this.stepped < 0 ? 16 : Math.min(64, Math.max(0, now - this.stepped));
    this.stepped = now;
    const g = this.glide;
    if (g !== null) {
      const k = glideScale(this.view.k, g.k, dt);
      this.view = this.clamp(zoomAt(this.view, g.px, g.py, k / this.view.k, this.zoomLimits()));
      if (k === g.k) this.glide = null;
    }
    if (this.coast !== null) {
      const c = coastFrame(this.coast, dt);
      this.view = this.clamp({ ...this.view, x: this.view.x + c.dx, y: this.view.y + c.dy });
      this.coast = c.left;
    }
    this.moved();
    return this.glide !== null || this.coast !== null;
  }

  private zoomLimits() {
    const l = this.limits;
    return { min: l.minK, max: l.maxK };
  }

  /** Zoom by `factor` about a point, on top of the zoom still to come. */
  zoomBy(factor: number, px = this.width / 2, py = this.height / 2): void {
    const l = this.limits;
    const from = this.flight === null ? (this.glide?.k ?? this.view.k) : this.view.k;
    const k = Math.min(l.maxK, Math.max(l.minK, from * factor));
    this.flight = null;
    this.coast = null;
    this.fitted = false;
    this.atNode = false;
    if (this.reducedMotion()) {
      this.glide = null;
      this.view = this.clamp(zoomAt(this.view, px, py, k / this.view.k, this.zoomLimits()));
    } else {
      if (this.glide === null) this.stepped = -1;
      this.glide = { k, px, py };
    }
    this.moved();
  }

  wheel(p: Pointer, deltaY: number, deltaMode: number): void {
    const pixels = deltaMode === 1 ? deltaY * 16 : deltaY;
    this.at = { x: p.x, y: p.y };
    this.zoomBy(Math.exp(-pixels * WHEEL), p.x, p.y);
  }

  fit(animate = true): void {
    this.fly(this.fitTarget(), animate);
    this.fitted = true;
  }

  zoomToGroup(group: number, animate = true): void {
    const r = worldRect(this.rig.layout, this.rig.scene, { kind: "group", group });
    const leaf = lookupOf(this.rig.scene).leafOfGroup[group];
    const at = leaf >= 0 ? worldRect(this.rig.layout, this.rig.scene, { kind: "leaf", group }) : r;
    // A group as tall as the machine is already whole in view: come closer, as a click does.
    if (at === null) return;
    // A tall island is shown from its head: its spines, then its first leaves.
    this.at = { x: this.width / 2, y: 0 };
    // Measured from the whole map, so the same row lands on the same view from anywhere.
    const whole = this.fitOf(at);
    const from = this.fitTarget().k;
    this.fly(whole.k >= from * STEP ? whole : (this.closer(at, from) ?? whole), animate);
    this.at = null;
  }

  /** Bring every one of these nodes into view (a job's), keeping them lit. */
  frameNodes(hosts: ArrayLike<number> | null, animate = true): void {
    if (hosts === null || hosts.length === 0) {
      this.framed = null;
      this.listener.redraw();
      return;
    }
    const { layout, scene } = this.rig;
    const look = lookupOf(scene);
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (let i = 0; i < hosts.length; i++) {
      const n = look.nodeOfHost[hosts[i]];
      if (n < 0) continue;
      x0 = Math.min(x0, layout.nodes.x[n]);
      y0 = Math.min(y0, layout.nodes.y[n]);
      x1 = Math.max(x1, layout.nodes.x[n] + layout.tileW);
      y1 = Math.max(y1, layout.nodes.y[n] + layout.tileH);
    }
    if (x0 > x1) return;
    this.framed = hosts;
    // The leaf switches over them belong to the picture.
    const pad = layout.tileH * 2;
    this.fly(
      this.fitOf({ x: x0 - pad, y: y0 - pad, w: x1 - x0 + 2 * pad, h: y1 - y0 + 2 * pad }),
      animate,
    );
  }

  /** Fly to a switch named at the edge of the view. */
  flyToSwitch(sw: number): void {
    const r = worldRect(this.rig.layout, this.rig.scene, { kind: "switch", sw });
    if (r === null) return;
    const wide = Math.min(r.w, this.rig.layout.tileW * 12);
    const tall = Math.max(r.h, this.rig.layout.tileH * 4);
    const view = this.fitOf({
      x: r.x + r.w / 2 - wide / 2,
      y: r.y + r.h / 2 - tall / 2,
      w: wide,
      h: tall,
    });
    this.fly(view);
  }

  // The opened node

  private nodeView(host: number): View | null {
    const n = lookupOf(this.rig.scene).nodeOfHost[host];
    if (n === undefined || n < 0 || this.width <= 0) return null;
    const { layout } = this.rig;
    const tile = { x: layout.nodes.x[n], y: layout.nodes.y[n], w: layout.tileW, h: layout.tileH };
    return this.clamp(flightTarget(tile, this.width, this.height));
  }

  /** Fly to an opened node so its tile is 70% of the stage's height; `flyBack` returns. */
  flyToNode(host: number, animate = true): boolean {
    const target = this.nodeView(host);
    if (target === null) return false;
    if (this.opened === null) {
      // A click on a node already moved to it: back is where that click started.
      const at = this.flight?.to ?? this.view;
      const came = this.beforeNode;
      // Depth, not the exact view: the docked panel narrows the stage before the node opens.
      const still = came?.host === host && at.k > came.view.k;
      this.returnView = still ? came.view : { ...this.view };
    }
    this.opened = host;
    this.fly(target, animate, true);
    return true;
  }

  flyBack(animate = true): boolean {
    const host = this.opened;
    if (host === null) return false;
    const back = this.returnView;
    this.forgetFlight();
    if (back !== null) this.fly(back, animate);
    else {
      const leaf = this.leafOfHost(host);
      if (leaf >= 0) this.zoomToGroup(this.rig.scene.leaves[leaf].group, animate);
    }
    return true;
  }

  forgetFlight(): void {
    this.beforeNode = null;
    this.opened = null;
    this.returnView = null;
    this.atNode = false;
  }

  /** Where a node's tile is on the stage now, css px. */
  nodeBox(host: number): Rect | null {
    const r = worldRect(this.rig.layout, this.rig.scene, { kind: "node", node: host });
    return r === null ? null : this.onStage(r);
  }

  onStage(r: Rect): Rect {
    const { x, y, k } = this.view;
    return { x: r.x * k + x, y: r.y * k + y, w: r.w * k, h: r.h * k };
  }

  private leafOfHost(host: number): number {
    const n = lookupOf(this.rig.scene).nodeOfHost[host];
    return n >= 0 ? this.rig.scene.nodes.leaf[n] : -1;
  }

  // Looking

  pick(px: number, py: number, deep = this.deep): StageTarget | null {
    const { layout, scene } = this.rig;
    return pickStage(layout, scene, this.view, px, py, this.tier, { deep });
  }

  private show(target: StageTarget | null): void {
    if (sameTarget(target, this.hover)) return;
    this.hover = target;
    this.listener.hover(target);
    this.listener.redraw();
  }

  private look(): void {
    this.show(this.at === null ? null : this.pick(this.at.x, this.at.y));
  }

  // The pointer

  pointerDown(p: Pointer): void {
    this.still();
    // The second press of a double click lets the flight the first one started go on.
    if (!this.again(p)) this.flight = null;
    this.samples = [];
    if (p.button !== 0) return;
    this.pointers.set(p.id, { x: p.x, y: p.y });
    if (this.pointers.size === 2) {
      this.drag = null;
      this.marquee = null;
      this.pinch = this.spread();
      return;
    }
    this.drag = { sx: p.x, sy: p.y, view: { ...this.view }, box: p.shift, moved: false };
  }

  private spread(): number {
    const [a, b] = [...this.pointers.values()];
    return Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
  }

  pointerMove(p: Pointer): void {
    this.at = { x: p.x, y: p.y };
    this.deep = p.ctrl;
    if (this.pointers.has(p.id)) this.pointers.set(p.id, { x: p.x, y: p.y });
    if (this.pinch !== null && this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      const spread = this.spread();
      const factor = spread / this.pinch;
      this.view = this.clamp(
        zoomAt(this.view, (a.x + b.x) / 2, (a.y + b.y) / 2, factor, this.zoomLimits()),
      );
      this.pinch = spread;
      this.fitted = false;
      this.atNode = false;
      this.moved();
      return;
    }
    const drag = this.drag;
    if (drag === null) {
      this.look();
      return;
    }
    if (!drag.moved && Math.hypot(p.x - drag.sx, p.y - drag.sy) < CLICK_SLOP) return;
    drag.moved = true;
    this.flight = null;
    this.samples.push({ x: p.x, y: p.y, t: p.t });
    if (this.samples.length > 8) this.samples.shift();
    if (drag.box) {
      this.marquee = {
        x: Math.min(drag.sx, p.x),
        y: Math.min(drag.sy, p.y),
        w: Math.abs(p.x - drag.sx),
        h: Math.abs(p.y - drag.sy),
      };
      this.listener.redraw();
      return;
    }
    this.fitted = false;
    this.atNode = false;
    this.view = this.clamp({
      ...drag.view,
      x: drag.view.x + p.x - drag.sx,
      y: drag.view.y + p.y - drag.sy,
    });
    this.moved();
  }

  pointerUp(p: Pointer): void {
    this.pointers.delete(p.id);
    if (this.pinch !== null) {
      if (this.pointers.size < 2) this.pinch = null;
      this.drag = null;
      return;
    }
    const drag = this.drag;
    this.drag = null;
    if (drag === null) return;
    if (!drag.moved) this.click(p);
    else if (drag.box && this.marquee !== null) this.boxSelect(this.marquee, p.alt);
    else if (!this.reducedMotion()) {
      this.coast = releaseVelocity(this.samples, p.t);
      this.stepped = -1;
    }
    this.marquee = null;
    this.at = { x: p.x, y: p.y };
    this.look();
    this.listener.redraw();
  }

  pointerCancel(p: Pointer): void {
    this.pointers.delete(p.id);
    this.pinch = null;
    this.drag = null;
    this.marquee = null;
    this.listener.redraw();
  }

  pointerLeave(): void {
    this.at = null;
    this.deep = false;
    this.show(null);
  }

  /** The second press of a double click on a node opens it at once. */
  doubleClick(p: Pointer): void {
    const first = this.clicked?.target ?? this.pick(p.x, p.y);
    if (first?.kind === "node") this.listener.openNode(first.node);
  }

  // Going in and out

  /** A press close in time and place to the last click: a double click's second. */
  private again(p: Pointer): boolean {
    const last = this.clicked;
    return (
      last !== null &&
      p.t - last.t < DOUBLE_MS &&
      Math.hypot(p.x - last.x, p.y - last.y) < 2 * CLICK_SLOP
    );
  }

  private click(p: Pointer): void {
    if (this.again(p)) return;
    const target = this.pick(p.x, p.y, p.ctrl);
    this.clicked = { x: p.x, y: p.y, t: p.t, target };
    if (p.shift || p.alt) {
      if (target !== null) this.selectTarget(target, modeOf(p.shift, p.alt));
      return;
    }
    if (target === null) {
      if (!this.out()) this.clearPicks();
      return;
    }
    this.goIn(target);
  }

  /** One level into a target. A node is also selected, as a click on it always was. */
  private goIn(target: StageTarget): void {
    const { layout, scene } = this.rig;
    if (target.kind === "node") {
      this.selectTarget(target, "replace");
      const job = this.jobOf?.(target.node) ?? null;
      if (job !== null && job !== this.framed) {
        this.frameNodes(job);
        return;
      }
      const to = this.nodeView(target.node);
      if (to === null) return;
      if (this.view.k * STEP >= to.k) this.listener.openNode(target.node);
      else {
        // Clicks on the way in, or among open nodes, keep where the first of them started.
        const deeper = this.flight !== null || this.tier === "part";
        const view = deeper && this.beforeNode ? this.beforeNode.view : { ...this.view };
        this.beforeNode = { host: target.node, view };
        this.fly(to);
      }
      return;
    }
    if (target.kind === "switch") {
      this.pinned = target;
      this.pinVersion = this.selection?.version ?? -1;
      this.listener.redraw();
      // A leaf switch is the head of its leaf: a click on it goes into the leaf.
      const leaf = lookupOf(scene).leafOfSwitch[target.sw];
      if (leaf >= 0) {
        const box = worldRect(layout, scene, { kind: "leaf", group: scene.leaves[leaf].group });
        const to = box && this.closer(box);
        if (to) this.fly(to);
        return;
      }
      const s = scene.switches;
      const island = s.island[target.sw];
      const around: StageTarget | null =
        s.tier[target.sw] === TIER_CORE
          ? { kind: "cores", of: s.group[target.sw] }
          : island >= 0
            ? { kind: "group", group: scene.islands[island].group }
            : null;
      const r = around && worldRect(layout, scene, around);
      if (r && this.fitOf(r).k > this.view.k * STEP) this.fly(this.fitOf(r));
      return;
    }
    const r = worldRect(layout, scene, target);
    if (r === null) return;
    const to = target.kind === "cores" ? this.along(r) : this.closer(r);
    if (to !== null) {
      this.fly(to);
      return;
    }
    // It fills the stage already (a cluster of one island): step into what is under the pointer.
    if (this.at === null) return;
    const inner = pickStage(layout, scene, this.view, this.at.x, this.at.y, "node");
    if (inner !== null && inner.kind === "node" && !sameTarget(inner, target)) this.goIn(inner);
  }

  /**
   * The view one step into a box: the whole of it, or, for a box as tall as the stage (an island),
   * its full width around the pointer. Null when neither would bring it closer.
   */
  private closer(r: Rect, from = this.view.k): View | null {
    const whole = this.fitOf(r);
    if (whole.k >= from * STEP * STEP) return whole;
    const max = TILE_MAX_PX / this.rig.layout.tileW;
    const k = Math.min(max, (this.width - 2 * DEFAULT_MARGIN) / Math.max(1, r.w), from * 4);
    if (k < from * STEP) return whole.k >= from * STEP ? whole : null;
    const at = this.at ?? { x: this.width / 2, y: this.height / 2 };
    const py = (at.y - this.view.y) / this.view.k;
    const seen = this.height / k;
    const cy =
      r.h > seen ? Math.min(r.y + r.h - seen / 2, Math.max(r.y + seen / 2, py)) : r.y + r.h / 2;
    return { k, x: this.width / 2 - (r.x + r.w / 2) * k, y: this.height / 2 - cy * k };
  }

  /**
   * The view one step into a band as wide as the machine (a core group): nearer around the
   * pointer, until its switches are things to click.
   */
  private along(r: Rect): View | null {
    const k = Math.min(TILE_MAX_PX / this.rig.layout.tileW, this.view.k * 4);
    if (k < this.view.k * STEP) return null;
    const x = this.at?.x ?? this.width / 2;
    const half = this.width / (2 * k);
    const cx = Math.min(r.x + r.w - half, Math.max(r.x + half, (x - this.view.x) / this.view.k));
    return { k, x: this.width / 2 - cx * k, y: this.height / 2 - (r.y + r.h / 2) * k };
  }

  /** The island and leaf under the middle of the stage, outermost first. */
  private around(): { target: StageTarget; rect: Rect }[] {
    const { layout, scene } = this.rig;
    const { x, y, k } = this.view;
    const cx = (this.width / 2 - x) / k;
    const cy = (this.height / 2 - y) / k;
    const out: { target: StageTarget; rect: Rect }[] = [];
    const holds = (r: StageLayout["islands"], i: number) =>
      cx >= r.x[i] && cx <= r.x[i] + r.w[i] && cy >= r.y[i] && cy <= r.y[i] + r.h[i];
    const add = (target: StageTarget) => {
      const rect = worldRect(layout, scene, target);
      if (rect) out.push({ target, rect });
    };
    for (let g = 0; g < layout.cores.n; g++)
      if (holds(layout.cores, g)) add({ kind: "cores", of: g });
    // Nested frames, outermost first: each is a step of its own.
    for (const frame of scene.frames) {
      if (holds(layout.frames!, frame.index)) add({ kind: "group", group: frame.group });
    }
    const island = scene.islands.find((i) => holds(layout.islands, i.index));
    if (island === undefined) return out;
    if (!island.short) add({ kind: "group", group: island.group });
    const leaf = island.leaves.find((l) => holds(layout.leaves, l));
    if (leaf !== undefined) add({ kind: "leaf", group: scene.leaves[leaf].group });
    return out;
  }

  /** One level out. False at the whole map. */
  out(): boolean {
    const fit = this.fitTarget();
    let best = fit;
    for (const { rect } of this.around()) {
      const view = this.fitOf(rect);
      if (view.k > best.k && view.k * STEP < this.view.k) best = view;
    }
    if (best === fit && this.view.k <= fit.k * STEP) {
      if (!this.fitted) this.fit();
      return false;
    }
    if (best === fit) this.fit();
    else this.fly(best);
    return true;
  }

  /** The groups the view is zoomed into, outermost first: the header's path. */
  path(): ZoomCrumb[] {
    if (this.width <= 0) return [];
    // An island is as tall as the machine: going into one comes only a little closer.
    const nearer = this.view.k / this.fitTarget().k;
    if (nearer < 1.01) return [];
    const crumbs: ZoomCrumb[] = [];
    for (const { target, rect } of this.around()) {
      if (target.kind !== "group" && target.kind !== "leaf") continue;
      const share = Math.max(
        (rect.w * this.view.k) / this.width,
        (rect.h * this.view.k) / this.height,
      );
      const label = groupLabel(this.index, target.group, nounHint(this.rig.scene.kind));
      // A leaf is named once the view is well inside; an island once it fills the stage, or half
      // of it in a view that has come closer.
      const inIt =
        target.kind === "leaf"
          ? nearer >= 1.8 && share >= 0.25
          : share >= 0.9 || (nearer >= 1.15 && share >= 0.5);
      if (inIt && label !== "") crumbs.push({ group: target.group, label });
    }
    return crumbs;
  }

  // Selecting

  private emit(action: SelectionChange["action"], label: string): void {
    if (this.selection === null) return;
    this.listener.select({ action, selected: this.selection.count(), label });
    this.listener.redraw();
  }

  /** The node ranges a target stands for: one node, a group, or what a switch serves. */
  rangesOf(target: StageTarget): IndexRange[] {
    if (target.kind === "node" || target.kind === "leaf" || target.kind === "group") {
      return rangesOfHit(this.index, target);
    }
    const { scene } = this.rig;
    if (target.kind === "plane" || target.kind === "unit") {
      const hosts = cellNodes(scene, target).map((n) => scene.nodes.host[n]);
      return rangesOfList(hosts.sort((a, b) => a - b));
    }
    const groups = new Set<number>();
    const under = (s: number) => {
      if (scene.switches.tier[s] === TIER_LEAF) {
        const leaf = scene.leaves.find((l) => l.switchId === s);
        if (leaf) groups.add(leaf.group);
      } else if (scene.switches.island[s] >= 0) {
        groups.add(scene.islands[scene.switches.island[s]].group);
      } else {
        // A frame's switch: what hangs below it, however deep.
        const { dnStart, dnList } = scene.adj;
        for (let j = dnStart[s]; j < dnStart[s + 1]; j++) under(scene.cables.a[dnList[j]]);
      }
    };
    const switches =
      target.kind === "switch"
        ? [target.sw]
        : scene.coreIds.slice(target.of * scene.coreWidth, (target.of + 1) * scene.coreWidth);
    for (const s of switches) {
      if (scene.switches.island[s] >= 0) under(s);
      else {
        const { dnStart, dnList } = scene.adj;
        for (let j = dnStart[s]; j < dnStart[s + 1]; j++) under(scene.cables.a[dnList[j]]);
      }
    }
    const out: IndexRange[] = [];
    for (const g of groups) out.push(...this.index.groups[g].ranges);
    return out;
  }

  private labelOf(target: StageTarget): string {
    if (target.kind === "node") return this.index.hosts[target.node];
    if (target.kind === "switch") return this.rig.scene.labelOf(target.sw);
    if (target.kind === "cores") return `core group ${target.of + 1}`;
    if (target.kind === "plane") return `plane z ${target.of}`;
    if (target.kind === "unit") {
      const at = unitPlace(this.rig.scene.grid!, target.of);
      return `unit x ${at.col} y ${at.row} z ${at.plane}`;
    }
    return this.index.groups[target.group].id;
  }

  private selectTarget(target: StageTarget, mode: "replace" | "add" | "subtract"): void {
    const selection = this.selection;
    if (selection === null) return;
    const label = this.labelOf(target);
    const before = selection.version;
    applyRanges(selection, this.rangesOf(target), mode, label);
    if (selection.version !== before) this.emit(mode, label);
    if (target.kind === "switch") {
      this.pinned = target;
      this.pinVersion = selection.version;
    }
  }

  private boxSelect(box: Rect, subtract: boolean): void {
    const selection = this.selection;
    if (selection === null) return;
    const { x, y, k } = this.view;
    const nodes = rectNodes(this.rig.layout, this.rig.scene, {
      x: (box.x - x) / k,
      y: (box.y - y) / k,
      w: box.w / k,
      h: box.h / k,
    });
    const mode = subtract ? "subtract" : "add";
    const before = selection.version;
    applyNodes(selection, nodes, mode, "box");
    if (selection.version !== before) this.emit(mode, "box");
  }

  toggleGroup(group: number): void {
    const selection = this.selection;
    if (selection === null) return;
    const g = this.index.groups[group];
    const mode = selection.groupState(g.ranges) === "all" ? "subtract" : "add";
    const before = selection.version;
    applyRanges(selection, g.ranges, mode, g.id);
    if (selection.version !== before) this.emit(mode, g.id);
  }

  /** The pin, or null once the selection has moved on. */
  get pin(): StageTarget | null {
    if (this.selection !== null && this.selection.version !== this.pinVersion) this.pinned = null;
    return this.pinned;
  }

  /** Forget what is held lit and selected. True when there was anything. */
  private clearPicks(): boolean {
    const held = this.pinned !== null || this.framed !== null;
    this.pinned = null;
    this.framed = null;
    const selection = this.selection;
    if (selection !== null && selection.count() > 0) {
      const before = selection.version;
      applyRanges(selection, [], "replace", "clear");
      if (selection.version !== before) this.emit("replace", "clear");
      return true;
    }
    if (held) this.listener.redraw();
    return held;
  }

  // Keys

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
        this.marquee = null;
        if (!this.clearPicks()) this.out();
        return true;
      case "Enter":
        return this.enter();
      case "ArrowLeft":
        return this.walk(-1, 0);
      case "ArrowRight":
        return this.walk(1, 0);
      case "ArrowUp":
        return this.walk(0, -1);
      case "ArrowDown":
        return this.walk(0, 1);
      default:
        return false;
    }
  }

  private enter(): boolean {
    const t = this.hover;
    if (t !== null) {
      this.goIn(t);
      return true;
    }
    if (this.selection !== null && this.selection.count() === 1) {
      this.listener.openNode(this.selection.indices()[0]);
      return true;
    }
    return false;
  }

  /** The arrows move to the neighbour of the same tier, and the camera follows. */
  private walk(dx: number, dy: number): boolean {
    this.at = null;
    const from = this.hover ?? this.pick(this.width / 2, this.height / 2, false);
    if (from === null) return false;
    const next = this.hover === null ? from : this.neighbour(from, dx, dy);
    if (next === null) return true;
    this.show(next);
    const r = worldRect(this.rig.layout, this.rig.scene, next);
    if (r === null) return true;
    const s = this.onStage(r);
    const pad = DEFAULT_MARGIN;
    const off = (at: number, size: number, room: number) =>
      size > room - 2 * pad
        ? room / 2 - at - size / 2
        : Math.min(0, room - pad - at - size) || Math.max(0, pad - at);
    const mx = off(s.x, s.w, this.width);
    const my = off(s.y, s.h, this.height);
    if (mx !== 0 || my !== 0) this.fly({ ...this.view, x: this.view.x + mx, y: this.view.y + my });
    return true;
  }

  /** Round a ring the groups stand at their own heights: the nearest one that way, by centres. */
  private ringStep(group: number, dx: number, dy: number): StageTarget | null {
    const { layout, scene } = this.rig;
    const r = layout.islands;
    const mid = (i: number) => r.x[i] + r.w[i] / 2;
    const upper = (i: number) => r.y[i] + r.h[i] / 2 < layout.ring!.y;
    const from = scene.islands.findIndex((island) => island.group === group);
    if (from < 0) return null;
    let best = -1;
    let near = Infinity;
    for (let i = 0; i < scene.islands.length; i++) {
      const side =
        dx !== 0
          ? upper(i) === upper(from) && (mid(i) - mid(from)) * dx > 0
          : upper(from) === dy > 0 && upper(i) !== upper(from);
      const d = Math.abs(mid(i) - mid(from));
      if (i !== from && side && d < near) [best, near] = [i, d];
    }
    return best < 0 ? null : { kind: "group", group: scene.islands[best].group };
  }

  private neighbour(from: StageTarget, dx: number, dy: number): StageTarget | null {
    const { layout, scene } = this.rig;
    // On a grid the arrows follow the links of the first two axes, wrap included.
    if (scene.grid && from.kind === "node" && !scene.grid.loop) {
      const n = lookupOf(scene).nodeOfHost[from.node];
      const axis = dx !== 0 ? 0 : 1;
      const next = n < 0 ? null : gridStep(scene, n, axis, dx !== 0 ? dx : dy);
      return next === null ? null : { kind: "node", node: scene.nodes.host[next] };
    }
    if (layout.ring && from.kind === "group") return this.ringStep(from.group, dx, dy);
    const r = worldRect(layout, scene, from);
    if (r === null) return null;
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    const size = Math.max(layout.tileH, dx !== 0 ? r.w : r.h);
    const tier = tierOf(this.tileWidth, this.tier);
    // Step further out until the pick is something else of the same kind.
    for (let s = 0.55; s < 4; s += 0.15) {
      const t = pickStage(
        layout,
        scene,
        { x: 0, y: 0, k: 1 },
        cx + dx * size * s,
        cy + dy * size * s,
        tier,
      );
      if (t !== null && t.kind === from.kind && !sameTarget(t, from)) return t;
    }
    return null;
  }
}
