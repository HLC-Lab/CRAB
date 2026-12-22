<script setup lang="ts">
// The scene map: a fat-tree's switches (core, spine, leaf), node tiles and cables on one canvas
// with every zoom level (islands and ribbons, switch pairs, cables, tiles, names), pan, zoom, hover
// cards, a lit path from a hovered or selected thing up to the core, and selection on the shared node
// bitset. A drop-in for `FabricMap.vue`: same props, same emits, same exposed methods. The canvas
// shows the picture; the group list beside it is the keyboard and screen reader twin.
//
// All behaviour lives in `SceneController` (lib/fabricSceneController.ts) and the picture in
// `GlPainter` (lib/gl/painter.ts): a WebGL2 canvas under the input canvas, which stays the only
// input and accessibility surface and otherwise holds the drag box. Without WebGL2, `Fallback2d`
// draws the picture on the input canvas with the Canvas 2D renderer.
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
import { DEFAULT_MARGIN, KEY_INSET, TOOLS_INSET } from "@/lib/fabricMapView";
import type { CardRow } from "@/lib/fabricMapCard";
import type { HoverTarget } from "@/lib/fabricMapHit";
import type { ZoomBox } from "@/lib/fabricNodeZoom";
import { networkTag, rateText } from "@/lib/fabricPhysical";
import { hardwareTitle } from "@/lib/fabricSceneGroups";
import { BROWSER_TIMERS, FrameScheduler } from "@/lib/fabricSceneCache";
import { describeSceneTarget } from "@/lib/fabricSceneCard";
import { HoverIntent, SETTLE_NEXT_MS } from "@/lib/fabricHoverIntent";
import type { Box } from "@/lib/fabricSceneHit";
import { SceneController, type SelectionChange } from "@/lib/fabricSceneController";
import { focusOfSelection, litOfHover, litOfTarget, type SceneLit } from "@/lib/fabricSceneFocus";
import { sameSceneTarget, targetKey, type SceneTarget } from "@/lib/fabricSceneHit";
import { interiorCard, interiorHit } from "@/lib/fabricSceneNode";
import { NodeInteriors } from "@/lib/fabricSceneNodeKinds";
import { buildSceneTraffic, sceneNodeMask, type SceneTraffic } from "@/lib/fabricSceneOverlays";
import type { SceneDrawInput } from "@/lib/fabricSceneRender";
import {
  buildSceneBundle,
  fitSceneBundle,
  sceneZoomPath,
  type SceneBundle,
} from "@/lib/fabricSceneUse";
import { DEFAULT_ASPECT, TILE_H, TILE_W } from "@/lib/fabricSceneLayout";
import { internalsWeight, levelOf, type InternalsMode } from "@/lib/fabricSceneLod";
import { overviewOf, overviewPoint, sameOverview, type Overview } from "@/lib/fabricOverview";
import { Fallback2d } from "@/lib/gl/fallback2d";
import { GlPainter } from "@/lib/gl/painter";
import { glCanvasElement, takeWarmPainter } from "@/lib/gl/warm";
import type { ZoomCrumb } from "@/lib/fabricZoomPath";
import type { NodeSelection } from "@/lib/selection";
import type { TrafficSource } from "@/lib/trafficMeasured";

const props = defineProps<{
  input: LayoutInput;
  states: AppliedStates | null;
  selection: NodeSelection | null;
  /** Bumps whenever the states or the selection change; the arrays and the bitset are not reactive. */
  version?: number;
  /** Job colours and outlines per node (Jobs mode, with the forecast marks). */
  overlay?: Overlay | null;
  /** Nodes to light up (a job's): its nodes stay bright and the rest is dimmed. */
  lit?: ArrayLike<number> | null;
  /** Extra rows for the hover card of a node, leaf or group. */
  cardExtra?: ((target: HoverTarget) => CardRow[]) | null;
  /** Extra rows for the hover card of a cable or bundle (Traffic mode). */
  pairExtra?: ((pair: number, cable?: number) => CardRow[]) | null;
  /** Load and dashed flag per old-layout cable; mapped to the scene's own wiring here. */
  cableLoad?: CableLoad | null;
  /** The old layout of `input`, for mapping traffic load to the scene. */
  layout?: FabricLayout | null;
  /** The scene, layout and geometry of `input`, when the page already built them. */
  bundle?: SceneBundle | null;
  mode?: FabricMode;
  source?: TrafficSource;
  /** The nodes that pass the page's facets (1 = matches); the others are dimmed. Null: all match. */
  match?: Uint8Array | null;
  /** The states cover only some nodes: the summary counts unknown, not idle. */
  partial?: boolean;
  /** The remote whose node details fill the interiors (no requests without it). */
  remote?: string | null;
}>();
const emit = defineEmits<{
  select: [change: SelectionChange];
  hover: [target: HoverTarget | null];
  "open-node": [index: number];
  "zoom-path": [path: ZoomCrumb[]];
}>();

const root = ref<HTMLElement | null>(null);
const canvas = ref<HTMLCanvasElement | null>(null);
const glHost = ref<HTMLElement | null>(null);
const ghost = ref<HTMLCanvasElement | null>(null);
const overview = shallowRef<Overview | null>(null);
const hoverTarget = shallowRef<SceneTarget | null>(null);
const hoverPart = shallowRef<{ node: number; id: string } | null>(null);
const pointer = ref({ x: 0, y: 0 });
const hoverBox = shallowRef<Box | null>(null);
/** A part of a node settles like any other target. */
const partIntent = new HoverIntent<{ node: number; id: string }>(
  {
    same: (a, b) => a?.node === b?.node && a?.id === b?.id,
    thin: () => false,
    settle: () => SETTLE_NEXT_MS,
    change(part) {
      hoverPart.value = part;
      scheduler.invalidate();
      request();
    },
  },
  BROWSER_TIMERS,
);
/** A node's inside fills the stage. Set on each paint: the camera moves without a new hover. */
const opened = ref(false);
const size = ref({ w: 0, h: 0 });
/** The "Internals" switch: `on` shows what is inside each node from a smaller tile. */
const internals = ref<InternalsMode>("auto");
const tick = ref(0);
const announcement = ref("");
// What the picture shows, for the key and for the tests (`data-*` on the stage).
const level = ref("A");
const tileWidth = ref(0);
const litSwitches = ref(0);
const litKind = ref("");

/** The width over height of the stage the map is laid out for; it moves only on a big change. */
const aspect = ref(DEFAULT_ASPECT);
const made = computed<SceneBundle | null>(() => props.bundle ?? buildSceneBundle(props.input));
const bundle = computed<SceneBundle | null>(() =>
  made.value === null ? null : markRaw(fitSceneBundle(props.input, made.value, aspect.value)),
);
function aimAt(w: number, h: number): void {
  // The part of the stage the fit uses: not its margins, the tools or the key.
  const next = (w - 2 * DEFAULT_MARGIN) / (h - TOOLS_INSET - KEY_INSET);
  if (!(next > 0)) return;
  if (Math.abs(Math.log(next / aspect.value)) > Math.log(1.25)) aspect.value = next;
}
const stamp = computed(() => tick.value + (props.version ?? 0));
/** Traffic load mapped onto the scene's cables, pairs, ribbons and node wires. */
const traffic = computed<SceneTraffic | null>(() => {
  const b = bundle.value;
  const old = props.layout;
  const load = props.cableLoad;
  if (props.mode !== "traffic" || b === null || !old || !load) return null;
  return markRaw(buildSceneTraffic(b.scene, old, load));
});
/** The highlighted job's nodes as a scene-node mask (1 = lit). */
const jobLit = computed<Uint8Array | null>(() => {
  const b = bundle.value;
  if (b === null || props.mode !== "jobs") return null;
  return sceneNodeMask(b.scene, b.geo, props.lit ?? null);
});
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

/**
 * The words the canvas draws for a small cluster, as text for readers of the page and the tests: the
 * titles of its hardware blocks, and the switch its preset describes.
 */
const blockTitles = computed<string[]>(() => {
  const b = bundle.value;
  if (b === null || b.scene.hardware === null) return [];
  const hw = b.scene.hardware;
  return b.scene.leaves.flatMap((leaf) =>
    leaf.blocks.map((block) =>
      hardwareTitle(hw.classes[block.cls], block.nodeEnd - block.nodeStart),
    ),
  );
});
const switchLine = computed(() => {
  const b = bundle.value;
  if (b === null || b.scene.hasCore || b.scene.hasMid) return "";
  const leaf = b.scene.leaves.find((l) => l.switchId >= 0);
  const links = leaf ? b.scene.index.physical?.kinds[leaf.kind]?.node_links : undefined;
  if (!leaf || !links) return "";
  return `switch, ${b.scene.switches.dn[leaf.switchId]} ports, ${rateText(links.gbps)} per node, described by the preset and not measured`;
});

let controller: SceneController | null = null;
let interiors: NodeInteriors | null = null;
let colors: FabColors = DEFAULT_COLORS;
let accent = DEFAULT_COLORS.select;
let colorsStale = true;
let dpr = 1;
let width = 0;
let height = 0;
/** The stage's place on the page, read on resize and scroll only. */
let origin = { x: 0, y: 0 };
let frameId = 0;
let painter: GlPainter | null = null;
let glCanvas: HTMLCanvasElement | null = null;
/** False while the WebGL context is lost or missing: the input canvas is drawn in 2D. */
let useGl = false;
let lostTimer: ReturnType<typeof setTimeout> | undefined;
let glTimer: ReturnType<typeof setTimeout> | undefined;
let unmounted = false;
/** Whether the input canvas holds something (a drag box) that the next frame has to clear. */
let overlayDrawn = false;
const scheduler = new FrameScheduler(() => request(), BROWSER_TIMERS);
const fallback = new Fallback2d(scheduler);
let resizeObserver: ResizeObserver | null = null;
let themeObserver: MutationObserver | null = null;

/** A press or drag on the overview moves the camera there. */
function onOverview(event: PointerEvent): void {
  const el = event.currentTarget as SVGSVGElement;
  if (event.type === "pointerdown") el.setPointerCapture(event.pointerId);
  else if ((event.buttons & 1) === 0) return;
  const box = el.getBoundingClientRect();
  const b = bundle.value;
  if (b === null || box.width === 0) return;
  const at = overviewPoint(
    b.layout,
    (event.clientX - box.left) / box.width,
    (event.clientY - box.top) / box.height,
  );
  controller?.centerOn(at.x, at.y);
}

/** What the last WebGL frame was drawn from: it redraws the picture as it was, see `crossfade`. */
let lastGl: Parameters<GlPainter["draw"]>[0] | null = null;
const CROSSFADE_MS = 250;

/** New data fades in: the picture as it was is laid over the new one and fades out. */
function crossfade(): void {
  const over = ghost.value;
  const base = canvas.value;
  if (over === null || base === null || typeof over.animate !== "function") return;
  if (base.width === 0 || controller?.moving || prefersReducedMotion()) return;
  const ctx = over.getContext("2d");
  if (ctx === null) return;
  over.width = base.width;
  over.height = base.height;
  if (useGl && painter !== null && lastGl !== null && glCanvas !== null) {
    // A WebGL picture is gone once shown: drawn again, it can be copied in the same task.
    painter.draw(lastGl);
    ctx.drawImage(glCanvas, 0, 0, over.width, over.height);
  }
  ctx.drawImage(base, 0, 0);
  over.animate([{ opacity: 1 }, { opacity: 0 }], { duration: CROSSFADE_MS, easing: "ease-out" });
}

function request(): void {
  if (frameId !== 0 || typeof requestAnimationFrame !== "function") return;
  frameId = requestAnimationFrame((now) => frame(now));
}

function frame(now: number): void {
  frameId = 0;
  controller?.flushPointer();
  refreshHoverPart();
  const more = controller !== null && controller.step(now);
  const fading = paint(now);
  if (more || fading) request();
}

/** A hover previews a path unless it is on what is pinned already: that stays in the pin colour. */
function previewing(ctl: SceneController): boolean {
  return ctl.hover !== null && !(ctl.pinned !== null && sameSceneTarget(ctl.hover, ctl.pinned));
}

/** The last lit path per role, so a frame that changes nothing keeps the same object. */
const litMemo = new Map<string, { key: string; lit: SceneLit }>();
function litFor(role: string, target: SceneTarget): SceneLit {
  const b = bundle.value as SceneBundle;
  const key = targetKey(target);
  const memo = litMemo.get(role);
  if (memo !== undefined && memo.key === key) return memo.lit;
  const of = role === "hover" ? litOfHover : litOfTarget;
  const lit = of(b.scene, b.geo, props.input.index, target);
  litMemo.set(role, { key, lit });
  return lit;
}

/** What is lit: the hover's preview, and what a pin or the selection holds. */
function litNow(ctl: SceneController): { hover: SceneLit | null; pin: SceneLit | null } {
  // Traffic load is the loudest colour on the map: a hover or selection lights no path there.
  if (traffic.value !== null) return { hover: null, pin: null };
  const b = bundle.value as SceneBundle;
  const hover = ctl.hover !== null && previewing(ctl) ? litFor("hover", ctl.hover) : null;
  const pin =
    ctl.pinned !== null
      ? litFor("pin", ctl.pinned)
      : focusOfSelection(b.scene, b.geo, props.selection);
  return { hover, pin };
}

function drawInput(lit: SceneLit | null, color: string, withJobs: boolean): SceneDrawInput {
  const b = bundle.value as SceneBundle;
  return {
    scene: b.scene,
    layout: b.layout,
    geo: b.geo,
    colors,
    states: drawn.value,
    selection: props.selection,
    lit,
    litColor: color,
    interiors,
    internals: internals.value,
    hoverPart: hoverPart.value,
    overlay: props.overlay ?? null,
    jobLit: withJobs ? jobLit.value : null,
    traffic: traffic.value,
    overlays: [],
  };
}

function readTheme(): void {
  if (!colorsStale || root.value === null) return;
  const style = getComputedStyle(root.value);
  colors = readColors((name) => style.getPropertyValue(name));
  accent = style.getPropertyValue("--accent").trim() || colors.select;
  colorsStale = false;
}

/** Draw the drag box, the only thing on the input canvas while WebGL draws the map. */
function paintOverlay(el: HTMLCanvasElement, box: SceneController["box"]): void {
  if (box === null && !overlayDrawn) return;
  const ctx = el.getContext("2d");
  if (ctx === null) return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, el.width, el.height);
  overlayDrawn = box !== null;
  if (box === null) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const x = Math.min(box.x0, box.x1);
  const y = Math.min(box.y0, box.y1);
  const w = Math.abs(box.x1 - box.x0);
  const h = Math.abs(box.y1 - box.y0);
  ctx.globalAlpha = 0.18;
  ctx.fillStyle = colors.select;
  ctx.fillRect(x, y, w, h);
  ctx.globalAlpha = 1;
  ctx.strokeStyle = colors.select;
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y + 0.5, w, h);
}

/** Draw the current state. True while a fade goes on. */
function paint(now = performance.now()): boolean {
  const el = canvas.value;
  const ctl = controller;
  const b = bundle.value;
  if (el === null || ctl === null || width === 0 || b === null) return false;
  const corner = overviewOf(b.layout, ctl.view, ctl.fitTarget().k, width, height);
  if (!sameOverview(overview.value, corner)) overview.value = corner;
  opened.value = internalsWeight(TILE_W * ctl.view.k, ctl.width, ctl.height, internals.value) > 0.5;
  readTheme();
  const lit = litNow(ctl);
  const hover = hoverPart.value ? null : ctl.hover;
  let fading = false;
  if (useGl && painter !== null) {
    if (!scheduler.inGesture) wantVisibleInteriors(ctl);
    lastGl = {
      view: ctl.view,
      width,
      height,
      dpr,
      now,
      gesturing: scheduler.inGesture,
      still: prefersReducedMotion(),
      colors,
      accent,
      states: drawn.value,
      stamp: stamp.value,
      overlay: props.overlay ?? null,
      jobLit: jobLit.value,
      traffic: traffic.value,
      selection: props.selection,
      hover,
      pinned: ctl.pinned,
      hoverLit: lit.hover,
      pinLit: lit.pin,
      hoverPart: hoverPart.value,
      interiors,
      internals: internals.value,
    };
    fading = painter.draw(lastGl);
    paintOverlay(el, ctl.box);
  } else {
    const ctx = el.getContext("2d");
    if (ctx === null) return false;
    const color = lit.hover !== null ? colors.hover : colors.select;
    const crisp = fallback.paint(ctx, {
      view: ctl.view,
      width,
      height,
      dpr,
      base: drawInput(null, colors.select, false),
      full: drawInput(lit.hover ?? lit.pin, color, true),
      hover,
      pinned: ctl.pinned,
      box: ctl.box,
    });
    if (crisp) wantVisibleInteriors(ctl);
  }
  report(ctl, lit);
  return fading;
}

function report(ctl: SceneController, lit: { hover: SceneLit | null; pin: SceneLit | null }): void {
  const tw = TILE_W * ctl.view.k;
  const at = levelOf(tw);
  if (level.value !== at) level.value = at;
  const w = Math.round(tw);
  if (tileWidth.value !== w) tileWidth.value = w;
  const n = (lit.hover ?? lit.pin)?.switches ?? 0;
  if (litSwitches.value !== n) litSwitches.value = n;
  const kind =
    lit.hover !== null
      ? "hover"
      : lit.pin === null
        ? ""
        : ctl.pinned !== null
          ? "pinned"
          : "selection";
  if (litKind.value !== kind) litKind.value = kind;
  reportPath(ctl);
}

let pathKey = "";
let pathView = "";
function reportPath(ctl: SceneController): void {
  const b = bundle.value;
  if (b === null) return;
  const { x, y, k } = ctl.view;
  const seen = `${x},${y},${k},${ctl.width},${ctl.height}`;
  if (seen === pathView) return;
  pathView = seen;
  const path = sceneZoomPath(props.input.index, b, ctl.view, ctl.width, ctl.height);
  const key = path.map((c) => c.group).join(",");
  if (key === pathKey) return;
  pathKey = key;
  emit("zoom-path", path);
}

function build(): void {
  pathKey = "";
  pathView = "";
  emit("zoom-path", []);
  const b = bundle.value;
  if (b === null) return;
  interiors = new NodeInteriors({
    scene: b.scene,
    loader: (host) => {
      const remote = props.remote;
      if (!remote) return Promise.resolve(null);
      return import("@/api/client").then((m) => m.api.remotes.fabricNode(remote, host));
    },
    onChange: () => {
      if (controller === null) return;
      painter?.forgetSketches();
      fallback.drop();
      scheduler.invalidate();
      request();
    },
  });
  controller?.dispose();
  partIntent.reset();
  controller = new SceneController(
    { scene: b.scene, layout: b.layout, geo: b.geo },
    props.input.index,
    props.selection,
    {
      invalidate: () => {
        scheduler.invalidate();
        request();
      },
      highlight: () => {
        scheduler.highlight();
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
        hoverBox.value = controller?.hoverBox ?? hoverBox.value;
        refreshHoverPart();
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
  hoverPart.value = null;
  litMemo.clear();
  painter?.setBundle(b);
  fallback.reset();
  if (width > 0) controller.setSize(width, height);
  if (controller.width > 0) wantKindsInView(controller);
  scheduler.invalidate();
  paint();
  request();
}

function locate(): void {
  const rect = canvas.value?.getBoundingClientRect();
  origin = { x: rect?.left ?? 0, y: rect?.top ?? 0 };
}

function measure(): void {
  const el = canvas.value;
  if (el === null) return;
  dpr = (typeof devicePixelRatio === "number" && devicePixelRatio) || 1;
  width = el.clientWidth;
  height = el.clientHeight;
  aimAt(width, height);
  el.width = Math.max(1, Math.round(width * dpr));
  el.height = Math.max(1, Math.round(height * dpr));
  overlayDrawn = false;
  locate();
  size.value = { w: width, h: height };
  painter?.resize(width, height, dpr);
  fallback.drop();
  controller?.setSize(width, height);
  scheduler.invalidate();
  paint();
  request();
}

/**
 * The WebGL painter, when the browser has WebGL2. It starts after the first picture, drawn in 2D:
 * compiling its shaders holds the page for a moment, which opening the map must not wait for. The
 * page has usually made one ready while it waited for the cluster's answer.
 */
function startGl(): void {
  const host = glHost.value;
  if (unmounted || host === null || painter !== null) return;
  const warm = takeWarmPainter();
  const el = warm?.canvas ?? glCanvasElement();
  let next: GlPainter;
  try {
    next = warm?.painter ?? new GlPainter(el);
  } catch {
    return;
  }
  glCanvas = el;
  el.addEventListener("webglcontextlost", onContextLost);
  el.addEventListener("webglcontextrestored", onContextRestored);
  host.append(el);
  // One program per task: the 2D picture stays responsive while they compile.
  const step = () => {
    if (unmounted) return next.destroy();
    try {
      if (!next.prepare()) glTimer = setTimeout(step, 0);
      else useWebGl(next);
    } catch {
      next.destroy();
    }
  };
  glTimer = setTimeout(step, 0);
}

/** Hand the picture over from the 2D canvas to the painter, which is ready to draw. */
function useWebGl(ready: GlPainter): void {
  painter = ready;
  const b = bundle.value;
  if (b !== null) painter.setBundle(b);
  painter.resize(width, height, dpr);
  useGl = true;
  // The input canvas still holds the 2D picture.
  overlayDrawn = true;
  fallback.reset();
  scheduler.invalidate();
  request();
}

function onContextLost(event: Event): void {
  // Asking to get it back; until then (or for good, after a moment) the map is drawn in 2D.
  event.preventDefault();
  lostTimer = setTimeout(() => {
    useGl = false;
    fallback.reset();
    scheduler.invalidate();
    request();
  }, 1500);
}

function onContextRestored(): void {
  clearTimeout(lostTimer);
  painter?.restore();
  useGl = painter !== null;
  overlayDrawn = true;
  scheduler.invalidate();
  request();
}

/** Ask once per kind for the node details of the tiles in view as their tiles come near 30 px. */
function wantVisibleInteriors(ctl: SceneController): void {
  const b = bundle.value;
  if (b === null || interiors === null) return;
  if (TILE_W * ctl.view.k < 28) return;
  const k = ctl.view.k;
  const pad = 8 / k;
  const ids: number[] = [];
  b.geo.grids.tiles.query(
    -ctl.view.x / k - pad,
    -ctl.view.y / k - pad,
    (ctl.width - ctl.view.x) / k + pad,
    (ctl.height - ctl.view.y) / k + pad,
    ids,
  );
  for (const n of ids) interiors.want(n);
}

/** At load, ask for the kinds whose leaves are already in view (still never more than once per kind). */
function wantKindsInView(ctl: SceneController): void {
  const b = bundle.value;
  if (b === null || interiors === null || ctl.width <= 0) return;
  const k = ctl.view.k;
  const pad = 8 / k;
  const x0 = -ctl.view.x / k - pad;
  const y0 = -ctl.view.y / k - pad;
  const x1 = (ctl.width - ctl.view.x) / k + pad;
  const y1 = (ctl.height - ctl.view.y) / k + pad;
  for (const leaf of b.scene.leaves) {
    const r = b.geo.leafBlock[leaf.index];
    if (r.x1 < x0 || r.x0 > x1 || r.y1 < y0 || r.y0 > y1) continue;
    if (leaf.nodeStart < leaf.nodeEnd) interiors.want(leaf.nodeStart);
  }
}

/** The part of the hovered node's interior under the pointer, or null. */
function refreshHoverPart(): void {
  const ctl = controller;
  const b = bundle.value;
  if (ctl?.moving) return;
  let next: { node: number; id: string } | null = null;
  const target = ctl?.hover ?? null;
  if (
    ctl !== null &&
    b !== null &&
    interiors !== null &&
    target !== null &&
    target.kind === "node"
  ) {
    const tw = TILE_W * ctl.view.k;
    if (internalsWeight(tw, ctl.width, ctl.height, internals.value) > 0.5) {
      const n = b.geo.nodeOfHost[target.node];
      if (n >= 0) {
        const interior = interiors.interiorOf(n);
        if (interior !== null) {
          const wx = (pointer.value.x - ctl.view.x) / ctl.view.k;
          const wy = (pointer.value.y - ctl.view.y) / ctl.view.k;
          const hit = interiorHit(interior, wx - b.layout.nodes.x[n], wy - b.layout.nodes.y[n]);
          if (hit !== null) next = { node: target.node, id: hit.id };
        }
      }
    }
  }
  partIntent.offer(next);
}

function pointerOf(event: PointerEvent | MouseEvent) {
  return {
    x: event.clientX - origin.x,
    y: event.clientY - origin.y,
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
  request();
}
function onPointerUp(event: PointerEvent) {
  controller?.pointerUp(pointerOf(event));
}
function onPointerCancel(event: PointerEvent) {
  controller?.pointerCancel(pointerOf(event));
}
function onWheel(event: WheelEvent) {
  event.preventDefault();
  const p = pointerOf(event);
  pointer.value = { x: p.x, y: p.y };
  controller?.wheel(p, event.deltaY, event.deltaMode);
}
function onLeave() {
  controller?.pointerLeave();
  partIntent.offer(null);
}
function onDoubleClick(event: MouseEvent) {
  controller?.doubleClick(pointerOf(event));
}
function toggleInternals() {
  internals.value = internals.value === "on" ? "auto" : "on";
  fallback.drop();
  scheduler.invalidate();
  request();
}
function zoomBy(factor: number) {
  controller?.zoomBy(factor);
}
function fit() {
  measure();
  controller?.fit();
}
function toggleGroup(group: number) {
  controller?.toggleGroup(group);
}
function zoomToGroup(group: number) {
  measure();
  controller?.zoomToGroup(group);
}
function onKeyDown(event: KeyboardEvent) {
  if (event.key === "i" && !event.ctrlKey && !event.metaKey && !event.altKey) {
    toggleInternals();
    event.preventDefault();
    return;
  }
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
  if (b === null) return null;
  const part = hoverPart.value;
  if (part !== null && interiors !== null && target?.kind === "node" && target.node === part.node) {
    const n = b.geo.nodeOfHost[part.node];
    if (n >= 0) {
      const interior = interiors.interiorOf(n);
      if (interior !== null) {
        const partCard = interiorCard(interior, part.id, null);
        if (partCard !== null) return partCard;
      }
    }
  }
  if (target === null) return null;
  // Over an opened node only its parts have a card: a node card would cover the drawing.
  if (target.kind === "node" && opened.value) return null;
  const base = describeSceneTarget(b.scene, b.geo, props.states, props.selection, target);
  const extra =
    props.cardExtra && (target.kind === "node" || target.kind === "leaf" || target.kind === "group")
      ? props.cardExtra(target)
      : [];
  const pair =
    props.pairExtra && target.kind === "pair" ? props.pairExtra(target.pair, target.cable) : [];
  const all = [...extra, ...pair];
  return all.length > 0 ? { ...base, rows: [...all, ...base.rows] } : base;
});

const totals = computed(() =>
  props.states === null ? null : stateCounts(props.states, props.match ?? null),
);
const keyKinds = computed(() => {
  void stamp.value;
  const b = bundle.value;
  if (b === null) return [];
  const kinds = ["node"];
  if (b.scene.cables.n > 0 && b.scene.hasMid) kinds.push("uplink");
  if (b.scene.hasCore) kinds.push("core");
  if (b.scene.hasMid) kinds.push("spine");
  if (props.input.index.physical != null && (props.selection?.count() ?? 0) > 0) kinds.push("lit");
  return kinds;
});
const tag = computed(() => networkTag(props.input.index));

onMounted(() => {
  aimAt(canvas.value?.clientWidth ?? 0, canvas.value?.clientHeight ?? 0);
  build();
  measure();
  // Two frames on: the first picture is on screen.
  if (typeof requestAnimationFrame === "function")
    requestAnimationFrame(() => requestAnimationFrame(() => (glTimer = setTimeout(startGl, 0))));
  window.addEventListener("scroll", locate, { capture: true, passive: true });
  if (typeof ResizeObserver !== "undefined" && root.value !== null) {
    resizeObserver = new ResizeObserver(() => measure());
    resizeObserver.observe(root.value);
  }
  if (typeof MutationObserver !== "undefined") {
    themeObserver = new MutationObserver(() => {
      colorsStale = true;
      fallback.drop();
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
  clearTimeout(lostTimer);
  clearTimeout(glTimer);
  unmounted = true;
  window.removeEventListener("scroll", locate, { capture: true });
  glCanvas?.removeEventListener("webglcontextlost", onContextLost);
  glCanvas?.removeEventListener("webglcontextrestored", onContextRestored);
  partIntent.stop();
  controller?.dispose();
  resizeObserver?.disconnect();
  themeObserver?.disconnect();
  painter?.destroy();
  painter = null;
  controller = null;
});

watch(made, () => {
  if (canvas.value !== null) build();
});
// Another shape of stage: the same map laid out again, with nothing animated.
watch(
  aspect,
  () => {
    const b = bundle.value;
    if (b === null || controller === null) return;
    controller.setRig({ scene: b.scene, layout: b.layout, geo: b.geo });
    painter?.setBundle(b);
    fallback.reset();
    litMemo.clear();
    scheduler.invalidate();
    request();
  },
  { flush: "sync" },
);
watch(
  () => props.selection,
  (selection) => {
    if (controller) controller.selection = selection;
    scheduler.invalidate();
    request();
  },
);
watch([() => props.states, () => props.mode, () => props.overlay, () => props.cableLoad], () =>
  crossfade(),
);
watch(
  () => [props.states, props.version, props.match, tick.value],
  () => {
    fallback.drop();
    scheduler.invalidate();
    request();
  },
);
watch(
  () => [props.overlay, props.cableLoad, props.layout, props.mode],
  () => {
    fallback.drop();
    scheduler.invalidate();
    request();
  },
);
watch(
  () => props.lit,
  () => {
    scheduler.highlight();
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

// Opening a node is a camera flight to its tile (the interior is already drawn in the tile).
function flyToNode(node: number, animate = true): boolean {
  const ctl = controller;
  if (ctl === null) return false;
  const ok = ctl.flyToNode(node, animate);
  if (ok) request();
  return ok;
}
function arrivedBox(): ZoomBox | null {
  return null;
}
function flyBack(animate = true): boolean {
  const ctl = controller;
  if (ctl === null) return false;
  const ok = ctl.flyBack(animate);
  if (ok) request();
  return ok;
}
function forgetFlight(): void {
  controller?.forgetFlight();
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
  openedNode: () => controller?.openedNode ?? null,
});
</script>

<template>
  <div class="fabric-map">
    <div
      ref="root"
      class="fm-stage"
      data-testid="scene-map"
      :data-mode="mode ?? 'state'"
      :data-level="level"
      :data-tile-width="tileWidth"
      :data-lit="litSwitches"
      :data-lit-kind="litKind"
    >
      <div ref="glHost" class="fm-gl-host" aria-hidden="true"></div>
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
      <canvas ref="ghost" class="fm-ghost" aria-hidden="true"></canvas>

      <div class="fm-tools">
        <button type="button" aria-label="Zoom in" title="Zoom in (+)" @click="zoomBy(1.5)">
          +
        </button>
        <button type="button" aria-label="Zoom out" title="Zoom out (-)" @click="zoomBy(1 / 1.5)">
          &minus;
        </button>
        <button type="button" title="Fit the whole map (0)" @click="fit">Fit</button>
        <button
          type="button"
          :aria-pressed="internals === 'on'"
          title="Show what is inside each node (i)"
          @click="toggleInternals"
        >
          Internals
        </button>
      </div>

      <svg
        v-if="overview"
        class="fm-overview"
        data-testid="map-overview"
        aria-hidden="true"
        preserveAspectRatio="none"
        :width="overview.width"
        :height="overview.height"
        :viewBox="overview.viewBox"
        @pointerdown.prevent="onOverview"
        @pointermove="onOverview"
      >
        <rect
          v-for="(box, i) in overview.boxes"
          :key="i"
          class="fm-ov-box"
          :x="box.x"
          :y="box.y"
          :width="box.w"
          :height="box.h"
        />
        <rect
          class="fm-ov-window"
          :x="overview.window.x"
          :y="overview.window.y"
          :width="overview.window.w"
          :height="overview.window.h"
        />
      </svg>
      <p v-if="tag" class="fm-tag" data-testid="network-tag">{{ tag }}</p>

      <FabricHoverCard :card="card" :box="hoverBox" :stage="size" />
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
.fm-gl-host,
.fm-gl-host :deep(.fm-gl),
.fm-canvas {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
}
.fm-gl-host {
  pointer-events: none;
}
.fm-ghost {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  pointer-events: none;
}
.fm-canvas {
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
.fm-overview {
  position: absolute;
  top: 46px;
  right: 10px;
  box-sizing: content-box;
  padding: 4px;
  background: var(--bg1);
  border: 1px solid var(--border);
  border-radius: 4px;
  cursor: move;
  touch-action: none;
}
.fm-ov-box {
  fill: var(--bg2);
  stroke: var(--border2);
  vector-effect: non-scaling-stroke;
}
.fm-ov-window {
  fill: color-mix(in srgb, var(--text) 8%, transparent);
  stroke: var(--text);
  vector-effect: non-scaling-stroke;
}
@media (max-width: 600px) {
  .fm-overview {
    display: none;
  }
}
.fm-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
}
</style>
