<script setup lang="ts">
// The fabric map: a cluster's switches and nodes on a 2D canvas, with pan, zoom, levels of
// detail, hover cards and selection on the shared node bitset. The canvas shows the picture; the
// group list (`FabricGroupList`, which the page puts beside the map) is its keyboard and screen
// reader twin and drives the map through `toggleGroup` and `zoomToGroup`. All behaviour lives in
// `FabricMapController` (lib/fabricMapController.ts), all drawing in `drawFabric`
// (lib/fabricDraw.ts) and the frame loop in `MapCanvas` (lib/fabricMapCanvas.ts); this component
// wires DOM events to the first, the canvas to the other two.
//
// `input` must be a stable object: the layout is rebuilt when it changes, which costs a few
// hundred milliseconds at 50 000 nodes.
import { countOf } from "@/lib/plural";
import { computed, markRaw, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import FabricHoverCard from "@/components/fabric/FabricHoverCard.vue";
import FabricKey from "@/components/fabric/FabricKey.vue";
import { cableKinds, type CableLoad, type DrawFrame, type Overlay } from "@/lib/fabricDraw";
import { FrameLayers, staticKey } from "@/lib/fabricLayers";
import { stubDistance2, stubIn } from "@/lib/fabricDrawTraffic";
import { dimStates, stateCounts, type FabricMode } from "@/lib/fabricFacets";
import type { AppliedStates } from "@/lib/fabricIndex";
import { layoutFabric, type FabricLayout, type LayoutInput, type Lod } from "@/lib/fabricLayout";
import { MapCanvas, prefersReducedMotion } from "@/lib/fabricMapCanvas";
import {
  FabricMapController,
  type PointerInput,
  type SelectionChange,
} from "@/lib/fabricMapController";
import { describeTarget, mapSummary, type CardRow } from "@/lib/fabricMapCard";
import type { HoverTarget } from "@/lib/fabricMapHit";
import { layoutHint } from "@/lib/fabricNames";
import { networkTag } from "@/lib/fabricPhysical";
import { FLY_MS, nodeBox, nodeCamera, type ZoomBox } from "@/lib/fabricNodeZoom";
import type { View } from "@/lib/fabricMapView";
import { zoomPath, type ZoomCrumb } from "@/lib/fabricZoomPath";
import { buildHighlight } from "@/lib/jobOverlay";
import type { NodeSelection } from "@/lib/selection";
import type { TrafficSource } from "@/lib/trafficMeasured";

const props = defineProps<{
  input: LayoutInput;
  states: AppliedStates | null;
  selection: NodeSelection | null;
  /** Bumps whenever the states or the selection change; the arrays and the bitset are not reactive. */
  version?: number;
  /** Job colours and outlines per node; drawn when given. */
  overlay?: Overlay | null;
  /** Nodes to light up (a job's): the rest of the map is dimmed and the job's parts are joined. */
  lit?: ArrayLike<number> | null;
  /** Extra rows for the hover card of a target, such as the job on a node. */
  cardExtra?: ((target: HoverTarget) => CardRow[]) | null;
  /** Load and dashed flag per cable; drawn when given. */
  cableLoad?: CableLoad | null;
  /** The layout of `input`, when the page already built it (it must be the same input). */
  layout?: FabricLayout | null;
  /** The page's mode, for the key; and in Traffic mode where the cable numbers come from. */
  mode?: FabricMode;
  source?: TrafficSource;
  /** The nodes that pass the page's facets (1 = matches); the others are dimmed. Null: all match. */
  match?: Uint8Array | null;
  /** The states cover only some nodes (a site that hides the rest): the summary counts unknown, not idle. */
  partial?: boolean;
}>();
const emit = defineEmits<{
  select: [change: SelectionChange];
  hover: [target: HoverTarget | null];
  "open-node": [index: number];
  /** The groups the view is zoomed into, outermost first; empty in the fit view. */
  "zoom-path": [path: ZoomCrumb[]];
}>();

const root = ref<HTMLElement | null>(null);
const canvas = ref<HTMLCanvasElement | null>(null);
const hoverTarget = shallowRef<HoverTarget | null>(null);
const pointer = ref({ x: 0, y: 0 });
const lod = ref<Lod>("machine");
const size = ref({ w: 0, h: 0 });
// Counts our own selection changes, so the card follows even if the parent is slow.
const tick = ref(0);
const announcement = ref("");
// The zoom scale in half steps: the key lists the glyphs and bundles only while they are drawn.
const scaleStep = ref(0);

const layout = computed(() => props.layout ?? markRaw(layoutFabric(props.input)));
const summary = computed(() =>
  mapSummary(props.input.index, layout.value, props.states, props.partial === true),
);
const stamp = computed(() => tick.value + (props.version ?? 0));
/** The states as drawn: nodes the facets hide turn into "no state". The card still says the truth. */
const drawn = computed<AppliedStates | null>(() => {
  return props.states !== null && props.match
    ? dimStates(props.input.index, props.states, props.match)
    : props.states;
});

/** The overlay as drawn: the page's job overlay plus the lit job, built against this layout. */
const drawnOverlay = computed<Overlay | null>(() => {
  const overlay = props.overlay ?? null;
  if (overlay === null) return null;
  const lit = props.lit ?? null;
  if (lit === null || lit.length === 0) return overlay;
  return { ...overlay, highlight: buildHighlight(props.input.index, layout.value, lit) };
});

let controller: FabricMapController | null = null;
const layers = new FrameLayers();

const painter = new MapCanvas({
  canvas: () => canvas.value,
  root: () => root.value,
  controller: () => controller,
  paint({ ctx, controller: ctl, width, height, dpr, colors }) {
    const frame: DrawFrame = {
      layout: layout.value,
      index: props.input.index,
      view: ctl.view,
      width,
      height,
      dpr,
      colors,
      states: drawn.value,
      selection: props.selection,
      hover: ctl.hover,
      overlay: drawnOverlay.value,
      cableLoad: props.cableLoad ?? null,
      box: ctl.box,
    };
    // The picture that does not follow the pointer is kept between frames; see fabricLayers.ts.
    layers.paint(ctx, frame, staticKey(frame, stamp.value));
    reportPath(ctl);
    const step = Math.round(ctl.view.k * 2) / 2;
    if (step !== scaleStep.value) scaleStep.value = step;
  },
  resized: (w, h) => (size.value = { w, h }),
  lodChanged: (next) => (lod.value = next),
});

/** Tell the page which groups the view is zoomed into, when that changes (it names them in its header). */
let pathKey = "";
function reportPath(ctl: FabricMapController) {
  const path = zoomPath(
    props.input.index,
    layout.value,
    layoutHint(layout.value),
    ctl.view,
    ctl.width,
    ctl.height,
  );
  const key = path.map((c) => c.group).join(",");
  if (key === pathKey) return;
  pathKey = key;
  emit("zoom-path", path);
}

function build() {
  pathKey = "";
  emit("zoom-path", []);
  controller = new FabricMapController(
    layout.value,
    props.input.index,
    props.selection,
    {
      invalidate: () => painter.request(),
      select(change) {
        tick.value += 1;
        announcement.value = `${countOf(change.selected, "node")} selected`;
        emit("select", change);
      },
      hover(target) {
        const shown = hiddenRail(target) ? null : target;
        hoverTarget.value = shown;
        emit("hover", shown);
      },
      openNode: (node) => emit("open-node", node),
    },
    prefersReducedMotion,
  );
  hoverTarget.value = null;
  if (painter.width > 0) controller.setSize(painter.width, painter.height);
  lod.value = controller.lod;
  painter.reset();
  // Paint now: the first picture must not wait for a frame callback (a browser may hold the first
  // one back for a second), and a new layout should replace the old picture at once.
  painter.draw();
  painter.request();
}

/**
 * An uplink drawn as a stub still hits all along its long path, which is not on screen: a pointer
 * over the empty place where the rail would be is not on the cable.
 */
function hiddenRail(target: HoverTarget | null): boolean {
  if (target === null || target.kind !== "cable" || !props.cableLoad || controller === null) {
    return false;
  }
  const cable = layout.value.cables[target.cable];
  const { view } = controller;
  const k = view.k;
  const stub = stubIn(
    cable,
    k,
    -view.x / k,
    -view.y / k,
    (size.value.w - view.x) / k,
    (size.value.h - view.y) / k,
  );
  if (stub === null) return false;
  const x = (pointer.value.x - view.x) / k;
  const y = (pointer.value.y - view.y) / k;
  const tol = 6 / k;
  return stubDistance2(stub, x, y) > tol * tol;
}

function pointerOf(event: PointerEvent | MouseEvent): PointerInput {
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
  if (target === null) return null;
  const base = describeTarget(
    props.input.index,
    layout.value,
    props.states,
    props.selection,
    target,
  );
  const extra = props.cardExtra ? props.cardExtra(target) : [];
  return extra.length > 0 ? { ...base, rows: [...extra, ...base.rows] } : base;
});

const cardPos = computed(() => {
  const { x, y } = pointer.value;
  const left = x + 16 + 300 > size.value.w ? Math.max(4, x - 16 - 300) : x + 16;
  const top = y + 16 + 220 > size.value.h ? Math.max(4, y - 16 - 180) : y + 16;
  return { left, top };
});

/** Nodes per state over the nodes that pass the facets, for the key. */
const totals = computed(() => {
  return props.states === null ? null : stateCounts(props.states, props.match ?? null);
});
const keyKinds = computed(() => {
  void stamp.value;
  const kinds = cableKinds(
    layout.value,
    props.input.index,
    lod.value,
    scaleStep.value || undefined,
  );
  // With nodes selected on a documented network the lit links say what they are.
  const lit = props.input.index.physical != null && (props.selection?.count() ?? 0) > 0;
  return lit && props.cableLoad == null ? [...kinds, "lit"] : kinds;
});
const tag = computed(() => networkTag(props.input.index));

onMounted(() => {
  build();
  painter.measure();
  painter.start();
});

onBeforeUnmount(() => {
  painter.stop();
  controller = null;
});

watch(layout, () => {
  if (canvas.value !== null) build();
});
watch(
  () => props.selection,
  (selection) => {
    if (controller) controller.selection = selection;
    painter.request();
  },
);
watch(
  () => [props.states, props.version, drawnOverlay.value, props.cableLoad, props.match, tick.value],
  () => painter.request(),
);

/** Where a node's tile (with its leaf bar) is on the stage now, for the move into its interior. */
function nodeBoxOf(node: number): ZoomBox | null {
  if (controller === null) return null;
  return nodeBox(layout.value, props.input.index, controller.view, size.value, node);
}

// The camera move into a node: the map's own view flies to the node's tile and comes back when the
// interior closes. `returnView` is where the map was before it flew.
let returnView: View | null = null;
let returnNode = -1;

/** The world point at the middle of the stage under a view: where the camera is aimed. */
function aimOf(view: View, w: number, h: number): { x: number; y: number } {
  return { x: (w / 2 - view.x) / view.k, y: (h / 2 - view.y) / view.k };
}

/**
 * Start the camera flying to the tile of a node, and say where the tile will be when it arrives
 * (the box the interior fades in over). Null, and nothing moves, when the node has no place, the
 * view is already about as close as the flight would get (a zoom that reached the node by the
 * wheel), or a flight is already out.
 */
function flyToNode(node: number): ZoomBox | null {
  const ctl = controller;
  if (ctl === null || returnView !== null) return null;
  const area = size.value;
  const cam = nodeCamera(layout.value, area, node);
  if (cam === null || ctl.view.k >= cam.view.k * 0.8) return null;
  returnView = { ...ctl.view };
  returnNode = node;
  ctl.flyTo(cam.view, FLY_MS, aimOf(cam.view, area.w, area.h));
  return cam.box;
}

/** Where the node's tile is once the camera has flown to it, or null when it did not fly. */
function arrivedBox(node: number): ZoomBox | null {
  if (controller === null || returnView === null || returnNode !== node) return null;
  return nodeCamera(layout.value, size.value, node)?.box ?? null;
}

/**
 * Fly the camera back to where it was before it flew into a node, in `ms` (0 cuts back at once).
 * False when it never flew.
 */
function flyBack(ms: number = FLY_MS): boolean {
  const ctl = controller;
  if (ctl === null || returnView === null) return false;
  const target = returnView;
  returnView = null;
  const area = size.value;
  const cam = nodeCamera(layout.value, area, returnNode);
  const anchor = cam !== null ? aimOf(cam.view, area.w, area.h) : aimOf(target, area.w, area.h);
  ctl.flyTo(target, ms, anchor);
  return true;
}

/** Forget the flight without moving (the page took the camera elsewhere). */
function forgetFlight() {
  returnView = null;
}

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
    <!-- The stage is the canvas's box. The key sits under it, so fit and zoom never run under it. -->
    <div ref="root" class="fm-stage">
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
/* Where the picture of the network comes from, in the stage's lower left corner. */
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
