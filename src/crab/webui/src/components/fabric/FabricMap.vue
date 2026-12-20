<script setup lang="ts">
// The fabric map: a cluster's switches and nodes on a 2D canvas, with pan, zoom, levels of
// detail, hover cards and selection on the shared node bitset. The canvas shows the picture; the
// group list is its keyboard and screen reader twin. All behaviour lives in `FabricMapController`
// (lib/fabricMapController.ts) and all drawing in `drawFabric` (lib/fabricDraw.ts); this component wires
// DOM events to the one and the canvas to the other.
//
// `input` must be a stable object: the layout is rebuilt when it changes, which costs a few
// hundred milliseconds at 50 000 nodes.
import { computed, markRaw, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import FabricGroupList from "@/components/fabric/FabricGroupList.vue";
import FabricHoverCard from "@/components/fabric/FabricHoverCard.vue";
import {
  DEFAULT_COLORS,
  STATE_GLYPHS,
  cableKinds,
  drawFabric,
  readColors,
  type CableLoad,
  type FabColors,
  type Overlay,
} from "@/lib/fabricDraw";
import { BUCKET_COUNT, STATE_ORDER, type AppliedStates } from "@/lib/fabricIndex";
import { layoutFabric, type LayoutInput, type Lod } from "@/lib/fabricLayout";
import {
  FabricMapController,
  type PointerInput,
  type SelectionChange,
} from "@/lib/fabricMapController";
import { describeTarget, mapSummary, stateName } from "@/lib/fabricMapCard";
import type { HoverTarget } from "@/lib/fabricMapHit";
import type { NodeSelection } from "@/lib/selection";

const props = defineProps<{
  input: LayoutInput;
  states: AppliedStates | null;
  selection: NodeSelection | null;
  /** Bumps whenever the states or the selection change; the arrays and the bitset are not reactive. */
  version?: number;
  /** Job colours and outlines per node; drawn when given. */
  overlay?: Overlay | null;
  /** Load and dashed flag per cable; drawn when given. */
  cableLoad?: CableLoad | null;
}>();
const emit = defineEmits<{
  select: [change: SelectionChange];
  hover: [target: HoverTarget | null];
  "open-node": [index: number];
}>();

const root = ref<HTMLElement | null>(null);
const canvas = ref<HTMLCanvasElement | null>(null);
const showGroups = ref(false);
const hoverTarget = shallowRef<HoverTarget | null>(null);
const pointer = ref({ x: 0, y: 0 });
const lod = ref<Lod>("machine");
const size = ref({ w: 0, h: 0 });
// Counts our own selection changes, so the card and the list follow even if the parent is slow.
const tick = ref(0);
const announcement = ref("");

const layout = computed(() => markRaw(layoutFabric(props.input)));
const summary = computed(() => mapSummary(props.input.index, layout.value, props.states));
const stamp = computed(() => tick.value + (props.version ?? 0));

let controller: FabricMapController | null = null;
let colors: FabColors = DEFAULT_COLORS;
let colorsStale = true;
let frameId = 0;
let dpr = 1;
let resizeObserver: ResizeObserver | null = null;
let themeObserver: MutationObserver | null = null;

function reducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function requestFrame() {
  if (frameId !== 0 || typeof requestAnimationFrame !== "function") return;
  frameId = requestAnimationFrame(frame);
}

function frame(now: number) {
  frameId = 0;
  const more = controller !== null && controller.step(now);
  draw();
  if (more) requestFrame();
}

function draw() {
  const el = canvas.value;
  const ctl = controller;
  if (el === null || ctl === null || size.value.w === 0) return;
  const ctx = el.getContext("2d");
  if (ctx === null) return;
  if (colorsStale && root.value) {
    const style = getComputedStyle(root.value);
    colors = readColors((name) => style.getPropertyValue(name));
    colorsStale = false;
  }
  drawFabric(ctx, {
    layout: layout.value,
    index: props.input.index,
    view: ctl.view,
    width: size.value.w,
    height: size.value.h,
    dpr,
    colors,
    states: props.states,
    selection: props.selection,
    hover: ctl.hover,
    overlay: props.overlay ?? null,
    cableLoad: props.cableLoad ?? null,
    box: ctl.box,
  });
  if (ctl.lod !== lod.value) lod.value = ctl.lod;
}

function build() {
  controller = new FabricMapController(
    layout.value,
    props.input.index,
    props.selection,
    {
      invalidate: requestFrame,
      select(change) {
        tick.value += 1;
        announcement.value = `${change.selected} nodes selected`;
        emit("select", change);
      },
      hover(target) {
        hoverTarget.value = target;
        emit("hover", target);
      },
      openNode: (node) => emit("open-node", node),
    },
    reducedMotion,
  );
  hoverTarget.value = null;
  if (size.value.w > 0) controller.setSize(size.value.w, size.value.h);
  lod.value = controller.lod;
  // Paint now: the first picture must not wait for a frame callback (a browser may hold the first
  // one back for a second), and a new layout should replace the old picture at once.
  draw();
  requestFrame();
}

function measure() {
  const el = canvas.value;
  if (el === null) return;
  dpr = (typeof devicePixelRatio === "number" && devicePixelRatio) || 1;
  const w = el.clientWidth;
  const h = el.clientHeight;
  size.value = { w, h };
  el.width = Math.max(1, Math.round(w * dpr));
  el.height = Math.max(1, Math.round(h * dpr));
  controller?.setSize(w, h);
  // Setting the canvas size cleared it: paint again in the same task so a resize never shows a blank.
  draw();
  requestFrame();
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
  return describeTarget(props.input.index, layout.value, props.states, props.selection, target);
});

const cardPos = computed(() => {
  const { x, y } = pointer.value;
  const left = x + 16 + 300 > size.value.w ? Math.max(4, x - 16 - 300) : x + 16;
  const top = y + 16 + 220 > size.value.h ? Math.max(4, y - 16 - 180) : y + 16;
  return { left, top };
});

/** Nodes per state over the whole fabric, for the key. */
const totals = computed(() => {
  const counts = new Array<number>(BUCKET_COUNT).fill(0);
  const states = props.states;
  if (states === null) return counts;
  void props.version;
  for (let i = 0; i < states.codes.length; i++) counts[states.codes[i]] += 1;
  return counts;
});

const KIND_LABEL: Record<string, string> = {
  node: "node cable",
  uplink: "switch uplink",
  local: "local link",
  global: "global link",
  torus: "torus link",
};
const keyKinds = computed(() => cableKinds(layout.value, props.input.index, lod.value));
const stateNames: string[] = [...STATE_ORDER, "unknown"];

onMounted(() => {
  build();
  measure();
  if (typeof ResizeObserver !== "undefined" && root.value) {
    resizeObserver = new ResizeObserver(measure);
    resizeObserver.observe(root.value);
  }
  if (typeof MutationObserver !== "undefined") {
    themeObserver = new MutationObserver(() => {
      colorsStale = true;
      requestFrame();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
  }
});

onBeforeUnmount(() => {
  if (frameId !== 0 && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frameId);
  resizeObserver?.disconnect();
  themeObserver?.disconnect();
  controller = null;
});

watch(layout, () => {
  if (canvas.value !== null) build();
});
watch(
  () => props.selection,
  (selection) => {
    if (controller) controller.selection = selection;
    requestFrame();
  },
);
watch(
  () => [props.states, props.version, props.overlay, props.cableLoad, tick.value],
  requestFrame,
);

defineExpose({
  fit,
  zoomToGroup,
});
</script>

<template>
  <div ref="root" class="fabric-map">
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
      <button type="button" aria-label="Zoom in" title="Zoom in (+)" @click="zoomBy(1.5)">+</button>
      <button type="button" aria-label="Zoom out" title="Zoom out (-)" @click="zoomBy(1 / 1.5)">
        &minus;
      </button>
      <button type="button" title="Fit the whole map (0)" @click="fit">Fit</button>
      <button type="button" :aria-pressed="showGroups" @click="showGroups = !showGroups">
        Groups
      </button>
    </div>

    <div v-if="showGroups" class="fm-groups">
      <FabricGroupList
        :index="input.index"
        :states="states"
        :selection="selection"
        :version="stamp"
        @toggle="toggleGroup"
        @zoom="zoomToGroup"
      />
    </div>

    <div class="fm-key" aria-hidden="true">
      <template v-if="states">
        <div v-for="(n, b) in totals" v-show="n > 0" :key="b" class="fk-state">
          <i class="fk-sw" :style="{ background: `var(--fab-${stateNames[b]})` }">
            <b>{{ STATE_GLYPHS[b] }}</b>
          </i>
          <span>{{ stateName(b) }}</span>
          <span class="fk-n">{{ n.toLocaleString("en-US") }}</span>
        </div>
      </template>
      <div v-else class="fk-note">No live node state</div>
      <div v-if="keyKinds.length" class="fk-cables">
        <span v-for="kind in keyKinds" :key="kind" class="fk-cable">
          <s :class="`k-${kind}`"></s>{{ KIND_LABEL[kind] }}
        </span>
      </div>
    </div>

    <FabricHoverCard v-if="card" :card="card" :left="cardPos.left" :top="cardPos.top" />

    <div class="fm-sr" aria-live="polite">{{ announcement }}</div>
  </div>
</template>

<style scoped>
.fabric-map {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 320px;
  overflow: hidden;
  background: var(--bg);
}
.fm-canvas {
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
.fm-tools button:hover,
.fm-tools button[aria-pressed="true"] {
  color: var(--text);
  background: var(--bg2);
}
.fm-groups {
  position: absolute;
  top: 46px;
  right: 10px;
  width: 340px;
  max-height: calc(100% - 140px);
  display: flex;
  flex-direction: column;
}
.fm-key {
  position: absolute;
  left: 12px;
  bottom: 12px;
  padding: 8px 10px;
  background: var(--bg1);
  border: 1px solid var(--border);
  border-radius: 4px;
  font: var(--t-sm) var(--mono);
  color: var(--text2);
  pointer-events: none;
}
.fk-state {
  display: grid;
  grid-template-columns: 12px 78px auto;
  align-items: center;
  gap: 0 8px;
  line-height: 19px;
}
.fk-sw {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 12px;
  height: 12px;
  border-radius: 2px;
}
.fk-sw b {
  font-size: 9px;
  font-weight: 400;
  line-height: 1;
  color: var(--fab-ink);
}
.fk-n {
  text-align: right;
  color: var(--text3);
}
.fk-note {
  color: var(--text3);
}
.fk-cables {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  margin-top: 7px;
  padding-top: 7px;
  border-top: 1px solid var(--border);
  color: var(--text3);
}
.fk-cable {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.fk-cable s {
  display: block;
  width: 22px;
  height: 0;
  border-top: 1px solid var(--fab-cable);
}
.fk-cable s.k-uplink {
  border-top: 3px solid var(--fab-uplink);
}
.fk-cable s.k-local {
  border-top: 1px solid var(--fab-local);
}
.fk-cable s.k-global {
  border-top: 2px solid var(--fab-global);
}
.fk-cable s.k-torus {
  border-top: 1px solid var(--fab-torus);
}
.fm-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
}
</style>
