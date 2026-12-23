<script setup lang="ts">
// The fabric map of one remote: the switch tree and nodes on a map, the facets that dim it, the
// hostlist box and the result bar that read and write the one node selection, and the group list
// in a side panel. It owns no data of its own: the fabric, the polled node states and the
// selection live in `stores/fabric.ts`; the logic of the controls is in `lib/fabricFacets.ts`.
//
// Two places show it. The page (`views/FabricView.vue`, variant "page") keeps the mode in the URL
// as `?mode=` and the open node as `?node=`, and listens for keys on the whole window. The node
// picker dialog (variant "picker") reads and writes no route: the dialog owns the mode, the open
// node is local, the page-only links are hidden, and keys count only inside the workspace.
//
// Traffic mode puts a load on the cables from one of three sources, always named in a tag on the
// map: measured (`stores/traffic.ts`, polled only in this mode), estimated (from the queue, in the
// browser) or none. The page builds the layout itself so the numbers can name the map's own
// cables, and hands it to the map.
//
// Jobs mode adds the queue (`stores/queue.ts`, polled only while the mode or the node view needs
// it): the map colours the nodes by job, and the side panel is the jobs rail. The node interior
// view is the node level of the map: it opens from a node (double-click, Enter on the hovered or
// only selected node, or zooming right in on it) and lives in the URL as `?node=HOST`. Its interior
// fills the map's area under the leaf switch drawn as a bar, the header's path ends at the node, and
// Esc or a crumb goes back out; a full-screen sheet on a narrow window.
import { groupsFoldOpen, setGroupsFold } from "@/lib/groupsFold";
import { countOf } from "@/lib/plural";
import {
  computed,
  type CSSProperties,
  inject,
  markRaw,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
} from "vue";
import { routeLocationKey, routerKey, type LocationQueryRaw } from "vue-router";
import FabricFacets from "@/components/fabric/FabricFacets.vue";
import FabricGroupList from "@/components/fabric/FabricGroupList.vue";
import FabricHostlistBox from "@/components/fabric/FabricHostlistBox.vue";
import FabricMap from "@/components/fabric/FabricMap.vue";
import FabricSceneMap from "@/components/fabric/FabricSceneMap.vue";
import FabricResultBar from "@/components/fabric/FabricResultBar.vue";
import FabricTopBar from "@/components/fabric/FabricTopBar.vue";
import ForecastBox from "@/components/fabric/ForecastBox.vue";
import JobsRail from "@/components/fabric/JobsRail.vue";
import NodePanel from "@/components/fabric/NodePanel.vue";
import NodeView from "@/components/fabric/NodeView.vue";
import TrafficPanel from "@/components/fabric/TrafficPanel.vue";
import {
  FABRIC_MODES,
  NO_FACETS,
  copyHostlist,
  countMask,
  fabricCounts,
  facetMask,
  facetOptions,
  facetsActive,
  hasLiveState,
  summarizeSelection,
  summaryLine,
  clockText,
  dateText,
  summaryParts,
  type FabricMode,
  type Facets,
} from "@/lib/fabricFacets";
import type { CableLoad, Overlay } from "@/lib/fabricDraw";
import { layoutFabric, type FabricLayout, type LayoutInput } from "@/lib/fabricLayout";
import { hostsOf, layoutInputOf, type CardRow } from "@/lib/fabricMapCard";
import { groupTitle } from "@/lib/fabricNames";
import { stageScene } from "@/lib/stage/use";
import type { FaceJob } from "@/lib/stage/face";
import { levelCrumbs } from "@/lib/fabricNodeLevel";
import {
  FLY_MS,
  ZOOM_CLOSED,
  ZOOM_MS,
  nextZoom,
  zoomStyle,
  type NodeZoom,
  type ZoomBox,
} from "@/lib/fabricNodeZoom";
import {
  defaultForm,
  forecastMarks,
  forecastNodes,
  type ForecastQuery,
} from "@/lib/fabricForecast";
import { dropWarmPainter, warmPainter } from "@/lib/stage/warm";
import { pulseLine, pulseReason, pulseTitle } from "@/lib/fabricPulse";
import { usageView } from "@/lib/jobUsage";
import { prefersReducedMotion } from "@/lib/fabricMapCanvas";
import { kindOfGroup, leafFactOptions } from "@/lib/fabricPhysical";
import type { ZoomCrumb } from "@/lib/fabricZoomPath";
import type { HoverTarget } from "@/lib/fabricMapHit";
import {
  jobAtNode,
  jobsAtNode,
  leafDominance,
  maskOf,
  selectNodes,
  type HoveredJob,
  type JobModel,
  type RunningJob,
} from "@/lib/jobOverlay";
import type { NodeJobInfo, NodeJobRow } from "@/lib/nodeLayout";
import type { SelectMode } from "@/lib/selection";
import { estimateText, estimateTraffic } from "@/lib/trafficEstimate";
import {
  measureTraffic,
  measuredCableText,
  nicText,
  pickSource,
  type TrafficSource,
} from "@/lib/trafficMeasured";
import { useFabricStore } from "@/stores/fabric";
import { useForecastStore } from "@/stores/forecast";
import { usePulseStore } from "@/stores/pulse";
import { useQueueStore } from "@/stores/queue";
import { elapsedAt, gpusPerNode, leftAt } from "@/lib/jobList";
import { useTrafficStore } from "@/stores/traffic";

const props = withDefaults(
  defineProps<{
    /** The remote whose fabric is shown. */
    name: string;
    mode: FabricMode;
    variant?: "page" | "picker";
  }>(),
  { variant: "page" },
);
const emit = defineEmits<{ "update:mode": [mode: FabricMode] }>();

// The page keeps the open node in the URL; the picker has no route and keeps it here.
const picker = props.variant === "picker";
const route = picker ? null : inject(routeLocationKey, null);
const router = picker ? null : inject(routerKey, null);
const localNode = ref<string | null>(null);
const store = useFabricStore();
const queue = useQueueStore();
const traffic = useTrafficStore();
const pulse = usePulseStore();
const forecast = useForecastStore();

const name = computed(() => props.name);
const mode = computed(() => props.mode);

// The side panel opens by default where there is room beside the map (900 px or more), in every
// mode: on a phone it would cover the whole map, so there it opens from the top bar's button.
const WIDE = 900;
const isWide = () => typeof window === "undefined" || window.innerWidth >= WIDE;
const panelOpen = ref(isWide());
const facets = ref<Facets>(NO_FACETS());
const copyNote = ref("");
const hostlistBox = ref<InstanceType<typeof FabricHostlistBox> | null>(null);
const map = ref<InstanceType<typeof FabricMap> | null>(null);
const sceneMapRef = ref<InstanceType<typeof FabricSceneMap> | null>(null);
let copyTimer: ReturnType<typeof setTimeout> | null = null;

// A fabric read again keeps the view on screen: taking it away would draw the map anew.
const hasFabric = computed(
  () => (store.status === "ready" || store.status === "loading") && store.index !== null,
);

// The layout input must stay the same object while the fabric is the same: the map rebuilds its
// layout whenever it changes. A refresh that returns the same fabric keeps the old input.
const input = shallowRef<LayoutInput | null>(null);
watch(
  () => store.index,
  (index) => {
    const fabric = store.answer?.fabric;
    input.value = index && fabric ? markRaw(layoutInputOf(fabric, index)) : null;
  },
  { immediate: true },
);

// The layout of the input: built here, once, and given to the map.
const layout = computed<FabricLayout | null>(() =>
  input.value ? markRaw(layoutFabric(input.value)) : null,
);

// The scene map draws the trees it can lay out; the old map keeps every other kind.
const scene = computed(() => {
  const built = input.value ? stageScene(input.value) : null;
  return built === null ? null : markRaw(built);
});
const sceneMap = computed(() => scene.value !== null);
const dockedNode = computed(() => nodeHost.value !== null && sceneMap.value);
// A link to a node opens the map at it: there is no overview to fly from.
watch(sceneMapRef, (scene) => {
  if (!scene || nodeHost.value === null || !input.value) return;
  const at = input.value.index.hosts.indexOf(nodeHost.value);
  // Two frames on: the map has its size, with the panel beside it.
  if (at >= 0 && typeof requestAnimationFrame === "function")
    requestAnimationFrame(() => requestAnimationFrame(() => scene.flyToNode(at, false)));
});

function groupToggle(group: number) {
  if (sceneMap.value) sceneMapRef.value?.toggleGroup(group);
  else map.value?.toggleGroup(group);
}
function groupZoom(group: number) {
  if (sceneMap.value) sceneMapRef.value?.zoomToGroup(group);
  else map.value?.zoomToGroup(group);
}
function mapFit() {
  if (sceneMap.value) sceneMapRef.value?.fit();
  else map.value?.fit();
}

const hint = computed(() => store.answer?.fabric?.layout_hint ?? null);
const counts = computed(() => (store.index ? fabricCounts(store.index, hint.value) : null));

// What this fabric has to show. A local preset has no queue and no traffic; the node picker is for
// choosing nodes, so it has no Traffic mode. The side panel has nothing to say in State mode on a
// fabric with at most one group (a flat lab or a torus).
const modes = computed<FabricMode[]>(() => {
  const local = store.answer?.scheduler === "local";
  return FABRIC_MODES.filter((m) => {
    if (m === "traffic" && picker) return false;
    return !(local && m !== "state");
  });
});
const panelAvailable = computed(
  () => mode.value !== "state" || (store.index?.groups.length ?? 0) > 1,
);
const panelShown = computed(() => panelOpen.value && panelAvailable.value);
/** The bar over the map has something to say: a selection, a filter's count, or an undone step. */
const barShown = computed(
  () => (summary.value?.nodes ?? 0) > 0 || filterNote.value !== "" || redoLabel.value !== null,
);
// The bar wraps on narrow maps, so the key's step above it follows its measured height.
const float = ref<HTMLElement | null>(null);
const barHeight = ref(0);
let barObserver: ResizeObserver | null = null;
watch(float, (el) => {
  barObserver?.disconnect();
  if (el === null || typeof ResizeObserver !== "function") return;
  barObserver = new ResizeObserver(() => (barHeight.value = el.offsetHeight));
  barObserver.observe(el);
});
watch(modes, (list) => {
  if (!list.includes(mode.value)) emit("update:mode", "state");
});

const summaryText = computed(() => (counts.value ? summaryLine(counts.value) : ""));
const savedAt = computed(() => (store.fromCache ? dateText(store.cachedAt) : ""));

// The one line above the tools. A site that hides node details says so here in one sentence (the
// fabric's own parser notes are for `crab fabric --json`, not for this page). Otherwise it is the
// reason the node states are missing, when they are.
const HIDDEN_NOTICE =
  "This cluster hides node details: the map shows the switch tree, and only your jobs' nodes have a state.";
const hidden = computed(() => store.nodeFacts === "hidden");
const notice = computed(() => {
  if (hidden.value) return HIDDEN_NOTICE;
  if (states.value === null) return store.stateNote ?? store.stateError ?? "";
  return "";
});

// A state answer that names no node (a preset without Slurm) is no live state at all.
const states = computed(() => (hasLiveState(store.states) ? store.states : null));

// The machine pulse in the header: the page only (the picker dialog is for choosing nodes). When the
// site gives no counters the strip is absent and the reason is the tooltip of the notice line.
const pulseText = computed(() => (picker ? "" : pulseLine(pulse.answer)));
const pulseTip = computed(() => (picker ? "" : pulseTitle(pulse.answer)));
const pulseNote = computed(() => {
  const reason = picker ? null : pulseReason(pulse.answer);
  return reason === null ? undefined : `No machine counters here: ${reason}`;
});

// Facets: the mask follows the states and the facets, not the selection.
const mask = computed(() =>
  store.index ? facetMask(store.index, states.value, facets.value) : null,
);
const options = computed(() =>
  store.index
    ? facetOptions(store.index, states.value, facets.value)
    : { partitions: [], gpuTypes: [], features: [] },
);
const matching = computed(() => countMask(mask.value, store.index?.hosts.length ?? 0));
/** What the result bar says while a facet is on: how many nodes pass it. */
const filterNote = computed(() =>
  facetsActive(facets.value) && store.index
    ? `${matching.value.toLocaleString("en-US")} of ${countOf(store.index.hosts.length, "node")} ${store.index.hosts.length === 1 ? "matches" : "match"}`
    : "",
);

// The selection: the bitset is not reactive, `store.version` is.
const summary = computed(() => {
  void store.version;
  if (!store.index || !store.selection) return null;
  return summarizeSelection(store.index, states.value, store.selection);
});
const parts = computed(() =>
  summary.value && counts.value ? summaryParts(summary.value, counts.value) : [],
);
const undoLabel = computed(() => {
  void store.version;
  return store.selection?.undoLabel() ?? null;
});
const redoLabel = computed(() => {
  void store.version;
  return store.selection?.redoLabel() ?? null;
});

function setMode(next: FabricMode) {
  emit("update:mode", next);
  if (next !== "state" && isWide()) panelOpen.value = true;
}

// The groups the map is zoomed into, for the header's path; a crumb zooms back out to its group.
const zoomed = ref<ZoomCrumb[]>([]);
/** The header's path: the zoomed groups, or the way down to the node whose interior is open. */
const crumbs = computed<ZoomCrumb[]>(() =>
  levelCrumbs(zoomed.value, nodeHost.value, store.index, hint.value),
);
/** A crumb leaves the node level, if it is open, and zooms the map to its group. */
async function zoomTo(group: number | null) {
  if (nodeHost.value !== null) {
    if (sceneMap.value) {
      sceneMapRef.value?.forgetFlight();
      await finishClose();
      await nextTick();
      if (group === null) mapFit();
      else groupZoom(group);
      return;
    }
    closeNode(false);
  }
  if (group === null) mapFit();
  else groupZoom(group);
}

function retry() {
  void store.load(name.value, { refresh: true });
  void pulse.refresh();
  queue.refresh();
}

function changed() {
  store.selectionChanged();
}

function selectMatching() {
  if (!store.selection || mask.value === null) return;
  store.selection.selectMatching(mask.value, "replace", "select matching");
  store.selectionChanged();
}

function undo() {
  if (store.selection?.undo()) store.selectionChanged();
}

function redo() {
  if (store.selection?.redo()) store.selectionChanged();
}

function clearSelection() {
  if (!store.selection) return;
  store.selection.clear();
  store.selectionChanged();
}

async function copy() {
  if (!store.index || !store.selection) return;
  const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
  const ok = await copyHostlist(clipboard, store.selection, store.index);
  copyNote.value = ok ? "Copied" : "Could not copy: select the text in the hostlist box instead";
  if (copyTimer !== null) clearTimeout(copyTimer);
  copyTimer = setTimeout(() => (copyNote.value = ""), 2500);
}

// Jobs on the map

const jobsOn = computed(() => mode.value === "jobs");
const dominance = computed(() =>
  queue.model !== null && store.index !== null ? leafDominance(store.index, queue.model) : null,
);
/** 1 on the nodes of `model` that run more than one job. */
function sharedMask(model: JobModel): Uint8Array {
  const shared = new Uint8Array(model.owner.length);
  for (let n = 0; n < shared.length; n++) {
    shared[n] = model.start[n + 1] - model.start[n] > 1 ? 1 : 0;
  }
  return shared;
}

/** The job colours of the map, without what the rail points at. */
const jobColors = computed<Overlay | null>(() => {
  const model = queue.model;
  const dom = dominance.value;
  const index = store.index;
  if (!jobsOn.value || index === null) return null;
  const marks = forecastDrawn.value;
  const ahead = marks === null ? {} : { forecast: marks.nodes, leafForecast: marks.leaves };
  if (model !== null && dom !== null) {
    const crab = new Uint8Array(index.hosts.length);
    const leafCrab = new Uint8Array(index.groups.length);
    for (const run of model.running) {
      if (!run.job.crab) continue;
      for (const n of run.nodes) {
        crab[n] = 1;
        const leaf = index.leafOf[n];
        if (leaf >= 0) leafCrab[leaf] = 1;
      }
    }
    return markRaw({
      colors: model.colors,
      shade: model.shade,
      shared: sharedMask(model),
      outline: model.outline,
      crab,
      leafCrab,
      expected: model.expected,
      leafColor: dom.color,
      leafShare: dom.share,
      leafMine: dom.mine,
      leafExpected: dom.expected,
      ...ahead,
    });
  }
  if (marks === null) return null;
  // No queue to colour (a site that hides it): an empty job overlay still carries the forecast.
  const groups = index.groups.length;
  return markRaw({
    colors: new Uint16Array(index.hosts.length),
    leafColor: new Uint16Array(groups),
    leafShare: new Float32Array(groups),
    ...ahead,
  });
});

/** What the map draws in Jobs mode; null in the other modes and until the queue has answered. */
const overlay = computed<Overlay | null>(() => {
  const base = jobColors.value;
  const at = railJob.value;
  if (base === null || at === null || store.index === null) return base;
  return markRaw({ ...base, focus: maskOf(store.index.hosts.length, at.nodes) });
});

// "Where would it land?": the nodes Slurm would give the asked shape, drawn dashed on the map.
const forecastIdx = computed<number[]>(() =>
  store.index !== null && forecast.remote === name.value
    ? forecastNodes(store.index, forecast.answer)
    : [],
);
const forecastDrawn = computed(() =>
  store.index !== null && forecastIdx.value.length > 0
    ? markRaw(forecastMarks(store.index, forecastIdx.value))
    : null,
);
const forecastDefaults = computed(() => defaultForm(store.index));

function askForecast(query: ForecastQuery) {
  void forecast.run(name.value, query);
}

// The job lit from the map's pointer, and the one lit from the rail's: the rail wins.
const mapJob = shallowRef<RunningJob | null>(null);
const railJob = shallowRef<HoveredJob | null>(null);
const lit = computed<ArrayLike<number> | null>(
  () => railJob.value?.nodes ?? mapJob.value?.nodes ?? null,
);
const activeJobId = computed(() => railJob.value?.id ?? mapJob.value?.job.id ?? null);

/** The running job a hover target stands for: the job of a node, the main job of a leaf. */
function jobOfTarget(target: HoverTarget | null): RunningJob | null {
  const model = queue.model;
  if (!jobsOn.value || model === null || target === null) return null;
  if (target.kind === "node") return jobAtNode(model, target.node);
  if (target.kind === "leaf") {
    const at = dominance.value?.job[target.group] ?? -1;
    return at >= 0 ? model.running[at] : null;
  }
  return null;
}

/** What the map's pointer is on: the side panel names the hosts the hover card has no room for. */
const pointed = shallowRef<HoverTarget | null>(null);
const pointedHosts = computed(() => {
  const target = pointed.value;
  const index = store.index;
  if (index === null || (target?.kind !== "leaf" && target?.kind !== "group")) return null;
  const g = index.groups[target.group];
  const hosts = g === undefined ? "" : hostsOf(index, g.ranges, g.count);
  return hosts === "" ? null : { name: groupTitle(index, target.group, null), hosts };
});

function onMapHover(target: HoverTarget | null) {
  pointed.value = target;
  mapJob.value = jobOfTarget(target);
}

function onRailHover(job: HoveredJob | null) {
  railJob.value = job;
}

/** A row of the rail was clicked: a job, an array or a user. */
function selectFromRail(nodes: ArrayLike<number>, mode: SelectMode, label: string) {
  if (!store.selection) return;
  selectNodes(store.selection, nodes, mode, label);
  if (mode !== "subtract") sceneMapRef.value?.frameNodes(nodes);
  store.selectionChanged();
}

function jobText(job: RunningJob): string {
  return `${job.job.id} · ${job.job.mine ? "you" : job.job.user} · ${job.job.name}`;
}

/** The GPUs a job takes on each node, in words; "" when it takes none or does not say. */
function gpuText(job: RunningJob): string {
  const n = gpusPerNode(job.job.gres);
  return n === null ? "" : countOf(n, "GPU");
}

/** Most jobs, and users, a hover card names. */
const CARD_JOBS = 3;

/** Who holds a leaf or a group: its users by the nodes they have in it. */
function holderRows(model: JobModel, group: number): CardRow[] {
  const ranges = store.index!.groups[group].ranges;
  const nodes = new Map<string, number>();
  for (const [from, to] of ranges) {
    for (let n = from; n < to; n++) {
      const seen = new Set<string>();
      for (const job of jobsAtNode(model, n)) {
        const who = job.job.mine ? "you" : job.job.user;
        if (!seen.has(who)) nodes.set(who, (nodes.get(who) ?? 0) + 1);
        seen.add(who);
      }
    }
  }
  const most = [...nodes].sort(
    (a, b) => Number(b[0] === "you") - Number(a[0] === "you") || b[1] - a[1],
  );
  const rows: CardRow[] = most.slice(0, CARD_JOBS).map(([who, n], i) => ({
    label: i === 0 ? "users" : "",
    value: `${who} · ${countOf(n, "node")}`,
  }));
  if (most.length > CARD_JOBS) {
    rows.push({ label: "", value: `+${countOf(most.length - CARD_JOBS, "more user")}` });
  }
  return rows;
}

/** The hover card's job rows. */
function cardExtra(target: HoverTarget): CardRow[] {
  if (trafficOn.value) return trafficRows(target);
  if (!jobsOn.value) return [];
  const model = queue.model;
  const marks = overlay.value;
  if (target.kind === "node") {
    const rows: CardRow[] = [];
    if (model !== null) {
      const jobs = jobsAtNode(model, target.node);
      if (jobs.length === 0) {
        rows.push({
          label: "job",
          value: model.expected[target.node] === 1 ? "planned for a pending job" : "none",
        });
      } else if (jobs.length === 1) {
        rows.push({ label: "job", value: jobText(jobs[0]) });
        const size = [countOf(jobs[0].job.node_count, "node"), gpuText(jobs[0])];
        rows.push({ label: "job size", value: size.filter(Boolean).join(" · ") });
      } else {
        rows.push({ label: "jobs", value: `${jobs.length} share this node` });
        for (const job of jobs.slice(0, CARD_JOBS)) {
          rows.push({ label: "", value: [jobText(job), gpuText(job)].filter(Boolean).join(" · ") });
        }
        if (jobs.length > CARD_JOBS) {
          rows.push({ label: "", value: `+${countOf(jobs.length - CARD_JOBS, "more job")}` });
        }
      }
    }
    if (marks?.forecast?.[target.node] === 1) {
      rows.push({ label: "forecast", value: "a job of this shape would land here" });
    }
    return rows;
  }
  if (target.kind === "leaf" && marks?.leafForecast?.[target.group] === 1) {
    return [{ label: "forecast", value: "a job of this shape might land here" }];
  }
  if ((target.kind === "leaf" || target.kind === "group") && model !== null) {
    return holderRows(model, target.group);
  }
  return [];
}

/** The jobs on a node, for the words on its tile. */
function jobFacts(host: number): FaceJob | null {
  const model = queue.model;
  if (model === null) return null;
  const [first, ...rest] = jobsAtNode(model, host);
  if (first === undefined) return null;
  const { id, name, user, node_count, limit, mine } = first.job;
  return {
    id,
    name,
    user: mine ? "you" : user,
    nodes: node_count,
    elapsed: elapsedAt(first.job, queue.readAt),
    limit: limit ?? null,
    also: rest.map((job) => [jobText(job), gpuText(job)].filter(Boolean).join(" · ")),
  };
}
/** A new function each time the queue is read, so the map draws the tiles again. */
const tileJobs = computed(() => {
  void queue.readAt;
  return queue.model === null ? null : jobFacts.bind(null);
});
/** All the nodes of the job on a node: the map brings them into view. */
function jobNodes(host: number): ArrayLike<number> | null {
  const model = queue.model;
  return model === null ? null : (jobAtNode(model, host)?.nodes ?? null);
}

/** The name under the pointer on the map, shown beside the path. */
const readout = ref("");

// Traffic on the map

const trafficOn = computed(() => mode.value === "traffic");
const trafficActive = computed(() => hasFabric.value && trafficOn.value);
/** The user's pick between measured and estimated; it counts only while that source has data. */
const preferred = ref<TrafficSource | null>(null);

const estimate = computed(() =>
  trafficOn.value && layout.value && store.index
    ? estimateTraffic(store.index, layout.value, queue.model)
    : null,
);
const measured = computed(() => {
  void traffic.version;
  return trafficOn.value && layout.value && store.index
    ? measureTraffic(store.index, layout.value, traffic.answer)
    : null;
});
// A torus has no cable load yet: nothing is drawn, whatever was measured.
const drawable = computed(() => layout.value !== null && layout.value.strategy !== "lattice");
const chosen = computed(() =>
  pickSource(
    drawable.value && (estimate.value?.available ?? false),
    drawable.value && (measured.value?.available ?? false),
    preferred.value,
  ),
);
const source = computed(() => chosen.value.source);
const cableLoad = computed<CableLoad | null>(() => {
  if (!trafficOn.value || !drawable.value) return null;
  if (source.value === "estimated") return estimate.value?.load ?? null;
  // Measured, or none: with no data every cable is dashed.
  return measured.value?.load ?? null;
});
const SOURCE_TAG: Record<TrafficSource, string> = {
  measured: "measured",
  estimated: "estimated, relative to the busiest cable",
  none: "none, no traffic data",
};

/** The hover card's traffic rows for a cable or a node. */
function trafficRows(target: HoverTarget): CardRow[] {
  const m = measured.value;
  const e = estimate.value;
  if (target.kind === "cable") {
    if (source.value === "estimated" && e) {
      return [{ label: "traffic", value: estimateText(e, target.cable) }];
    }
    if (source.value === "measured" && m) {
      return [{ label: "traffic", value: measuredCableText(m, target.cable) }];
    }
    return [{ label: "traffic", value: "no data" }];
  }
  if (target.kind === "node" && source.value === "measured" && m) {
    const nics = m.nics.get(target.node);
    if (!nics) return [{ label: "traffic", value: "not measured" }];
    return nics.map((nic) => ({ label: nic.name, value: `${nicText(nic)} · measured` }));
  }
  return [];
}

// The node view

const nodeHost = computed<string | null>(() => {
  const raw = picker ? localNode.value : route?.query.node;
  const host = Array.isArray(raw) ? raw[0] : raw;
  if (typeof host !== "string" || host === "" || store.index === null) return null;
  return store.index.indexOf.has(host) ? host : null;
});

const nodeRunning = computed<RunningJob | null>(() => {
  const model = queue.model;
  const host = nodeHost.value;
  if (model === null || host === null || store.index === null) return null;
  const at = store.index.indexOf.get(host);
  return at === undefined ? null : jobAtNode(model, at);
});

const nodeJob = computed<NodeJobInfo | null>(() => {
  const job = nodeRunning.value;
  if (job === null) return null;
  const timeLeft = leftAt(job.job, queue.readAt);
  return { id: job.job.id, name: job.job.name, user: job.job.user, timeLeft };
});

/** Every job on the open node, with what it takes of it. */
const nodeJobs = computed<NodeJobRow[]>(() => {
  const model = queue.model;
  const at = nodeHost.value === null ? undefined : store.index?.indexOf.get(nodeHost.value);
  if (model === null || at === undefined) return [];
  return jobsAtNode(model, at).map((job) => ({
    id: job.job.id,
    name: job.job.name,
    user: job.job.mine ? "you" : job.job.user,
    color: job.color,
    share: gpuText(job),
    timeLeft: leftAt(job.job, queue.readAt),
  }));
});

/** The live usage of your own job on the open node, when the queue was asked for it. */
const nodeUsage = computed(() => {
  const job = nodeRunning.value;
  return job !== null && job.job.mine ? usageView(job.job) : null;
});

/** The leaf of the open node, or -1. */
const nodeLeaf = computed(() => {
  const host = nodeHost.value;
  const index = store.index;
  if (host === null || index === null) return -1;
  const at = index.indexOf.get(host);
  return at === undefined ? -1 : index.leafOf[at];
});

/** The leaf's documented facts for the bar above the open node, longest first; empty without `fabric_physical`. */
const nodeLeafFacts = computed(() =>
  store.index === null || nodeLeaf.value < 0 ? [] : leafFactOptions(store.index, nodeLeaf.value),
);

/** How many nodes share each NIC card of the open node's leaf kind (`node_links.shared_by`), or null. */
const nodeSharedBy = computed(() =>
  store.index === null || nodeLeaf.value < 0
    ? null
    : (kindOfGroup(store.index, nodeLeaf.value)?.node_links?.shared_by ?? null),
);

// The move between the map and the interior (lib/fabricNodeZoom.ts): the node's tile grows into
// the sheet and the sheet shrinks back into it. A reduced-motion setting, a window narrow enough
// for the sheet to cover the whole page, and a deep link cut instead.
const zoom = ref<NodeZoom>(ZOOM_CLOSED);
const mapArea = ref<HTMLElement | null>(null);
let zoomTimer: ReturnType<typeof setTimeout> | null = null;

function canAnimate(): boolean {
  return (
    typeof matchMedia === "function" &&
    typeof requestAnimationFrame === "function" &&
    !prefersReducedMotion() &&
    matchMedia("(min-width: 900px)").matches
  );
}

function areaSize(): { w: number; h: number } {
  const el = mapArea.value;
  return { w: el?.clientWidth ?? 0, h: el?.clientHeight ?? 0 };
}

function clearZoomTimer() {
  if (zoomTimer !== null) clearTimeout(zoomTimer);
  zoomTimer = null;
}

const sheetStyle = computed<CSSProperties>(() => ({ ...zoomStyle(zoom.value) }));

function startOpening(at: number) {
  clearZoomTimer();
  if (zoom.value.phase !== "closed") return;
  const area = areaSize();
  const animate = canAnimate() && area.w > 0 && store.index !== null;
  // The camera first: the map's own view flies to the node's tile. A zoom that already got there
  // (the wheel) has nothing to fly, and the sheet grows from the tile where it stands.
  const flown = animate ? (map.value?.flyToNode(at) ?? null) : null;
  const from = flown ?? (animate ? (map.value?.nodeBox(at) ?? null) : null);
  zoom.value = nextZoom(ZOOM_CLOSED, { type: "open", from, area, animate });
  if (zoom.value.phase !== "opening") return;
  // The interior waits at the tile, transparent, while the camera flies; then one frame there, and
  // it fades in and grows to fill the area. The sheet is settled when it has had its time.
  const grow = () => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => (zoom.value = nextZoom(zoom.value, { type: "run" })));
    });
    zoomTimer = setTimeout(() => {
      zoom.value = nextZoom(zoom.value, { type: "settled" });
      zoomTimer = null;
    }, ZOOM_MS + 50);
  };
  if (flown === null) grow();
  else zoomTimer = setTimeout(grow, FLY_MS + 30);
}

let returnFocus: HTMLElement | null = null;

function withNode(query: Record<string, unknown>, host: string | null): LocationQueryRaw {
  const next: Record<string, unknown> = { ...query };
  if (host === null) delete next.node;
  else next.node = host;
  return next as LocationQueryRaw;
}

/** Open the interior of the node at this index of the fabric's node order. */
function openNode(at: number) {
  const host = store.index?.hosts[at];
  if (host === undefined) return;
  if (nodeHost.value === null && typeof document !== "undefined") {
    returnFocus = document.activeElement as HTMLElement | null;
  }
  if (sceneMap.value) {
    // The scene map keeps the map: the docked panel opens beside it and the camera flies to the
    // node's tile once the map has taken the smaller stage size the dock leaves it.
    setNode(host);
    void nextTick(() => {
      const fly = () => {
        if (sceneMap.value && nodeHost.value === host) sceneMapRef.value?.flyToNode(at);
      };
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(fly);
      else fly();
    });
    return;
  }
  if (nodeHost.value === null) startOpening(at);
  setNode(host);
}

/** Put the open node in the URL (page) or keep it here (picker). */
function setNode(host: string | null): Promise<void> {
  if (picker) {
    localNode.value = host;
    return Promise.resolve();
  }
  if (router !== null && route !== null) {
    return router.replace({ query: withNode(route.query, host) }).then(() => undefined);
  }
  return Promise.resolve();
}

/**
 * Leave the node's interior. The interior shrinks into the node's tile, then the camera flies back
 * to where the map was; the node leaves the URL when that is done. `restore` false (a crumb that
 * zooms the map somewhere else itself) leaves the camera alone and cuts.
 */
function closeNode(restore = true) {
  const host = nodeHost.value;
  if (host === null) return;
  if (sceneMap.value) {
    if (restore) sceneMapRef.value?.flyBack();
    else sceneMapRef.value?.forgetFlight();
    finishClose();
    return;
  }
  if (zoom.value.phase === "closing") return;
  const at = store.index?.indexOf.get(host);
  let from: ZoomBox | null = null;
  if (restore && at !== undefined && canAnimate()) {
    from = map.value?.arrivedBox(at) ?? map.value?.nodeBox(at) ?? null;
  }
  clearZoomTimer();
  zoom.value = nextZoom(zoom.value, { type: "close", from, animate: from !== null });
  if (zoom.value.phase === "closing") {
    zoomTimer = setTimeout(() => {
      zoomTimer = null;
      if (map.value?.flyBack(FLY_MS)) zoomTimer = setTimeout(finishClose, FLY_MS + 30);
      else finishClose();
    }, ZOOM_MS + 20);
    return;
  }
  if (restore) map.value?.flyBack(0);
  else map.value?.forgetFlight();
  finishClose();
}

function finishClose(): Promise<void> {
  zoomTimer = null;
  zoom.value = nextZoom(zoom.value, { type: "closed" });
  const done = setNode(null);
  void nextTick(() => {
    returnFocus?.focus?.({ preventScroll: true });
    returnFocus = null;
  });
  return done;
}

/** Close the docked panel but keep the camera where it is (the panel's Close button). */
function closePanelOnly() {
  if (nodeHost.value === null) return;
  if (sceneMap.value) {
    sceneMapRef.value?.forgetFlight();
    finishClose();
    return;
  }
  closeNode();
}

// The queue is polled only while something shows it: Jobs mode (and Traffic mode, whose estimate
// is made from it), or an open node view.
// Zoomed in far enough, the map names the job on each node, in any mode.
const tilesNamed = ref(false);
const queueActive = computed(
  () =>
    hasFabric.value &&
    (jobsOn.value || trafficOn.value || nodeHost.value !== null || tilesNamed.value),
);

// Your own jobs' live usage (`sstat`, `sacct`) is asked for only while Jobs mode is open, or the open
// node is one of your own running jobs.
const usageWanted = computed(
  () => hasFabric.value && (jobsOn.value || (nodeRunning.value?.job.mine ?? false)),
);

function syncQueue() {
  if (queueActive.value) queue.start(name.value, { usage: usageWanted.value });
  else queue.stop();
}

// The pulse is read while the page shows a fabric.
const pulseActive = computed(() => hasFabric.value && !picker);

function syncPulse() {
  if (pulseActive.value) pulse.start(name.value);
  else pulse.stop();
}

// The measurement runs `srun` steps on the cluster: only while the Traffic mode is open.
function syncTraffic() {
  if (trafficActive.value) traffic.start(name.value);
  else traffic.stop();
}

watch(queueActive, syncQueue);
watch(usageWanted, (on) => queue.wantUsage(on));
watch(pulseActive, syncPulse);
watch(trafficActive, syncTraffic);
watch(jobsOn, () => {
  mapJob.value = null;
  railJob.value = null;
});

// "/" jumps to the hostlist box, as in the keyboard rules of the picker; Esc closes the node view.
// In the picker that Esc stops here, so it does not also close the dialog around the workspace.
function onKey(event: KeyboardEvent) {
  if (event.key === "Escape" && nodeHost.value !== null) {
    event.preventDefault?.();
    if (picker) event.stopPropagation?.();
    closeNode();
    return;
  }
  if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return;
  const target = event.target as HTMLElement | null;
  if (target && /^(input|textarea|select)$/i.test(target.tagName)) return;
  event.preventDefault();
  hostlistBox.value?.focus();
}

// Ctrl-Z, Ctrl-Y and Ctrl-Shift-Z in the side panel (the group list is the keyboard way to change
// the selection, so its undo must work there as it does on the map). A text field keeps its own.
function onPanelKey(event: KeyboardEvent) {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
  const target = event.target as HTMLElement | null;
  if (target && /^(input|textarea|select)$/i.test(target.tagName)) return;
  const key = event.key.toLowerCase();
  if (key !== "z" && key !== "y") return;
  event.preventDefault();
  if (key === "y" || event.shiftKey) redo();
  else undo();
}

function start(remote: string) {
  facets.value = NO_FACETS();
  void store.load(remote);
  store.startPolling(remote);
}

onMounted(() => {
  start(name.value);
  warmPainter();
  syncPulse();
  syncQueue();
  syncTraffic();
  if (!picker) window.addEventListener("keydown", onKey);
});

onBeforeUnmount(() => {
  dropWarmPainter();
  if (!picker) window.removeEventListener("keydown", onKey);
  store.stopPolling();
  queue.stop();
  traffic.stop();
  pulse.stop();
  if (copyTimer !== null) clearTimeout(copyTimer);
  barObserver?.disconnect();
  clearZoomTimer();
});

watch(name, (next) => {
  if (!next) return;
  queue.stop();
  traffic.stop();
  pulse.stop();
  forecast.forget(next);
  preferred.value = null;
  start(next);
  syncPulse();
  syncQueue();
  syncTraffic();
});
</script>

<template>
  <section
    class="fabric-view"
    :class="{ picker }"
    data-testid="fabric-workspace"
    @keydown="picker ? onKey($event) : undefined"
  >
    <FabricTopBar
      :remote="name"
      :summary="summaryText"
      :state-time="states ? clockText(store.stateTakenAt) : ''"
      :saved-at="savedAt"
      :mode="mode"
      :panel-open="panelShown"
      :modes="modes"
      :panel-available="panelAvailable"
      :loading="store.status === 'loading'"
      :has-fabric="hasFabric"
      @update:mode="setMode"
      :path="crumbs"
      :readout="sceneMap ? readout : ''"
      :pulse="pulseText"
      :pulse-title="pulseTip"
      :notice="notice"
      :notice-title="pulseNote"
      :notice-warn="!hidden"
      @toggle-panel="panelOpen = !panelOpen"
      @refresh="retry"
      @zoom-to="zoomTo"
    />

    <div v-if="store.status === 'loading' && !store.index" class="fv-loading" role="status">
      <div class="fv-skel" aria-hidden="true"><i v-for="n in 24" :key="n"></i></div>
      <p>Reading the fabric from {{ name }}…</p>
    </div>

    <div
      v-else-if="store.status === 'unavailable' || store.status === 'error'"
      class="fv-message"
      role="alert"
    >
      <p>
        {{
          store.status === "error"
            ? store.error
            : (store.note ?? "This cluster has no fabric to show.")
        }}
      </p>
      <button type="button" class="fv-retry" @click="retry">Try again</button>
    </div>

    <template v-else-if="hasFabric && input && store.index && store.selection && summary">
      <div class="fv-tools">
        <FabricFacets
          v-model:facets="facets"
          :options="options"
          :has-states="states !== null && !store.statePartial"
          :matching="matching"
          :total="store.index.hosts.length"
        />
        <FabricHostlistBox
          ref="hostlistBox"
          :index="store.index"
          :selection="store.selection"
          :version="store.version"
          @changed="changed"
        />
      </div>

      <div class="fv-main">
        <div
          ref="mapArea"
          class="fv-map"
          :class="{ barred: barShown }"
          :style="{ '--bar-h': `${barHeight}px` }"
        >
          <FabricSceneMap
            v-if="sceneMap"
            ref="sceneMapRef"
            :input="input"
            :remote="name"
            :states="states"
            :selection="store.selection"
            :version="store.version"
            :match="mask"
            :partial="store.statePartial"
            :scene="scene"
            :job-facts="tileJobs"
            :job-nodes="jobNodes"
            :mode="mode"
            :source="source"
            :overlay="jobsOn ? overlay : null"
            :lit="jobsOn ? lit : null"
            :cable-load="cableLoad"
            :layout="layout"
            :card-extra="jobsOn || trafficOn ? cardExtra : null"
            @select="changed"
            @hover="onMapHover"
            @open-node="openNode"
            @zoom-path="zoomed = $event"
            @wants-jobs="tilesNamed = $event"
            @readout="readout = $event"
            @no-map="panelOpen = true"
          />
          <FabricMap
            v-else
            ref="map"
            :input="input"
            :states="states"
            :selection="store.selection"
            :version="store.version"
            :match="mask"
            :partial="store.statePartial"
            :layout="layout"
            :overlay="overlay"
            :lit="lit"
            :cable-load="cableLoad"
            :mode="mode"
            :source="source"
            :card-extra="jobsOn || trafficOn ? cardExtra : null"
            @select="changed"
            @hover="onMapHover"
            @open-node="openNode"
            @zoom-path="zoomed = $event"
          />
          <p v-if="trafficOn" class="fv-source" data-testid="traffic-source-tag">
            <span>source</span> {{ SOURCE_TAG[source] }}
          </p>
          <div ref="float" class="fv-float">
            <FabricResultBar
              :parts="parts"
              :mix="summary.states"
              :selected="summary.nodes"
              :undo-label="undoLabel"
              :redo-label="redoLabel"
              :copy-note="copyNote"
              :can-copy="!picker"
              :filter-note="filterNote"
              @copy="copy"
              @undo="undo"
              @redo="redo"
              @clear="clearSelection"
              @select-matching="selectMatching"
            />
          </div>
          <aside
            v-if="nodeHost && !sceneMap"
            class="fv-node level"
            :data-phase="zoom.phase"
            :style="sheetStyle"
            role="dialog"
            aria-label="Node details"
            data-testid="fabric-node"
          >
            <NodeView
              :remote="name"
              :host="nodeHost"
              :index="store.index"
              :job="nodeJob"
              :hint="hint"
              :in-map="true"
              :leaf-facts="nodeLeafFacts"
              :shared-by="nodeSharedBy"
              :usage="nodeUsage"
              @close="closeNode()"
            />
          </aside>
        </div>
        <aside
          v-if="nodeHost && sceneMap"
          class="fv-dock fv-node-docked"
          role="dialog"
          aria-label="Node details"
          data-testid="fabric-node"
        >
          <NodePanel
            :remote="name"
            :host="nodeHost"
            :index="store.index"
            :job="nodeJob"
            :jobs="nodeJobs"
            :hint="hint"
            :shared-by="nodeSharedBy"
            :usage="nodeUsage"
            @back="closeNode()"
            @close="closePanelOnly()"
          />
        </aside>
        <aside
          v-if="panelShown && !dockedNode"
          id="fabric-panel"
          class="fv-panel"
          :class="{ jobs: jobsOn }"
          :aria-label="jobsOn ? 'Jobs' : trafficOn ? 'Traffic' : 'Groups'"
          @keydown="onPanelKey"
        >
          <div class="fv-panel-fill">
            <header class="pf-head">
              <h2 class="pf-title">{{ jobsOn ? "Jobs" : trafficOn ? "Traffic" : "Groups" }}</h2>
            </header>
            <div class="fv-panel-body">
              <template v-if="trafficOn">
                <TrafficPanel
                  :source="source"
                  :both="chosen.both"
                  :estimate="estimate"
                  :measured="measured"
                  :loading="traffic.loading"
                  :error="traffic.error"
                  @pick="preferred = $event"
                />
                <details
                  class="fv-groups"
                  :open="groupsFoldOpen"
                  @toggle="setGroupsFold(($event.target as HTMLDetailsElement).open)"
                >
                  <summary class="pf-sec">Groups</summary>
                  <FabricGroupList
                    :index="store.index"
                    :states="states"
                    :selection="store.selection"
                    :version="store.version"
                    :partial="store.statePartial"
                    :hint="hint"
                    @toggle="groupToggle($event)"
                    @zoom="groupZoom($event)"
                  />
                </details>
              </template>
              <template v-else-if="jobsOn">
                <ForecastBox
                  v-if="!queue.unavailable"
                  class="fv-forecast"
                  :defaults="forecastDefaults"
                  :loading="forecast.loading"
                  :answer="forecast.remote === name ? forecast.answer : null"
                  :error="forecast.error"
                  :known="forecastIdx.length"
                  @ask="askForecast"
                  @clear="forecast.clear()"
                />
                <JobsRail
                  :model="queue.model"
                  :banner="queue.banner"
                  :error="queue.error"
                  :unavailable="queue.unavailable"
                  :loading="queue.loading"
                  :active-id="activeJobId"
                  :read-at="queue.readAt"
                  :nodes="store.index.hosts.length"
                  @hover="onRailHover"
                  @select="selectFromRail"
                />
                <details
                  class="fv-groups"
                  :open="groupsFoldOpen"
                  @toggle="setGroupsFold(($event.target as HTMLDetailsElement).open)"
                >
                  <summary class="pf-sec">Groups</summary>
                  <FabricGroupList
                    :index="store.index"
                    :states="states"
                    :selection="store.selection"
                    :version="store.version"
                    :partial="store.statePartial"
                    :hint="hint"
                    @toggle="groupToggle($event)"
                    @zoom="groupZoom($event)"
                  />
                </details>
              </template>
              <FabricGroupList
                v-else
                :index="store.index"
                :states="states"
                :selection="store.selection"
                :version="store.version"
                :partial="store.statePartial"
                :hint="hint"
                @toggle="groupToggle($event)"
                @zoom="groupZoom($event)"
              />
            </div>
            <footer
              v-if="!jobsOn && !trafficOn && (store.index?.physical || pointedHosts)"
              class="fv-facts"
              data-testid="fabric-facts"
            >
              <p v-if="pointedHosts">
                <b>{{ pointedHosts.name }}</b> {{ pointedHosts.hosts }}
              </p>
              <p v-if="store.index?.physical">
                Network as documented: {{ store.index.physical.source }}
              </p>
            </footer>
          </div>
        </aside>
      </div>
    </template>
  </section>
</template>

<style src="@/styles/fabricPanel.css"></style>

<style scoped>
/* The page fills the window under the app's top bar and above its status bar. Words are in the
   interface font, node names, ids and numbers in mono; three sizes. */
.fabric-view {
  --fs-title: 1rem;
  --fs-body: 0.8125rem;
  --fs-small: var(--t-sm);
  display: flex;
  flex-direction: column;
  min-height: calc(100dvh - 48px - 2.1rem);
  font-family: var(--sans);
  background: var(--bg);
}
/* In the picker dialog the workspace fills the dialog's body, and the links to other pages and the
   page title (the dialog has its own) are left out. */
.fabric-view.picker {
  min-height: 0;
  height: 100%;
}
.fabric-view.picker :deep(.fv-back),
.fabric-view.picker :deep(.fv-title) {
  display: none;
}
.fabric-view.picker .fv-main {
  min-height: 0;
}
.fv-message {
  max-width: 44rem;
  margin: 4rem auto;
  padding: 0 1rem;
  text-align: center;
  color: var(--text2);
}
.fv-message p {
  margin: 0 0 0.75rem;
}
.fv-retry {
  padding: 0.35rem 0.9rem;
  font-family: var(--sans);
  color: var(--text);
  background: var(--bg2);
  border: 1px solid var(--border2);
  border-radius: var(--r);
  cursor: pointer;
}
.fv-retry:hover {
  border-color: var(--accent);
}
/* The outline of the map to come: rows of switch blocks, quietly breathing. */
.fv-loading {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 20px;
  min-height: 320px;
  font-size: var(--fs-small);
  color: var(--text3);
}
.fv-skel {
  display: grid;
  grid-template-columns: repeat(8, 1fr);
  gap: 14px;
  width: min(880px, 88%);
  animation: fv-breathe 1.6s ease-in-out infinite alternate;
}
.fv-skel i {
  height: 48px;
  background: var(--bg1);
  border: 1px solid var(--border);
  border-radius: 4px;
}
@keyframes fv-breathe {
  to {
    opacity: 0.45;
  }
}
@media (prefers-reduced-motion: reduce) {
  .fv-skel {
    animation: none;
  }
}
@media (max-width: 36rem) {
  .fv-skel {
    grid-template-columns: repeat(4, 1fr);
  }
}
.fv-tools {
  display: flex;
  /* One row: turning a filter on adds a link to it, and the map must not move when it does. */
  flex-wrap: nowrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  min-height: 42px;
  padding: 6px 14px;
  border-bottom: 1px solid var(--border);
}
.fv-main {
  position: relative;
  display: flex;
  flex: 1;
  min-height: 320px;
}
.fv-map {
  position: relative;
  flex: 1;
  min-width: 0;
  font-family: var(--mono);
}
.fv-map > :deep(.fabric-map) {
  position: absolute;
  inset: 0;
  height: auto;
}
/* The key floats in the lower left corner, so the canvas has the whole area. */
.fv-map :deep(.fabric-key) {
  position: absolute;
  bottom: 10px;
  left: 10px;
  z-index: 2;
  max-width: calc(100% - 20px);
  min-height: 0;
  padding: 3px 10px;
  gap: 2px 14px;
  font-size: var(--fs-small);
  font-variant-numeric: tabular-nums;
  background: color-mix(in srgb, var(--bg1) 92%, transparent);
  border: 1px solid var(--border);
  border-radius: 6px;
}
.fv-map :deep(.fk-cables) {
  margin-left: 0;
}
/* The source tags stay in the top left corner, clear of the key and the selection bar. */
.fv-map :deep(.fm-tag) {
  top: 10px;
  bottom: auto;
}
/* The selection bar slides over the map's lower edge; the key and the tag step above it. */
.fv-float {
  position: absolute;
  right: 0;
  bottom: 10px;
  left: 0;
  z-index: 4;
  display: flex;
  justify-content: center;
  padding: 0 10px;
  pointer-events: none;
}
.fv-map.barred :deep(.fabric-key),
.fv-map.barred .fv-source {
  bottom: calc(var(--bar-h, 40px) + 16px);
}
/* The side panel is as tall as the map and scrolls inside: a long list never stretches the page.
   Every mode has the same width, so switching modes or opening a node does not resize the map. */
.fv-panel,
.fv-dock {
  position: relative;
  display: flex;
  flex: none;
  flex-direction: column;
  width: clamp(340px, 30vw, 400px);
  min-height: 0;
  font-size: var(--fs-body);
  border-left: 1px solid var(--border);
  background: var(--bg);
}
/* The open node's side panel, docked beside the map: the interior stays on the canvas, the panel
   holds its specs, matrix, job and your own usage. */
.fv-dock {
  overflow: hidden;
}
/* Taken out of the flow: a long list must not stretch the page, and with it the canvas. */
.fv-panel-fill {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
}
.fv-dock > :deep(.np) {
  position: absolute;
  inset: 0;
}
.fv-panel-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}
/* The body sizes itself from the panel, never from its content. */
.fv-panel-body > * {
  flex: none;
}
.fv-facts {
  flex: none;
  max-height: 30%;
  overflow-y: auto;
  padding: 8px 14px;
  border-top: 1px solid var(--border);
  font-size: var(--fs-small);
  color: var(--text3);
  overflow-wrap: anywhere;
}
.fv-facts p {
  margin: 0 0 4px;
}
.fv-facts b {
  font-weight: 600;
  color: var(--text2);
}
.fv-forecast {
  padding: 8px 14px 10px;
  border-bottom: 1px solid var(--border);
}
.fv-groups {
  margin-top: 8px;
}
.fv-groups > summary {
  display: list-item;
  padding-top: 7px;
  cursor: pointer;
  border-top: 1px solid var(--border);
}
/* The node level: the node's interior fills the map's own area, under its leaf switch drawn as a
   bar on top; a full-screen sheet on a narrow window. */
.fv-node {
  position: absolute;
  inset: 0;
  z-index: 7;
  background: var(--bg);
}
@media (max-width: 899.98px) {
  /* Above the app's top bar (z-index 100): the sheet's own header has the Close button. */
  .fv-node {
    position: fixed;
    inset: 0;
    z-index: 110;
    width: auto;
    border-left: 0;
    box-shadow: none;
  }
}
/* The corner tag of the Traffic mode: where the numbers on the cables come from. Low on the right,
   clear of the titles at the top and of the key on the left. */
.fv-source {
  position: absolute;
  right: 12px;
  bottom: 10px;
  z-index: 2;
  margin: 0;
  padding: 3px 8px;
  font-size: var(--fs-small);
  color: var(--text);
  background: var(--bg1);
  border: 1px solid var(--border);
  border-radius: 4px;
  pointer-events: none;
}
.fv-source span {
  margin-right: 4px;
  color: var(--text3);
}
@media (max-width: 56rem) {
  /* No room beside the map: the panel opens over it. */
  .fv-panel,
  .fv-dock {
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    z-index: 6;
    width: min(380px, 100%);
    box-shadow: -8px 0 24px rgba(0, 0, 0, 0.35);
  }
  .fv-tools {
    padding: 6px 10px;
  }
}
@media (max-width: 36rem) {
  .fv-panel,
  .fv-dock {
    width: 100%;
  }
  /* Room for the key under the map on a phone; only its own width. */
  .fv-main {
    min-height: 420px;
  }
  .fv-map :deep(.fabric-key) {
    right: 10px;
    gap: 0 10px;
  }
}
</style>
