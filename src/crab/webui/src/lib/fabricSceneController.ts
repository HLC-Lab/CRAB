// The behaviour of the scene map, without Vue and without a DOM: pointer and key input become view
// changes (camera moves are clamped so a tile stays on screen) and selection changes on the shared
// node bitset. The same calls the old map's controller answers (wheel zoom about the cursor, drag pan,
// click, shift or alt click, drag box, pinch, keys), so the component is a thin shell. A click on a
// spine or core switch pins it: its up-cone stays lit until the selection changes or Esc.

import type { FabricIndex } from "@/lib/fabricIndex";
import type { KeyInput, PointerInput, SelectionChange } from "@/lib/fabricMapInput";
import { applyNodes, applyRanges, modeOf, rangesOfHit } from "@/lib/fabricMapHit";
import {
  DEFAULT_MARGIN,
  KEY_INSET,
  TOOLS_INSET,
  easeInOut,
  fitRect,
  fitView,
  lerpView,
  toWorld,
  zoomAt,
  type View,
} from "@/lib/fabricMapView";
import {
  COAST_TAU,
  coastFrame,
  glideScale,
  releaseVelocity,
  type PointerSample,
  type Velocity,
} from "@/lib/fabricGlide";
import { centredOn } from "@/lib/fabricOverview";
import { clampCamera, CAMERA_MAX_K } from "@/lib/fabricSceneCamera";
import { flightMs, flightTarget, flightView } from "@/lib/fabricSceneFlight";
import { groupRect } from "@/lib/fabricSceneGeo";
import { BROWSER_TIMERS, type Timers } from "@/lib/fabricSceneCache";
import {
  HoverIntent,
  SETTLE_FRESH_MS,
  SETTLE_LINK_MS,
  SETTLE_NEXT_MS,
} from "@/lib/fabricHoverIntent";
import {
  hitScene,
  nodesInRect,
  sameSceneTarget,
  targetBox,
  type Box,
  type HitOptions,
  type SceneRig,
  type SceneTarget,
} from "@/lib/fabricSceneHit";
import { FIT_TILE_PX, TILE_W, TILE_H } from "@/lib/fabricSceneLayout";
import { TIER_LEAF } from "@/lib/fabricSceneModel";
import { NodeSelection, type IndexRange } from "@/lib/selection";

export type { KeyInput, PointerInput, SelectionChange } from "@/lib/fabricMapInput";

const ANIMATION_MS = 200;
const ZOOM_STEP = 1.5;
const PAN_STEP = 60;
const CLICK_SLOP = 4;
/** The camera counts as at rest this long after the last wheel notch or key step. */
export const REST_MS = 150;
/** A tile is never fitted wider than this many css px. */
export { FIT_TILE_PX };

export interface SceneListener {
  /** Draw again: the pin, a selection or a drag box changed. */
  invalidate(): void;
  /**
   * Only the lit path changed (a hover): draw the highlight over the picture that is kept, not the
   * whole picture. A listener without it gets `invalidate`.
   */
  highlight?(): void;
  /** The camera moved (a wheel step, a drag, a pinch, a flight, a key): use the bitmap path. */
  gesture(): void;
  select(change: SelectionChange): void;
  hover(target: SceneTarget | null): void;
  openNode(node: number): void;
}

interface Drag {
  sx: number;
  sy: number;
  view: View;
  box: boolean;
  moved: boolean;
}

/** The zoom still to do, about a point of the stage. */
interface Glide {
  k: number;
  px: number;
  py: number;
}

interface Animation {
  from: View;
  to: View;
  start: number;
  ms: number;
  /** A flight to or from a node (log zoom, centre on 1/k), not the plain blend of two views. */
  flight: boolean;
}

export class SceneController {
  view: View = { x: 0, y: 0, k: 1 };
  /** Where the hovered target is on the stage: taken when it settled and when the camera rested. */
  hoverBox: Box | null = null;
  box: { x0: number; y0: number; x1: number; y1: number } | null = null;
  width = 0;
  height = 0;
  private pin: SceneTarget | null = null;
  private pinVersion = -1;
  private minK = 1e-4;
  private fitted = true;
  private drag: Drag | null = null;
  private pinch: { distance: number } | null = null;
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private animation: Animation | null = null;
  private last: { x: number; y: number } | null = null;
  /** The pointer moved and has not been hit-tested yet. */
  private stale = false;
  private resting: unknown = null;
  private readonly intent: HoverIntent<SceneTarget>;
  /** The node (index into the fabric's hosts) the camera flew to, until Back or `forgetFlight`. */
  private opened: number | null = null;
  /** The camera the first flight to a node started from: where Back goes. */
  private returnView: View | null = null;
  /** The camera has arrived at the open node and nobody has moved it since. */
  private atNode = false;
  private glide: Glide | null = null;
  private coast: Velocity | null = null;
  private stepped = -1;
  private samples: PointerSample[] = [];

  constructor(
    public rig: SceneRig,
    public index: FabricIndex,
    public selection: NodeSelection | null,
    private readonly listener: SceneListener,
    private readonly reducedMotion: () => boolean,
    private readonly timers: Timers = BROWSER_TIMERS,
  ) {
    this.intent = new HoverIntent<SceneTarget>(
      {
        same: sameSceneTarget,
        thin: (target) => target.kind === "pair",
        // Tiles and switches sit side by side; links cross.
        settle: (a, b) =>
          a.kind !== b.kind ? SETTLE_FRESH_MS : a.kind === "pair" ? SETTLE_LINK_MS : SETTLE_NEXT_MS,
        change: (target) => this.showHover(target),
      },
      timers,
    );
  }

  /** What the page lights and describes: the settled target, not the one under the pointer. */
  get hover(): SceneTarget | null {
    return this.intent.shown;
  }

  /** The camera is moving or has only just stopped: the hover stays as it is. */
  get moving(): boolean {
    return (
      this.resting !== null ||
      (this.animation ?? this.glide ?? this.coast) !== null ||
      this.drag?.moved === true
    );
  }

  dispose(): void {
    this.intent.stop();
    if (this.resting !== null) this.timers.clear(this.resting);
    this.resting = null;
  }

  /** The pinned target, or null once the selection moved on. */
  get pinned(): SceneTarget | null {
    if (
      this.pin !== null &&
      this.selection !== null &&
      this.selection.version !== this.pinVersion
    ) {
      this.pin = null;
    }
    return this.pin;
  }

  get tileWidth(): number {
    return TILE_W * this.view.k;
  }

  /** A flight to or from a node is under way. */
  get flying(): boolean {
    return this.animation !== null && this.animation.flight;
  }

  /** The node the camera flew to (a host index), or null. */
  get openedNode(): number | null {
    return this.opened;
  }

  /** The map was laid out again: look at it anew, at the open node if there is one. */
  setRig(rig: SceneRig): void {
    this.still();
    this.rig = rig;
    this.animation = null;
    this.returnView = null;
    this.pin = null;
    this.intent.reset();
    if (this.width <= 0) return;
    this.minK = this.fitTarget().k * 0.5;
    const at = this.opened !== null ? this.nodeTarget(this.opened) : null;
    this.fitted = at === null;
    this.atNode = at !== null;
    this.view = at ?? this.fitTarget();
    this.listener.invalidate();
  }

  setSize(width: number, height: number): void {
    this.still();
    if (width <= 0 || height <= 0) return;
    const first = this.width === 0;
    const dx = (width - this.width) / 2;
    const dy = (height - this.height) / 2;
    this.width = width;
    this.height = height;
    this.minK = this.fitTarget().k * 0.5;
    const at = this.opened !== null && this.atNode ? this.nodeTarget(this.opened) : null;
    if (at !== null && !first) {
      // The stage changed under an open node (the panel docked beside it): the tile keeps its share.
      this.view = at;
    } else if (first || this.fitted) {
      this.view = this.fitTarget();
      this.fitted = true;
    } else {
      this.view = this.clamp({ ...this.view, x: this.view.x + dx, y: this.view.y + dy });
    }
    if (!first) this.disturb();
    this.listener.invalidate();
  }

  private clamp(view: View): View {
    const { layout, geo } = this.rig;
    return clampCamera(
      view,
      { x: layout.nodes.x, y: layout.nodes.y, w: TILE_W, h: TILE_H, grid: geo.grids.tiles },
      this.width,
      this.height,
      { minK: this.minK, maxK: CAMERA_MAX_K },
    );
  }

  /** The whole map in view; a small cluster is not blown up past `FIT_TILE_PX` per tile. */
  fitTarget(): View {
    const b = this.rig.layout.bounds;
    const w = Math.max(1, b.x1 - b.x0);
    const h = Math.max(1, b.y1 - b.y0);
    const v = fitView(
      { w, h },
      this.width,
      this.height,
      DEFAULT_MARGIN,
      this.rig.layout.metrics.fitTilePx / TILE_W,
      TOOLS_INSET + this.rig.layout.metrics.headroom,
      KEY_INSET,
    );
    return { k: v.k, x: v.x - b.x0 * v.k, y: v.y - b.y0 * v.k };
  }

  // Moving the view

  /** Put a point of the world in the middle of the stage: the overview's drag. */
  centerOn(wx: number, wy: number): void {
    this.animation = null;
    this.still();
    this.fitted = false;
    this.atNode = false;
    this.view = this.clamp(centredOn(this.view, wx, wy, this.width, this.height));
    this.moved();
  }

  private goTo(target: View, animate: boolean, flight = false): void {
    this.fitted = false;
    this.atNode = false;
    this.still();
    const to = this.clamp(target);
    if (!animate || this.reducedMotion()) {
      this.animation = null;
      this.view = to;
      this.atNode = flight && this.opened !== null;
      this.moved();
      return;
    }
    const ms = flight ? flightMs(this.view, to) : ANIMATION_MS;
    this.animation = { from: { ...this.view }, to, start: -1, ms, flight };
    this.intent.hold();
    this.listener.gesture();
    this.listener.invalidate();
  }

  /** The camera moved: the bitmap path draws it, and the hover waits for it to rest. */
  private moved(): void {
    this.disturb();
    this.listener.gesture();
    this.listener.invalidate();
  }

  /** Stop whatever the camera is still doing: a new input takes over from where it is. */
  private still(): void {
    this.glide = null;
    this.coast = null;
  }

  /** Zoom by `factor` about a point of the stage, on top of the zoom still to do. */
  private zoomTo(px: number, py: number, factor: number): void {
    const want = (this.glide?.k ?? this.view.k) * factor;
    const k = Math.min(CAMERA_MAX_K, Math.max(this.minK, want));
    this.animation = null;
    this.coast = null;
    this.fitted = false;
    this.atNode = false;
    if (this.reducedMotion()) {
      this.glide = null;
      this.zoomStep(px, py, k);
    } else {
      if (this.glide === null) this.stepped = -1;
      this.glide = { k, px, py };
    }
    this.moved();
  }

  private zoomStep(px: number, py: number, k: number): void {
    this.view = this.clamp(
      zoomAt(this.view, px, py, k / this.view.k, { min: this.minK, max: CAMERA_MAX_K }),
    );
  }

  private slide(dx: number, dy: number): void {
    this.view = this.clamp({ ...this.view, x: this.view.x + dx, y: this.view.y + dy });
  }

  /** One frame of the glide or the coast. */
  private drift(now: number): boolean {
    if (this.glide === null && this.coast === null) return false;
    const dt = this.stepped < 0 ? 16 : Math.min(64, Math.max(0, now - this.stepped));
    this.stepped = now;
    const g = this.glide;
    if (g !== null) {
      const k = glideScale(this.view.k, g.k, dt);
      this.zoomStep(g.px, g.py, k);
      if (k === g.k) this.glide = null;
    }
    if (this.coast !== null) {
      const f = coastFrame(this.coast, dt);
      this.slide(f.dx, f.dy);
      this.coast = f.left;
    }
    this.moved();
    return this.glide !== null || this.coast !== null;
  }

  step(now: number): boolean {
    const a = this.animation;
    if (a === null) return this.drift(now);
    if (a.start < 0) a.start = now;
    const t = (now - a.start) / a.ms;
    if (t >= 1) {
      this.view = a.to;
      this.animation = null;
      this.atNode = a.flight && this.opened !== null;
      this.rest();
      this.listener.gesture();
      this.listener.invalidate();
      return false;
    }
    const e = easeInOut(Math.max(0, t));
    this.view = a.flight
      ? flightView(a.from, a.to, e, this.width, this.height)
      : lerpView(a.from, a.to, e, this.width, this.height);
    this.listener.gesture();
    return true;
  }

  // Flying to a node and back

  /** The view that shows the node's tile at 70% of the stage's height, or null for an unknown node. */
  private nodeTarget(host: number): View | null {
    const n = this.rig.geo.nodeOfHost[host];
    if (n === undefined || n < 0 || this.width <= 0) return null;
    const { layout } = this.rig;
    const tile = { x: layout.nodes.x[n], y: layout.nodes.y[n], w: TILE_W, h: TILE_H };
    return this.clamp(flightTarget(tile, this.width, this.height));
  }

  /**
   * Fly the camera to a node (a host index) so its tile is 70% of the stage's height: log-k easing,
   * 300 to 500 ms, cancelled by any wheel or drag, a cut with reduced motion. The camera it started
   * from is kept for `flyBack`. False for a node the map does not draw.
   */
  flyToNode(host: number, animate = true): boolean {
    const target = this.nodeTarget(host);
    if (target === null) return false;
    if (this.opened === null) this.returnView = { ...this.view };
    this.opened = host;
    this.goTo(target, animate, true);
    return true;
  }

  /**
   * Fly back to where the camera was before the first flight to a node; a node opened some other way
   * (a link) goes back to its leaf. False when no node is open.
   */
  flyBack(animate = true): boolean {
    const host = this.opened;
    if (host === null) return false;
    const back = this.returnView;
    this.opened = null;
    this.returnView = null;
    this.atNode = false;
    if (back !== null) {
      this.goTo(back, animate, true);
      return true;
    }
    const leaf = this.leafOfHost(host);
    if (leaf >= 0) this.zoomToGroup(this.rig.scene.leaves[leaf].group, animate);
    return true;
  }

  /** The node stays where it is on screen: it is no longer "open", and Back has nowhere to go. */
  forgetFlight(): void {
    this.opened = null;
    this.returnView = null;
    this.atNode = false;
  }

  fit(animate = true): void {
    this.goTo(this.fitTarget(), animate);
    this.fitted = true;
  }

  zoomBy(factor: number, px = this.width / 2, py = this.height / 2, animate = true): void {
    if (animate) {
      this.zoomTo(px, py, factor);
      return;
    }
    const base = this.animation?.to ?? this.view;
    this.goTo(zoomAt(base, px, py, factor, { min: this.minK, max: CAMERA_MAX_K }), false);
  }

  zoomToGroup(group: number, animate = true): void {
    const r = groupRect(this.rig.scene, this.rig.layout, this.rig.geo, group);
    if (r === null) return;
    const max = 60 / TILE_W;
    this.goTo(
      fitRect(
        { x: r.x0, y: r.y0, w: Math.max(1, r.x1 - r.x0), h: Math.max(1, r.y1 - r.y0) },
        this.width,
        this.height,
        40,
        max,
      ),
      animate,
    );
  }

  private leafOfHost(host: number): number {
    const n = this.rig.geo.nodeOfHost[host];
    return n >= 0 ? this.rig.scene.nodes.leaf[n] : -1;
  }

  /** The leaf's block fills most of the view, or its tiles are big: the view is about this leaf. */
  private leafInFocus(leaf: number): boolean {
    if (this.tileWidth >= 56) return true;
    const b = this.rig.geo.leafBlock[leaf];
    return (b.y1 - b.y0) * this.view.k >= 0.55 * this.height;
  }

  // Looking

  private pick(px: number, py: number, options?: HitOptions): SceneTarget | null {
    return hitScene(this.rig, this.view, px, py, this.tileWidth, options);
  }

  private showHover(target: SceneTarget | null): void {
    this.anchorHover(target);
    this.listener.hover(target);
    this.highlight();
  }

  private anchorHover(target: SceneTarget | null): void {
    const at = this.last;
    if (target === null) this.hoverBox = null;
    else if (at !== null) this.hoverBox = targetBox(this.rig, this.view, target, at.x, at.y);
  }

  /** Hit-test the last pointer position, if it has not been: at most once a frame. */
  flushPointer(): void {
    if (!this.stale || this.moving || this.pinch !== null) return;
    this.stale = false;
    const at = this.last;
    if (at === null) return;
    const keep = this.intent.wanted ?? this.intent.shown;
    this.intent.offer(this.pick(at.x, at.y, { keep, hover: true }), at);
  }

  /** The camera moved by steps: hold the hover until no step has come for `REST_MS`. */
  private disturb(): void {
    this.intent.hold();
    if (this.resting !== null) this.timers.clear(this.resting);
    this.resting = this.timers.set(() => {
      this.resting = null;
      this.rest();
    }, REST_MS);
  }

  /** The camera is still again: work out once what is under the pointer. */
  private rest(): void {
    if (this.moving) return;
    this.intent.release();
    const shown = this.intent.shown;
    if (this.last === null) {
      this.intent.offer(null);
      return;
    }
    this.stale = true;
    this.flushPointer();
    // The same target sits somewhere else now: say so, once.
    if (shown !== null && sameSceneTarget(this.intent.wanted, shown)) {
      this.anchorHover(shown);
      this.listener.hover(shown);
    }
  }

  /** Only the lit path changed: ask for the highlight, not the whole picture. */
  private highlight(): void {
    if (this.listener.highlight) this.listener.highlight();
    else this.listener.invalidate();
  }

  // Pointer input

  pointerDown(p: PointerInput): void {
    this.still();
    this.samples = [];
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
      this.intent.hold();
      const [a, b] = [...this.pointers.values()];
      const distance = this.pinchDistance();
      this.view = this.clamp(
        zoomAt(this.view, (a.x + b.x) / 2, (a.y + b.y) / 2, distance / this.pinch.distance, {
          min: this.minK,
          max: CAMERA_MAX_K,
        }),
      );
      this.pinch.distance = distance;
      this.fitted = false;
      this.atNode = false;
      this.listener.gesture();
      this.listener.invalidate();
      return;
    }
    const drag = this.drag;
    if (drag === null) {
      this.stale = true;
      return;
    }
    if (!drag.moved && Math.hypot(p.x - drag.sx, p.y - drag.sy) < CLICK_SLOP) return;
    drag.moved = true;
    this.samples.push({ x: p.x, y: p.y, t: performance.now() });
    if (this.samples.length > 8) this.samples.shift();
    this.intent.hold();
    if (drag.box) {
      this.box = { x0: drag.sx, y0: drag.sy, x1: p.x, y1: p.y };
      this.listener.invalidate();
    } else {
      this.fitted = false;
      this.atNode = false;
      this.view = this.clamp({
        ...drag.view,
        x: drag.view.x + p.x - drag.sx,
        y: drag.view.y + p.y - drag.sy,
      });
      this.listener.gesture();
      this.listener.invalidate();
    }
  }

  pointerUp(p: PointerInput): void {
    this.pointers.delete(p.id);
    if (this.pinch) {
      if (this.pointers.size < 2) this.pinch = null;
      this.drag = null;
      if (this.pinch === null) this.rest();
      return;
    }
    const drag = this.drag;
    this.drag = null;
    if (drag === null) return;
    if (!drag.moved) this.click(p);
    else if (drag.box && this.box) this.boxSelect(this.box, p);
    else if (!this.reducedMotion()) {
      this.coast = releaseVelocity(this.samples, performance.now());
      this.stepped = -1;
    }
    this.box = null;
    this.last = { x: p.x, y: p.y };
    this.rest();
    this.listener.invalidate();
  }

  pointerCancel(p: PointerInput): void {
    this.pointers.delete(p.id);
    this.pinch = null;
    this.drag = null;
    this.box = null;
    this.rest();
    this.listener.invalidate();
  }

  pointerLeave(): void {
    this.last = null;
    this.intent.offer(null);
  }

  wheel(p: PointerInput, deltaY: number, deltaMode: number): void {
    const pixels = deltaMode === 1 ? deltaY * 16 : deltaY;
    this.last = { x: p.x, y: p.y };
    // Zooming in on a node only shows more of it: the interior is drawn in the tile (level E), so
    // there is nothing to open and nothing that moves the camera but the wheel.
    this.zoomTo(p.x, p.y, Math.exp(-pixels * 0.0016));
  }

  doubleClick(p: PointerInput): void {
    const target = this.pick(p.x, p.y);
    if (target === null || target.kind === "pair") return;
    if (target.kind === "node") {
      // From a wide view a double click steps in to the node's leaf, as it does on a group; once the
      // leaf is what the view is about, it opens the node.
      const leaf = this.leafOfHost(target.node);
      if (leaf >= 0 && !this.leafInFocus(leaf)) this.zoomToGroup(this.rig.scene.leaves[leaf].group);
      else this.listener.openNode(target.node);
    } else if (target.kind === "switch") return;
    else this.zoomToGroup(target.group);
  }

  // Selecting

  private emit(action: SelectionChange["action"], label: string): void {
    if (this.selection === null) return;
    this.listener.select({ action, selected: this.selection.count(), label });
    this.listener.invalidate();
  }

  private clearSelection(): void {
    const selection = this.selection;
    if (selection === null || selection.count() === 0) return;
    const before = selection.version;
    applyRanges(selection, [], "replace", "clear");
    if (selection.version !== before) this.emit("replace", "clear");
  }

  /** The node ranges a target stands for: one node, a group, or what a switch serves. */
  rangesOf(target: SceneTarget): IndexRange[] {
    if (target.kind === "node" || target.kind === "leaf" || target.kind === "group") {
      return rangesOfHit(this.index, target);
    }
    const { scene } = this.rig;
    const groups = new Set<number>();
    const addSwitch = (s: number) => {
      if (scene.switches.tier[s] === TIER_LEAF) {
        const leaf = scene.leaves.find((l) => l.switchId === s);
        if (leaf) groups.add(leaf.group);
      } else if (scene.switches.island[s] >= 0) {
        groups.add(scene.islands[scene.switches.island[s]].group);
      }
    };
    if (target.kind === "pair") return [];
    const s = target.sw;
    if (scene.switches.island[s] >= 0) addSwitch(s);
    else {
      for (let j = scene.adj.dnStart[s]; j < scene.adj.dnStart[s + 1]; j++) {
        addSwitch(scene.cables.a[scene.adj.dnList[j]]);
      }
      // A spine's island is whole under the core switch it reaches.
    }
    const out: IndexRange[] = [];
    for (const g of groups) out.push(...this.index.groups[g].ranges);
    return out;
  }

  private click(p: PointerInput): void {
    const selection = this.selection;
    if (selection === null) return;
    const target = this.pick(p.x, p.y);
    const mode = modeOf(p.shift, p.alt);
    const before = selection.version;
    if (target === null) {
      this.pin = null;
      if (mode !== "replace") return;
      applyRanges(selection, [], "replace", "clear");
      if (selection.version !== before) this.emit("replace", "clear");
      return;
    }
    if (target.kind === "pair") {
      this.pin = target;
      this.pinVersion = selection.version;
      this.highlight();
      return;
    }
    const label =
      target.kind === "node"
        ? this.index.hosts[target.node]
        : target.kind === "switch"
          ? this.rig.scene.labelOf(target.sw)
          : this.index.groups[target.group].id;
    applyRanges(selection, this.rangesOf(target), mode, label);
    if (selection.version !== before) this.emit(mode, label);
    // A switch stays lit by its own path, not by the leaves it serves.
    this.pin = target.kind === "switch" ? target : null;
    this.pinVersion = selection.version;
  }

  private boxSelect(
    box: { x0: number; y0: number; x1: number; y1: number },
    p: PointerInput,
  ): void {
    const selection = this.selection;
    if (selection === null) return;
    const a = toWorld(this.view, box.x0, box.y0);
    const b = toWorld(this.view, box.x1, box.y1);
    const nodes = nodesInRect(this.rig, a.x, a.y, b.x, b.y);
    const mode = p.alt ? "subtract" : "add";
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
        this.box = null;
        this.pin = null;
        this.intent.reset();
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
    this.glide = null;
    this.fitted = false;
    this.atNode = false;
    if (this.reducedMotion()) this.slide(dx, dy);
    else {
      if (this.coast === null) this.stepped = -1;
      const v = this.coast ?? { vx: 0, vy: 0 };
      this.coast = { vx: v.vx + dx / COAST_TAU, vy: v.vy + dy / COAST_TAU };
    }
    this.moved();
    return true;
  }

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
