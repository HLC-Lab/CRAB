<script setup lang="ts">
import { applyRanges } from "@/lib/fabricMapHit";
// The scene map: core switches, islands, leaves and node tiles on one WebGL canvas that pans and
// zooms from the whole machine down to the inside of a node, with hover cards, lit paths and
// selection on the shared node bitset. Same props, emits and exposed methods as `FabricMap.vue`.
// Behaviour is in `StageController`, the picture in `StagePainter`, joined by `StageMap`; this
// shell owns the DOM. The group list beside the map is its keyboard and screen reader twin.
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import FabricHoverCard from "@/components/fabric/FabricHoverCard.vue";
import FabricKey from "@/components/fabric/FabricKey.vue";
import { countOf } from "@/lib/plural";
import { readColors, type CableLoad, type FabColors, type Overlay } from "@/lib/fabricDrawColors";
import { dimStates, stateCounts, type FabricMode } from "@/lib/fabricFacets";
import { STATE_ORDER, UNKNOWN_BUCKET, type AppliedStates } from "@/lib/fabricIndex";
import type { FabricLayout, LayoutInput } from "@/lib/fabricLayout";
import { prefersReducedMotion } from "@/lib/fabricMapCanvas";
import type { CardRow, HoverCard } from "@/lib/fabricMapCard";
import type { HoverTarget } from "@/lib/fabricMapHit";
import { groupTitle, nounHint } from "@/lib/fabricNames";
import type { ZoomBox } from "@/lib/fabricNodeZoom";
import { networkTag, rateText } from "@/lib/fabricPhysical";
import { hardwareTitle } from "@/lib/fabricSceneGroups";
import { hasBoxCore, type Scene } from "@/lib/fabricSceneModel";
import type { ZoomCrumb } from "@/lib/fabricZoomPath";
import type { NodeSelection } from "@/lib/selection";
import type { TrafficSource } from "@/lib/trafficMeasured";
import { describeTarget } from "@/lib/stage/card";
import type { SelectionChange, StageTarget } from "@/lib/stage/controller";
import type { FaceJob } from "@/lib/stage/face";
import { coreName, switchName } from "@/lib/stage/mapLabels";
import { stageTheme } from "@/lib/stage/mapPaint";
import { StageMap, type MapData, type PartHover } from "@/lib/stage/mapView";
import { unitPlace } from "@/lib/stage/grid";
import { stageScene } from "@/lib/stage/use";
import { takePainter } from "@/lib/stage/warm";
import type { Rect } from "@/lib/stage/types";

/** A card never has more rows than this. */
const CARD_ROWS = 8;

const props = defineProps<{
  input: LayoutInput;
  states: AppliedStates | null;
  selection: NodeSelection | null;
  /** Bumps whenever the states or the selection change; the arrays and the bitset are not reactive. */
  version?: number;
  /** Job colours and outlines per node (Jobs mode, with the forecast marks). */
  overlay?: Overlay | null;
  /** Nodes to light up (a job's). */
  lit?: ArrayLike<number> | null;
  /** Extra rows for the hover card of a node, leaf or group. */
  cardExtra?: ((target: HoverTarget) => CardRow[]) | null;
  /** Load and dashed flag per old-layout cable; mapped to the scene's own wiring here. */
  cableLoad?: CableLoad | null;
  /** The old layout of `input`, for mapping traffic load to the scene. */
  layout?: FabricLayout | null;
  /** The scene of `input`, when the page already built it. */
  scene?: Scene | null;
  mode?: FabricMode;
  source?: TrafficSource;
  /** The nodes that pass the page's facets (1 = matches); the others are dimmed. Null: all match. */
  match?: Uint8Array | null;
  /** The states cover only some nodes: the summary counts unknown, not idle. */
  partial?: boolean;
  /** The remote whose node details fill the insides (no requests without it). */
  remote?: string | null;
  /** The job on a node, for the words on its tile. */
  jobFacts?: ((host: number) => FaceJob | null) | null;
  /** In Jobs mode: all the nodes of the job on a node. */
  jobNodes?: ((host: number) => ArrayLike<number> | null) | null;
}>();
const emit = defineEmits<{
  select: [change: SelectionChange];
  hover: [target: HoverTarget | null];
  "open-node": [index: number];
  "zoom-path": [path: ZoomCrumb[]];
  /** The name under the pointer, or "". */
  readout: [name: string];
  /** The tiles are wide enough to name a node's job (or no longer are): the page asks for them. */
  "wants-jobs": [wanted: boolean];
  /** The browser cannot draw the map: the page shows the group list. */
  "no-map": [];
}>();

/** A tile this wide, css px, says which job runs on it. */
const JOBS_FROM = 120;

const root = ref<HTMLElement | null>(null);
const host = ref<HTMLElement | null>(null);
const failed = ref(false);
const size = ref({ w: 0, h: 0 });
const hoverTarget = shallowRef<StageTarget | null>(null);
const hoverPart = shallowRef<PartHover | null>(null);
const hoverBox = shallowRef<Rect | null>(null);
const edges = shallowRef<{ sw: number; text: string; x: number; y: number }[]>([]);
/** What floats over the stage (tag, tools, key), css px of the stage. */
const floating = shallowRef<Rect[]>([]);
const internals = ref<"auto" | "on">("auto");
const announcement = ref("");
const tick = ref(0);
// What the picture shows, for the key and for the tests (`data-*` on the stage).
const level = ref("machine");
const tileWidth = ref(0);
const litSwitches = ref(0);
const litKind = ref("");

const scene = computed<Scene | null>(() => props.scene ?? stageScene(props.input));
const stamp = computed(() => tick.value + (props.version ?? 0));

let map: StageMap | null = null;
let canvas: HTMLCanvasElement | null = null;
let colors: FabColors;
/** The stage's place on the page, read on resize and scroll only. */
let origin = { x: 0, y: 0 };
/** The width over height of the stage the map is laid out for; it moves only on a big change. */
let aspect = 0;
let pathKey = "";
let edgeKey = "";
let resizeObserver: ResizeObserver | null = null;
let themeObserver: MutationObserver | null = null;

function theme() {
  const style = getComputedStyle(root.value!);
  const token = (name: string) => style.getPropertyValue(name).trim();
  colors = readColors(token);
  return stageTheme(
    colors,
    token("--fab-chosen") || colors.select,
    token("--sans") || "system-ui, sans-serif",
  );
}

function data(): MapData {
  const states =
    props.states !== null && props.match
      ? dimStates(props.input.index, props.states, props.match)
      : props.states;
  return {
    mode: props.mode ?? "state",
    states,
    overlay: props.overlay ?? null,
    match: props.match ?? null,
    lit: props.mode === "jobs" ? (props.lit ?? null) : null,
    load: props.mode === "traffic" ? (props.cableLoad ?? null) : null,
    oldLayout: props.layout ?? null,
    jobFacts: props.jobFacts ?? null,
  };
}

function loader(name: string) {
  const remote = props.remote;
  if (!remote) return Promise.resolve(null);
  return import("@/api/client").then((m) => m.api.remotes.fabricNode(remote, name));
}

function drawn(): void {
  const ctl = map?.controller;
  if (!map || !ctl) return;
  if (level.value !== ctl.tier) level.value = ctl.tier;
  const w = Math.round(ctl.tileWidth);
  if (tileWidth.value !== w) {
    if (w >= JOBS_FROM !== tileWidth.value >= JOBS_FROM) emit("wants-jobs", w >= JOBS_FROM);
    tileWidth.value = w;
  }
  const n = map.litSwitches;
  if (litSwitches.value !== n) litSwitches.value = n;
  if (litKind.value !== map.litKind) litKind.value = map.litKind;
  const key = map.edges.map((e) => `${e.sw},${e.x | 0},${e.y | 0},${e.text}`).join(";");
  if (key !== edgeKey) {
    edgeKey = key;
    edges.value = map.edges;
  }
  if (hoverTarget.value !== null) {
    const box = map.hoverBox();
    const at = hoverBox.value;
    if (!ctl.moving && (box?.x !== at?.x || box?.y !== at?.y || box?.w !== at?.w)) {
      hoverBox.value = box;
    }
  }
  const path = ctl.path();
  const seen = path.map((c) => c.group).join(",");
  if (seen !== pathKey) {
    pathKey = seen;
    emit("zoom-path", path);
  }
}

/** The name of what is under the pointer, for the line beside the path. */
function nameOf(target: StageTarget | null, part: PartHover | null): string {
  const s = scene.value;
  if (target === null || s === null) return "";
  if (part !== null) return part.lines.title;
  if (target.kind === "node") return props.input.index.hosts[target.node] ?? "";
  if (target.kind === "switch") return switchName(s, target.sw);
  if (target.kind === "cores") return coreName(s, target.of);
  if (target.kind === "plane") return `plane z ${target.of}`;
  if (target.kind === "unit") {
    const at = unitPlace(s.grid!, target.of);
    return `unit x ${at.col} · y ${at.row} · z ${at.plane}`;
  }
  return groupTitle(s.index, target.group, nounHint(s.kind));
}

function hovered(target: StageTarget | null, part: PartHover | null): void {
  hoverTarget.value = target;
  hoverPart.value = part;
  hoverBox.value = map?.hoverBox() ?? null;
  emit("readout", nameOf(target, part));
  emit(
    "hover",
    target !== null && (target.kind === "node" || target.kind === "leaf" || target.kind === "group")
      ? target
      : null,
  );
}

/** Where the tag, the tools and the key stand, for the names and the card to keep off. */
function keepClear(): void {
  const stage = host.value?.getBoundingClientRect();
  const over = root.value?.parentElement?.querySelectorAll(".fm-tag, .fm-tools, .fabric-key");
  if (!stage || !over) return;
  floating.value = Array.from(over, (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left - stage.left, y: r.top - stage.top, w: r.width, h: r.height };
  });
  if (map) {
    map.avoid = floating.value;
    map.request();
  }
}

/** The stage's size; the layout is made again only when its shape moved a lot. */
function measure(): { w: number; h: number; dpr: number } {
  const el = host.value!;
  const rect = el.getBoundingClientRect();
  origin = { x: rect.left, y: rect.top };
  const w = el.clientWidth;
  const h = el.clientHeight;
  size.value = { w, h };
  return { w, h, dpr: (typeof devicePixelRatio === "number" && devicePixelRatio) || 1 };
}

function resize(): void {
  if (!map) return;
  const { w, h, dpr } = measure();
  if (w <= 0 || h <= 0) return;
  const next = w / h;
  if (!map.ready || Math.abs(Math.log(next / aspect)) > Math.log(1.25)) {
    aspect = next;
    void map.setup(w, h, dpr, aspect);
  } else map.resize(w, h, dpr);
  keepClear();
}

function build(): void {
  map?.dispose();
  map = null;
  canvas?.remove();
  canvas = null;
  pathKey = "";
  aspect = 0;
  hovered(null, null);
  emit("zoom-path", []);
  const s = scene.value;
  if (s === null || host.value === null) return;
  const look = theme();
  let made;
  try {
    made = takePainter();
  } catch {
    failed.value = true;
    emit("no-map");
    return;
  }
  canvas = made.canvas;
  canvas.setAttribute("role", "img");
  canvas.tabIndex = 0;
  canvas.setAttribute("aria-label", summary.value);
  host.value.append(canvas);
  map = new StageMap(
    s,
    props.input.index,
    made.painter,
    data(),
    props.selection,
    look,
    () => colors,
    {
      hover: hovered,
      drawn,
      loader,
      select(change) {
        tick.value += 1;
        announcement.value = `${countOf(change.selected, "node")} selected`;
        emit("select", change);
      },
      openNode: (node) => emit("open-node", node),
    },
    prefersReducedMotion,
  );
  map.internals = internals.value;
  const { w, h, dpr } = measure();
  if (w > 0 && h > 0) {
    aspect = w / h;
    keepClear();
    void map.setup(w, h, dpr, aspect).then(() => {
      if (map?.controller) map.controller.jobOf = jobOf();
    });
  }
}

const jobOf = () => (props.mode === "jobs" ? (props.jobNodes ?? null) : null);

function pointerOf(event: PointerEvent | MouseEvent) {
  return {
    x: event.clientX - origin.x,
    y: event.clientY - origin.y,
    id: "pointerId" in event ? event.pointerId : 1,
    button: event.button,
    shift: event.shiftKey,
    alt: event.altKey,
    ctrl: event.ctrlKey || event.metaKey,
    t: event.timeStamp,
  };
}

function onPointerDown(event: PointerEvent) {
  canvas?.focus({ preventScroll: true });
  canvas?.setPointerCapture?.(event.pointerId);
  map?.controller?.pointerDown(pointerOf(event));
}
function onPointerMove(event: PointerEvent) {
  const p = pointerOf(event);
  map?.controller?.pointerMove(p);
  map?.movePointer(p);
}
function onPointerUp(event: PointerEvent) {
  map?.controller?.pointerUp(pointerOf(event));
}
function onPointerCancel(event: PointerEvent) {
  map?.controller?.pointerCancel(pointerOf(event));
}
function onWheel(event: WheelEvent) {
  event.preventDefault();
  map?.controller?.wheel(pointerOf(event), event.deltaY, event.deltaMode);
}
function onLeave() {
  map?.movePointer(null);
  map?.controller?.pointerLeave();
}
function onDoubleClick(event: MouseEvent) {
  map?.controller?.doubleClick(pointerOf(event));
}
function toggleInternals() {
  internals.value = internals.value === "on" ? "auto" : "on";
  if (map) {
    map.internals = internals.value;
    map.request();
  }
}
function zoomBy(factor: number) {
  map?.controller?.zoomBy(factor);
}
function onKeyDown(event: KeyboardEvent) {
  if (event.key === "i" && !event.ctrlKey && !event.metaKey && !event.altKey) {
    toggleInternals();
    event.preventDefault();
    return;
  }
  const used = map?.controller?.key({
    key: event.key,
    ctrl: event.ctrlKey || event.metaKey,
    shift: event.shiftKey,
    alt: event.altKey,
  });
  if (used) {
    event.preventDefault();
    map?.relight();
  }
}

const card = computed<HoverCard | null>(() => {
  void stamp.value;
  const s = scene.value;
  const target = hoverTarget.value;
  if (s === null || target === null) return null;
  const part = hoverPart.value;
  if (part !== null) {
    const { title, rows } = part.lines;
    return { kind: "node", title, subtitle: "part of the node", rows, hosts: "" };
  }
  // Over an opened node only its parts have a card: a node card would cover the drawing.
  if (target.kind === "node" && level.value === "part") return null;
  const base = describeTarget(s, props.states, props.selection, target);
  const own =
    props.cardExtra && (target.kind === "node" || target.kind === "leaf" || target.kind === "group")
      ? props.cardExtra(target)
      : [];
  const rows = [...own];
  if (props.mode === "traffic" && target.kind !== "node") {
    const top = map?.busiest(target);
    if (top) {
      const how = props.source === "measured" ? "measured" : "estimated";
      rows.push({
        label: "traffic",
        value:
          top.known === 0 ? "no data" : `busiest cable ${Math.round(top.load * 100)}% · ${how}`,
      });
    }
  }
  return rows.length > 0 ? { ...base, rows: [...rows, ...base.rows].slice(0, CARD_ROWS) } : base;
});

/** One line for the canvas's accessible name: "23 cells, 396 leaves, 4248 nodes, 1538 idle". */
const summary = computed(() => {
  const s = scene.value;
  if (s === null) return "";
  const cells = s.islands.filter((i) => !i.short).length;
  const nLeaves = s.leaves.length;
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

/**
 * The words the canvas draws for a small cluster, as text for readers of the page and the tests: the
 * titles of its hardware blocks, and the switch its preset describes.
 */
const blockTitles = computed<string[]>(() => {
  const s = scene.value;
  if (s === null || s.hardware === null) return [];
  const hw = s.hardware;
  return s.leaves.flatMap((leaf) =>
    leaf.blocks.map((block) =>
      hardwareTitle(hw.classes[block.cls], block.nodeEnd - block.nodeStart),
    ),
  );
});
const switchLine = computed(() => {
  const s = scene.value;
  if (s === null || s.hasCore || s.hasMid) return "";
  const leaf = s.leaves.find((l) => l.switchId >= 0);
  const links = leaf ? s.index.physical?.kinds[leaf.kind]?.node_links : undefined;
  if (!leaf || !links) return "";
  return `switch, ${s.switches.dn[leaf.switchId]} ports, ${rateText(links.gbps)} per node, described by the preset and not measured`;
});

const totals = computed(() =>
  props.states === null ? null : stateCounts(props.states, props.match ?? null),
);
const keyKinds = computed(() => {
  void stamp.value;
  const s = scene.value;
  if (s === null) return [];
  // A grid has no switches: its links show on the node pointed at.
  if (s.grid) return ["torus"];
  const kinds = s.nodeCables.n > 0 ? ["node"] : [];
  if (s.cables.n > 0 && s.hasMid) kinds.push("uplink");
  if (s.hasCore) kinds.push(hasBoxCore(s) ? "core" : s.mesh !== null ? "mesh" : "joint");
  if (s.islands.some((i) => !i.short && i.spines.length > 0)) kinds.push("spine");
  if (props.input.index.physical != null && (props.selection?.count() ?? 0) > 0) kinds.push("lit");
  return kinds;
});
const tag = computed(() => networkTag(props.input.index));

onMounted(() => {
  build();
  window.addEventListener("scroll", measure, { capture: true, passive: true });
  if (typeof ResizeObserver !== "undefined" && host.value !== null) {
    resizeObserver = new ResizeObserver(() => resize());
    resizeObserver.observe(host.value);
  }
  if (typeof MutationObserver !== "undefined") {
    themeObserver = new MutationObserver(() => map?.setTheme(theme()));
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
  }
});

onBeforeUnmount(() => {
  window.removeEventListener("scroll", measure, { capture: true });
  resizeObserver?.disconnect();
  themeObserver?.disconnect();
  map?.dispose();
  map = null;
});

watch(scene, build);
watch([() => props.mode, keyKinds, totals, tag], keepClear, { flush: "post" });
watch(summary, (text) => canvas?.setAttribute("aria-label", text));
watch(
  () => [
    props.states,
    props.version,
    props.match,
    props.overlay,
    props.cableLoad,
    props.layout,
    props.mode,
    props.jobFacts,
  ],
  () => {
    if (!map) return;
    map.setData(data());
    if (map.controller) map.controller.jobOf = jobOf();
  },
);
watch(
  () => [props.lit, tick.value],
  () => map?.setData(data()),
);
watch(
  () => props.selection,
  (selection) => {
    if (!map) return;
    map.selection = selection;
    if (map.controller) map.controller.selection = selection;
    map.relight();
  },
);

function toggleGroup(group: number): void {
  if (map?.controller) return map.controller.toggleGroup(group);
  // Without WebGL 2 there is no map to ask, and the group list is still how nodes are picked.
  const { selection, input } = props;
  if (selection === null) return;
  const g = input.index.groups[group];
  const action = selection.groupState(g.ranges) === "all" ? "subtract" : "add";
  const before = selection.version;
  applyRanges(selection, g.ranges, action, g.id);
  if (selection.version !== before) {
    emit("select", { action, selected: selection.count(), label: g.id });
  }
}

defineExpose({
  fit: () => {
    resize();
    map?.controller?.fit();
  },
  toggleGroup,
  zoomToGroup: (group: number) => map?.controller?.zoomToGroup(group),
  frameNodes: (nodes: ArrayLike<number> | null) => {
    map?.controller?.frameNodes(nodes);
    map?.relight();
  },
  /** Where a node's tile is on the stage now, for the sheet that opens over it. */
  nodeBox: (node: number): ZoomBox | null => map?.controller?.nodeBox(node) ?? null,
  flyToNode: (node: number, animate = true) => map?.controller?.flyToNode(node, animate) ?? false,
  arrivedBox: (): ZoomBox | null => null,
  flyBack: (animate = true) => map?.controller?.flyBack(animate) ?? false,
  forgetFlight: () => map?.controller?.forgetFlight(),
  openedNode: () => map?.controller?.openedNode ?? null,
});
</script>

<template>
  <div class="fabric-map">
    <div
      ref="root"
      class="fm-stage"
      data-testid="scene-map"
      role="group"
      :aria-label="summary"
      :data-mode="mode ?? 'state'"
      :data-level="level"
      :data-tile-width="tileWidth"
      :data-lit="litSwitches"
      :data-lit-kind="litKind"
    >
      <div
        ref="host"
        class="fm-gl-host"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerCancel"
        @pointerleave="onLeave"
        @dblclick="onDoubleClick"
        @wheel="onWheel"
        @keydown="onKeyDown"
      ></div>
      <p v-if="failed" class="fm-nogl" data-testid="no-webgl">
        This browser cannot draw the map (it has no WebGL 2). The group list beside it names every
        group and selects its nodes.
      </p>

      <button
        v-for="edge in edges"
        :key="edge.sw"
        type="button"
        class="fm-edge"
        :style="{ left: `${edge.x}px`, top: `${edge.y}px` }"
        @click="map?.controller?.flyToSwitch(edge.sw)"
      >
        {{ edge.text }}
      </button>

      <div v-if="!failed" class="fm-tools">
        <button type="button" aria-label="Zoom in" title="Zoom in (+)" @click="zoomBy(1.5)">
          +
        </button>
        <button type="button" aria-label="Zoom out" title="Zoom out (-)" @click="zoomBy(1 / 1.5)">
          &minus;
        </button>
        <button type="button" title="Fit the whole map (0)" @click="map?.controller?.fit()">
          Fit
        </button>
        <button
          type="button"
          :aria-pressed="internals === 'on'"
          title="Show what is inside each node (i)"
          @click="toggleInternals"
        >
          Internals
        </button>
      </div>

      <p v-if="tag" class="fm-tag" data-testid="network-tag">{{ tag }}</p>

      <FabricHoverCard :card="card" :box="hoverBox" :stage="size" :avoid="floating" />
    </div>

    <FabricKey
      :counts="totals"
      :kinds="keyKinds"
      :mode="mode ?? 'state'"
      :source="source ?? 'none'"
      :physical="input.index.physical != null"
    />

    <div class="fm-sr" aria-live="polite">{{ announcement }}</div>
    <p v-if="switchLine" class="fm-sr" data-testid="scene-switch">{{ switchLine }}</p>
    <ul v-if="blockTitles.length > 0" class="fm-sr" data-testid="scene-blocks">
      <li v-for="title in blockTitles" :key="title">{{ title }}</li>
    </ul>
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
.fm-gl-host {
  position: absolute;
  inset: 0;
}
.fm-gl-host :deep(.fm-canvas) {
  display: block;
  width: 100%;
  height: 100%;
  cursor: grab;
  touch-action: none;
}
.fm-gl-host :deep(.fm-canvas:active) {
  cursor: grabbing;
}
.fm-gl-host :deep(.fm-canvas:focus-visible) {
  outline: 2px solid var(--fab-select);
  outline-offset: -2px;
}
.fm-nogl {
  position: absolute;
  inset: 40% 10% auto;
  margin: 0;
  text-align: center;
  color: var(--text2);
}
.fm-edge {
  position: absolute;
  transform: translate(-50%, -50%);
  padding: 2px 8px;
  white-space: nowrap;
  font: var(--t-sm) var(--mono);
  color: var(--text);
  background: var(--bg1);
  border: 1px solid var(--fab-select);
  border-radius: 4px;
  cursor: pointer;
}
.fm-edge:hover {
  background: var(--bg2);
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
.fm-tools button[aria-pressed="true"] {
  color: var(--text);
  background: var(--bg2);
  box-shadow: inset 0 -2px 0 var(--fab-select);
}
.fm-tools button:hover {
  color: var(--text);
  background: var(--bg2);
}
.fm-tag {
  position: absolute;
  left: 12px;
  top: 10px;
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
