<script setup lang="ts">
// The scene map: a fat-tree's switches (core, spine, leaf), node tiles and cables on one canvas
// with every zoom level (islands and ribbons, switch pairs, cables, tiles, names), pan, zoom, hover
// cards, a lit path from a hovered or selected thing up to the core, and selection on the shared node
// bitset. A drop-in for `FabricMap.vue`: same props, same emits, same exposed methods. The canvas
// shows the picture; the group list beside it is the keyboard and screen reader twin.
//
// All behaviour lives in `SceneController` (lib/fabricSceneController.ts), all drawing in
// `drawScene` (lib/fabricSceneRender.ts), and the gesture bitmap in lib/fabricSceneCache.ts; this
// component wires DOM events to the first and the canvas to the other two. Jobs, traffic and the
// forecast are not drawn here yet (plan 162 step Q6): the page keeps the old map for those modes,
// and the props that carry them are accepted and ignored.
import { countOf } from "@/lib/plural";
import { computed, markRaw, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import FabricHoverCard from "@/components/fabric/FabricHoverCard.vue";
import FabricKey from "@/components/fabric/FabricKey.vue";
import {
  DEFAULT_COLORS,
  readColors,
  type CableLoad,
  type FabColors,
  type Overlay,
} from "@/lib/fabricDrawColors";
import { dimStates, stateCounts, type FabricMode } from "@/lib/fabricFacets";
import { STATE_ORDER, UNKNOWN_BUCKET, type AppliedStates } from "@/lib/fabricIndex";
import type { FabricLayout, LayoutInput } from "@/lib/fabricLayout";
import { prefersReducedMotion } from "@/lib/fabricMapCanvas";
import type { CardRow } from "@/lib/fabricMapCard";
import type { HoverTarget } from "@/lib/fabricMapHit";
import type { ZoomBox } from "@/lib/fabricNodeZoom";
import { networkTag } from "@/lib/fabricPhysical";
import {
  BROWSER_TIMERS,
  FrameScheduler,
  bitmapPlacement,
  covers,
  overscanView,
} from "@/lib/fabricSceneCache";
import { describeSceneTarget } from "@/lib/fabricSceneCard";
import { SceneController, type SelectionChange } from "@/lib/fabricSceneController";
import { focusOfSelection, focusOfTarget, type SceneLit } from "@/lib/fabricSceneFocus";
import { sameSceneTarget, type SceneTarget } from "@/lib/fabricSceneHit";
import { drawTop } from "@/lib/fabricSceneLabels";
import { drawScene, type SceneDrawInput, type DrawStats } from "@/lib/fabricSceneRender";
import { buildSceneBundle, sceneZoomPath, type SceneBundle } from "@/lib/fabricSceneUse";
import { TILE_H, TILE_W } from "@/lib/fabricSceneLayout";
import type { View } from "@/lib/fabricMapView";
import type { ZoomCrumb } from "@/lib/fabricZoomPath";
import type { NodeSelection } from "@/lib/selection";
import type { TrafficSource } from "@/lib/trafficMeasured";

const props = defineProps<{
  input: LayoutInput;
  states: AppliedStates | null;
  selection: NodeSelection | null;
  /** Bumps whenever the states or the selection change; the arrays and the bitset are not reactive. */
  version?: number;
  /** Accepted for parity with the old map; the scene map draws no job overlay yet. */
  overlay?: Overlay | null;
  lit?: ArrayLike<number> | null;
  /** Extra rows for the hover card of a node, leaf or group. */
  cardExtra?: ((target: HoverTarget) => CardRow[]) | null;
  cableLoad?: CableLoad | null;
  /** The old layout of `input`; not used here. */
  layout?: FabricLayout | null;
  /** The scene, layout and geometry of `input`, when the page already built them. */
  bundle?: SceneBundle | null;
  mode?: FabricMode;
  source?: TrafficSource;
  /** The nodes that pass the page's facets (1 = matches); the others are dimmed. Null: all match. */
  match?: Uint8Array | null;
  /** The states cover only some nodes: the summary counts unknown, not idle. */
  partial?: boolean;
}>();
const emit = defineEmits<{
  select: [change: SelectionChange];
  hover: [target: HoverTarget | null];
  "open-node": [index: number];
  "zoom-path": [path: ZoomCrumb[]];
}>();

const root = ref<HTMLElement | null>(null);
const canvas = ref<HTMLCanvasElement | null>(null);
const hoverTarget = shallowRef<SceneTarget | null>(null);
const pointer = ref({ x: 0, y: 0 });
const size = ref({ w: 0, h: 0 });
const tick = ref(0);
const announcement = ref("");
// What the picture shows, for the key and for the tests (`data-*` on the stage).
const level = ref("A");
const tileWidth = ref(0);
const litSwitches = ref(0);
const litKind = ref("");

const bundle = computed<SceneBundle | null>(() => {
  if (props.bundle) return props.bundle;
  const built = buildSceneBundle(props.input);
  return built === null ? null : markRaw(built);
});
const stamp = computed(() => tick.value + (props.version ?? 0));
const drawn = computed<AppliedStates | null>(() =>
  props.states !== null && props.match
    ? dimStates(props.input.index, props.states, props.match)
    : props.states,
);
/** One line for the canvas's accessible name: "23 cells, 396 leaves, 4248 nodes, 1538 idle". */
const summary = computed(() => {
  const b = bundle.value;
  if (b === null) return "";
  const cells = b.scene.islands.filter((i) => !i.short).length;
  const nLeaves = b.scene.leaves.length;
  const parts: string[] = [];
  if (cells > 0) parts.push(cells === 1 ? "1 cell" : `${cells} cells`);
  if (nLeaves > 0) parts.push(nLeaves === 1 ? "1 leaf" : `${nLeaves} leaves`);
  const nodes = props.input.index.hosts.length;
  parts.push(nodes === 1 ? "1 node" : `${nodes} nodes`);
  const states = props.states;
  if (states !== null) {
    const want = props.partial === true ? UNKNOWN_BUCKET : STATE_ORDER.indexOf("idle");
    let n = 0;
    for (let i = 0; i < states.codes.length; i++) if (states.codes[i] === want) n += 1;
    parts.push(`${n} ${props.partial === true ? "unknown" : "idle"}`);
  }
  return parts.join(", ");
});

let controller: SceneController | null = null;
let colors: FabColors = DEFAULT_COLORS;
let colorsStale = true;
let dpr = 1;
let width = 0;
let height = 0;
let frameId = 0;
let bitmap: HTMLCanvasElement | null = null;
/** The last bitmap canvas, kept so a gesture reuses its pixel buffer instead of allocating a new one. */
let spare: HTMLCanvasElement | null = null;
function dropBitmap(): void {
  if (bitmap !== null) spare = bitmap;
  bitmap = null;
}
let bitmapView: View = { x: 0, y: 0, k: 1 };
const scheduler = new FrameScheduler(() => request(), BROWSER_TIMERS);
let resizeObserver: ResizeObserver | null = null;
let themeObserver: MutationObserver | null = null;
const stats: DrawStats = { level: "A", tileWidth: 0, tiles: 0, cables: 0, switches: 0 };

function request(): void {
  if (frameId !== 0 || typeof requestAnimationFrame !== "function") return;
  frameId = requestAnimationFrame((now) => frame(now));
}

function frame(now: number): void {
  frameId = 0;
  const more = controller !== null && controller.step(now);
  paint();
  if (more) request();
}

/** A hover previews a path unless it is on what is pinned already: that stays in the pin colour. */
function previewing(ctl: SceneController): boolean {
  return ctl.hover !== null && !(ctl.pinned !== null && sameSceneTarget(ctl.hover, ctl.pinned));
}

/** The lit path to draw and the colour to draw it in: hover previews, a pin or the selection holds. */
function focusNow(ctl: SceneController): { lit: SceneLit | null; color: string } {
  const b = bundle.value as SceneBundle;
  const index = props.input.index;
  const hover = ctl.hover;
  if (hover !== null && previewing(ctl)) {
    return { lit: focusOfTarget(b.scene, b.geo, index, hover), color: colors.hover };
  }
  const pinned = ctl.pinned;
  if (pinned !== null) {
    return { lit: focusOfTarget(b.scene, b.geo, index, pinned), color: colors.select };
  }
  return { lit: focusOfSelection(b.scene, b.geo, props.selection), color: colors.select };
}

function drawInput(ctl: SceneController): SceneDrawInput {
  const b = bundle.value as SceneBundle;
  const focus = focusNow(ctl);
  return {
    scene: b.scene,
    layout: b.layout,
    geo: b.geo,
    colors,
    states: drawn.value,
    selection: props.selection,
    lit: focus.lit,
    litColor: focus.color,
    overlays: [],
  };
}

function paint(): void {
  const el = canvas.value;
  const ctl = controller;
  if (el === null || ctl === null || width === 0 || bundle.value === null) return;
  const ctx = el.getContext("2d");
  if (ctx === null) return;
  if (colorsStale && root.value !== null) {
    const style = getComputedStyle(root.value);
    colors = readColors((name) => style.getPropertyValue(name));
    colorsStale = false;
  }
  const view = ctl.view;
  const place =
    bitmap !== null
      ? bitmapPlacement(bitmapView, bitmap.width / dpr, bitmap.height / dpr, view)
      : null;
  const action = scheduler.next(bitmap !== null, place !== null && covers(place, width, height));
  if (action === "idle") return;
  if (action === "crisp") {
    dropBitmap();
    const input = drawInput(ctl);
    drawScene(ctx, input, view, width, height, dpr, stats);
    drawTop(ctx, {
      input,
      view,
      width,
      height,
      dpr,
      hover: ctl.hover,
      pinned: ctl.pinned,
      box: ctl.box,
    });
    report(ctl, input.lit);
    return;
  }
  if (action === "rebuild") {
    const ov = overscanView(view, width, height);
    if (bitmap === null) bitmap = spare ?? document.createElement("canvas");
    // Setting a canvas size reallocates its pixels, which a software raster pays for: only on a change.
    const bw = Math.max(1, Math.round(ov.w * dpr));
    const bh = Math.max(1, Math.round(ov.h * dpr));
    if (bitmap.width !== bw) bitmap.width = bw;
    if (bitmap.height !== bh) bitmap.height = bh;
    const bctx = bitmap.getContext("2d");
    if (bctx === null) return;
    drawScene(bctx, drawInput(ctl), ov.view, ov.w, ov.h, dpr, stats);
    bitmapView = ov.view;
    scheduler.bitmapDrawn();
  }
  if (bitmap === null) return;
  // The bitmap, moved and stretched to the view: all the work a frame of a gesture does.
  const p = bitmapPlacement(bitmapView, bitmap.width / dpr, bitmap.height / dpr, view);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.globalAlpha = 1;
  ctx.fillStyle = colors.bg;
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0, bitmap.width, bitmap.height, p.dx, p.dy, p.dw, p.dh);
  reportPath(ctl);
}

function report(ctl: SceneController, lit: SceneLit | null): void {
  if (level.value !== stats.level) level.value = stats.level;
  const w = Math.round(stats.tileWidth);
  if (tileWidth.value !== w) tileWidth.value = w;
  const n = lit?.switches ?? 0;
  if (litSwitches.value !== n) litSwitches.value = n;
  const kind =
    lit === null ? "" : previewing(ctl) ? "hover" : ctl.pinned !== null ? "pinned" : "selection";
  if (litKind.value !== kind) litKind.value = kind;
  reportPath(ctl);
}

let pathKey = "";
function reportPath(ctl: SceneController): void {
  const b = bundle.value;
  if (b === null) return;
  const path = sceneZoomPath(props.input.index, b, ctl.view, ctl.width, ctl.height);
  const key = path.map((c) => c.group).join(",");
  if (key === pathKey) return;
  pathKey = key;
  emit("zoom-path", path);
}

function build(): void {
  pathKey = "";
  emit("zoom-path", []);
  const b = bundle.value;
  if (b === null) return;
  controller = new SceneController(
    { scene: b.scene, layout: b.layout, geo: b.geo },
    props.input.index,
    props.selection,
    {
      invalidate: () => {
        scheduler.invalidate();
        request();
      },
      gesture: () => scheduler.gesture(),
      select(change) {
        tick.value += 1;
        announcement.value = `${countOf(change.selected, "node")} selected`;
        emit("select", change);
      },
      hover(target) {
        hoverTarget.value = target;
        emit(
          "hover",
          target !== null &&
            (target.kind === "node" || target.kind === "leaf" || target.kind === "group")
            ? target
            : null,
        );
      },
      openNode: (node) => emit("open-node", node),
    },
    prefersReducedMotion,
  );
  hoverTarget.value = null;
  dropBitmap();
  if (width > 0) controller.setSize(width, height);
  scheduler.invalidate();
  paint();
  request();
}

function measure(): void {
  const el = canvas.value;
  if (el === null) return;
  dpr = (typeof devicePixelRatio === "number" && devicePixelRatio) || 1;
  width = el.clientWidth;
  height = el.clientHeight;
  el.width = Math.max(1, Math.round(width * dpr));
  el.height = Math.max(1, Math.round(height * dpr));
  size.value = { w: width, h: height };
  dropBitmap();
  controller?.setSize(width, height);
  scheduler.invalidate();
  paint();
  request();
}

function pointerOf(event: PointerEvent | MouseEvent) {
  const rect = canvas.value?.getBoundingClientRect();
  return {
    x: event.clientX - (rect?.left ?? 0),
    y: event.clientY - (rect?.top ?? 0),
    id: "pointerId" in event ? event.pointerId : 1,
    button: event.button,
    shift: event.shiftKey,
    alt: event.altKey,
    ctrl: event.ctrlKey || event.metaKey,
  };
}

function onPointerDown(event: PointerEvent) {
  canvas.value?.focus({ preventScroll: true });
  canvas.value?.setPointerCapture?.(event.pointerId);
  controller?.pointerDown(pointerOf(event));
}
function onPointerMove(event: PointerEvent) {
  const p = pointerOf(event);
  pointer.value = { x: p.x, y: p.y };
  controller?.pointerMove(p);
}
function onPointerUp(event: PointerEvent) {
  controller?.pointerUp(pointerOf(event));
}
function onPointerCancel(event: PointerEvent) {
  controller?.pointerCancel(pointerOf(event));
}
function onWheel(event: WheelEvent) {
  event.preventDefault();
  controller?.wheel(pointerOf(event), event.deltaY, event.deltaMode);
}
function onLeave() {
  controller?.pointerLeave();
}
function onDoubleClick(event: MouseEvent) {
  controller?.doubleClick(pointerOf(event));
}
function zoomBy(factor: number) {
  controller?.zoomBy(factor);
}
function fit() {
  controller?.fit();
}
function toggleGroup(group: number) {
  controller?.toggleGroup(group);
}
function zoomToGroup(group: number) {
  controller?.zoomToGroup(group);
}
function onKeyDown(event: KeyboardEvent) {
  const used = controller?.key({
    key: event.key,
    ctrl: event.ctrlKey || event.metaKey,
    shift: event.shiftKey,
    alt: event.altKey,
  });
  if (used) event.preventDefault();
}

const card = computed(() => {
  void stamp.value;
  const target = hoverTarget.value;
  const b = bundle.value;
  if (target === null || b === null) return null;
  const base = describeSceneTarget(b.scene, b.geo, props.states, props.selection, target);
  const extra =
    props.cardExtra && (target.kind === "node" || target.kind === "leaf" || target.kind === "group")
      ? props.cardExtra(target)
      : [];
  return extra.length > 0 ? { ...base, rows: [...extra, ...base.rows] } : base;
});

const cardPos = computed(() => {
  const { x, y } = pointer.value;
  const left = x + 16 + 300 > size.value.w ? Math.max(4, x - 16 - 300) : x + 16;
  // The card's height is estimated from its rows (a long value wraps onto a second line).
  const rows = card.value?.rows ?? [];
  const lines = rows.reduce((n, r) => n + (r.value.length > 26 ? 2 : 1), 0);
  const h = 50 + lines * 18 + (card.value?.hosts ? 20 : 0);
  const top = Math.max(4, Math.min(y + 16, size.value.h - h - 4));
  return { left, top };
});

const totals = computed(() =>
  props.states === null ? null : stateCounts(props.states, props.match ?? null),
);
const keyKinds = computed(() => {
  void stamp.value;
  const b = bundle.value;
  if (b === null) return [];
  const kinds = ["node"];
  if (b.scene.cables.n > 0) kinds.push("uplink");
  if (b.scene.hasCore) kinds.push("core");
  if (b.scene.hasMid) kinds.push("spine");
  if (props.input.index.physical != null && (props.selection?.count() ?? 0) > 0) kinds.push("lit");
  return kinds;
});
const tag = computed(() => networkTag(props.input.index));

onMounted(() => {
  build();
  measure();
  if (typeof ResizeObserver !== "undefined" && root.value !== null) {
    resizeObserver = new ResizeObserver(() => measure());
    resizeObserver.observe(root.value);
  }
  if (typeof MutationObserver !== "undefined") {
    themeObserver = new MutationObserver(() => {
      colorsStale = true;
      dropBitmap();
      scheduler.invalidate();
      request();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
  }
});

onBeforeUnmount(() => {
  if (frameId !== 0 && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frameId);
  frameId = 0;
  scheduler.stop();
  resizeObserver?.disconnect();
  themeObserver?.disconnect();
  controller = null;
});

watch(bundle, () => {
  if (canvas.value !== null) build();
});
watch(
  () => props.selection,
  (selection) => {
    if (controller) controller.selection = selection;
    scheduler.invalidate();
    request();
  },
);
watch(
  () => [props.states, props.version, props.match, tick.value],
  () => {
    dropBitmap();
    scheduler.invalidate();
    request();
  },
);

/** Where a node's tile is on the stage now, for the sheet that opens over it. */
function nodeBoxOf(node: number): ZoomBox | null {
  const b = bundle.value;
  const ctl = controller;
  if (b === null || ctl === null) return null;
  const n = b.geo.nodeOfHost[node];
  if (n < 0) return null;
  const { view } = ctl;
  return {
    x: b.layout.nodes.x[n] * view.k + view.x,
    y: b.layout.nodes.y[n] * view.k + view.y,
    w: TILE_W * view.k,
    h: TILE_H * view.k,
  };
}

// The node's interior is a sheet over the map (the camera flight into the canvas is step Q5): there
// is no flight, so these answer "did not fly" and the sheet grows from the tile.
function flyToNode(): ZoomBox | null {
  return null;
}
function arrivedBox(): ZoomBox | null {
  return null;
}
function flyBack(): boolean {
  return false;
}
function forgetFlight(): void {}

defineExpose({
  fit,
  toggleGroup,
  zoomToGroup,
  nodeBox: nodeBoxOf,
  flyToNode,
  arrivedBox,
  flyBack,
  forgetFlight,
});
</script>

<template>
  <div class="fabric-map">
    <div
      ref="root"
      class="fm-stage"
      data-testid="scene-map"
      :data-level="level"
      :data-tile-width="tileWidth"
      :data-lit="litSwitches"
      :data-lit-kind="litKind"
    >
      <canvas
        ref="canvas"
        class="fm-canvas"
        role="img"
        tabindex="0"
        :aria-label="summary"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerCancel"
        @pointerleave="onLeave"
        @dblclick="onDoubleClick"
        @wheel="onWheel"
        @keydown="onKeyDown"
      ></canvas>

      <div class="fm-tools">
        <button type="button" aria-label="Zoom in" title="Zoom in (+)" @click="zoomBy(1.5)">
          +
        </button>
        <button type="button" aria-label="Zoom out" title="Zoom out (-)" @click="zoomBy(1 / 1.5)">
          &minus;
        </button>
        <button type="button" title="Fit the whole map (0)" @click="fit">Fit</button>
      </div>

      <p v-if="tag" class="fm-tag" data-testid="network-tag">{{ tag }}</p>

      <FabricHoverCard v-if="card" :card="card" :left="cardPos.left" :top="cardPos.top" />
    </div>

    <FabricKey
      :counts="totals"
      :kinds="keyKinds"
      :mode="mode ?? 'state'"
      :source="source ?? 'none'"
      :physical="input.index.physical != null"
    />

    <div class="fm-sr" aria-live="polite">{{ announcement }}</div>
  </div>
</template>

<style scoped>
.fabric-map {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 320px;
  overflow: hidden;
  background: var(--bg);
}
.fm-stage {
  position: relative;
  flex: 1 1 0;
  min-height: 0;
}
.fm-canvas {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
  cursor: grab;
  touch-action: none;
}
.fm-canvas:active {
  cursor: grabbing;
}
.fm-canvas:focus-visible {
  outline: 2px solid var(--fab-select);
  outline-offset: -2px;
}
.fm-tools {
  position: absolute;
  top: 10px;
  right: 10px;
  display: flex;
  border: 1px solid var(--border);
  border-radius: 4px;
  overflow: hidden;
  background: var(--bg1);
}
.fm-tools button {
  min-width: 30px;
  height: 28px;
  padding: 0 10px;
  font: var(--t-sm) var(--mono);
  color: var(--text2);
  background: none;
  border: 0;
  border-right: 1px solid var(--border);
  cursor: pointer;
}
.fm-tools button:last-child {
  border-right: 0;
}
.fm-tools button:hover {
  color: var(--text);
  background: var(--bg2);
}
.fm-tag {
  position: absolute;
  left: 12px;
  bottom: 10px;
  margin: 0;
  padding: 3px 8px;
  font: var(--t-sm) var(--mono);
  color: var(--text2);
  background: var(--bg1);
  border: 1px solid var(--border);
  border-radius: 4px;
  pointer-events: none;
}
.fm-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
}
</style>
