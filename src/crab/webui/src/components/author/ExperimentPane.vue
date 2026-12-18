<script setup lang="ts">
// EXPERIMENT: name/description, placement (global layout or a per-experiment
// override) and run-setting overrides (both under "Advanced"), the app flow
// diagram, and the apps editor. `expIndex` is the only piece of shared
// selection state passed in (owned by AuthorView); `sourceCluster` is also shared
// (Basics reads it, this pane is where it gets picked), everything else is local
// or store-direct.
import { computed, ref, watch } from "vue";
import { useAuthorStore } from "@/stores/author";
import { useRemotesStore } from "@/stores/remotes";
import { useCatalogStore } from "@/stores/catalog";
import type { Wrapper } from "@/api/types";
import { cloneLayout, emptyApp, flowForest, hasLayout, hasLocalOverrides } from "@/lib/config";
import { sliceColor } from "@/lib/slices";
import { advancedOpenOnLoad } from "@/lib/experimentAdvanced";
import { wrapperSummaryLink } from "@/lib/wrapperTree";
import LayoutEditor from "@/components/LayoutEditor.vue";
import OptionsFields from "@/components/OptionsFields.vue";
import FlowChain from "@/components/FlowChain.vue";
import ConfirmButton from "@/components/ConfirmButton.vue";
import AppCard from "@/components/author/AppCard.vue";
import WrapperPickerModal from "@/components/author/WrapperPickerModal.vue";

const props = defineProps<{
  expIndex: number;
  sourceCluster: string;
}>();
const emit = defineEmits<{
  "update:sourceCluster": [string];
  "remove-experiment": [number];
}>();

const store = useAuthorStore();
const remotes = useRemotesStore();
const catalog = useCatalogStore();
const d = store.draft;

const sel = computed(() => d.experiments[props.expIndex]);

const connectedClusters = computed(() =>
  remotes.items.filter((r) => r.connected).map((r) => r.name),
);
const sourceClusterModel = computed({
  get: () => props.sourceCluster,
  set: (name: string) => emit("update:sourceCluster", name),
});

// "Advanced" (layout + run-setting overrides) is closed unless the experiment
// already carries something there; picking another experiment re-evaluates it.
const advancedOpen = ref(false);
watch(
  () => props.expIndex,
  () => {
    const e = sel.value;
    advancedOpen.value = e ? advancedOpenOnLoad(e) : false;
  },
  { immediate: true },
);
function onAdvancedToggle(ev: Event): void {
  advancedOpen.value = (ev.target as HTMLDetailsElement).open;
}

// Node groups an app may target = the EFFECTIVE layout for the selected
// experiment (its local override when set, otherwise the global layout).
const effectiveLayout = computed(() => {
  const e = sel.value;
  return e && e.overrideLayout ? e.layout : d.layout;
});

// Every named group of the effective layout, paired with a colour (colour
// index = position in the full groups list, matching LayoutEditor).
const layoutGroups = computed(() =>
  effectiveLayout.value.groups
    .map((g, i) => ({
      name: g.name.trim(),
      color: sliceColor(i),
      nodes: g.nodes.trim(),
      share: g.share.trim(),
    }))
    .filter((g) => g.name),
);
const groupNames = computed(() => layoutGroups.value.map((g) => g.name));
function colorForGroup(name: string): string {
  return layoutGroups.value.find((g) => g.name === name)?.color ?? "var(--text3)";
}
// Mini placement-bar widths (%), a display approximation: node counts when
// every group has one, else shares, else an equal division.
const miniGroups = computed(() => {
  const gs = layoutGroups.value;
  const n = gs.length;
  if (!n) return [{ color: "var(--text3)", width: 100 }];
  const counts = gs.map((g) => {
    const value = parseInt(g.nodes, 10);
    return Number.isFinite(value) && value > 0 ? value : null;
  });
  if (counts.every((value): value is number => value !== null)) {
    const total = counts.reduce((sum, value) => sum + value, 0);
    return gs.map((g, i) => ({ color: g.color, width: (counts[i] / total) * 100 }));
  }
  const shares = gs.map((g) => {
    const value = Number(g.share);
    return g.share && Number.isFinite(value) && value > 0 ? value : null;
  });
  if (shares.every((value): value is number => value !== null)) {
    const total = shares.reduce((sum, value) => sum + value, 0);
    return gs.map((g, i) => ({ color: g.color, width: (shares[i] / total) * 100 }));
  }
  return gs.map((g) => ({ color: g.color, width: 100 / n }));
});

// Says what the bar is, for a screen reader and the hover title.
const miniLabel = computed(() =>
  groupNames.value.length
    ? "How the job's nodes are split between the layout groups, one colour per group"
    : "No layout groups: the job's nodes are not split",
);

// "active" for the run-settings block only; the layout override has its own
// inherited/override badge on the placement summary card.
const overridesActive = computed(() => {
  const e = sel.value;
  if (!e) return false;
  return hasLocalOverrides(e);
});

const flow = computed(() =>
  sel.value ? flowForest(sel.value.apps, effectiveLayout.value, d.numnodes) : [],
);

function toggleOverride(): void {
  const e = sel.value;
  if (!e) return;
  if (!e.overrideLayout && !hasLayout(e.layout)) {
    // Fork from the current global layout instead of starting blank, so the
    // editor opens pre-filled with what the user already sees globally. The
    // job-only fields are stripped: an experiment layout cannot use them.
    e.layout = cloneLayout(d.layout, true);
  }
  e.overrideLayout = !e.overrideLayout;
}
function addApp() {
  sel.value?.apps.push(emptyApp());
}
function removeApp(i: number) {
  sel.value?.apps.splice(i, 1);
}
function otherIndices(self: number): number[] {
  return (sel.value?.apps ?? []).map((_, j) => j).filter((j) => j !== self);
}

// -- Wrapper picker (searchable overlay over the cluster catalog) ----------
const showWrapper = ref(false);
const wrapperFor = ref<number | null>(null);

type WrapperOrigin = "host" | "remote" | "both";
type TaggedWrapper = Wrapper & { origin: WrapperOrigin };

// The host catalog always loads (no connection needed); the remote catalog
// needs a connected cluster. The store caches a loaded catalog, the busy flags
// stop a second request while one is in flight.
function ensureCatalogs() {
  if (!catalog.localBusy) catalog.loadLocalBenchmarks();
  const cluster = props.sourceCluster;
  if (cluster && !catalog.busy[cluster]) catalog.loadBenchmarks(cluster);
}
function openWrapperPicker(appIndex: number) {
  wrapperFor.value = appIndex;
  showWrapper.value = true;
  // Without a connected cluster the picker still opens so the user can force
  // a free path via "+ Add" or pick a host-only wrapper.
  ensureCatalogs();
}
// "About this wrapper" needs the catalogs too, so a reopened experiment with a
// wrapper path loads them without waiting for the picker.
const hasWrapperPath = computed(() => !!sel.value?.apps.some((a) => a.path.trim()));
watch(
  [hasWrapperPath, () => props.sourceCluster],
  () => {
    if (hasWrapperPath.value) ensureCatalogs();
  },
  { immediate: true },
);
const localWrappers = computed(() => catalog.localBenchmarks?.wrappers ?? []);
const remoteWrappers = computed(() => catalog.benchmarks[props.sourceCluster]?.wrappers ?? []);
const wrapperCatalogBusy = computed(
  () => catalog.localBusy || (!!props.sourceCluster && !!catalog.busy[props.sourceCluster]),
);
// Merged by relpath: present on the host, the remote, or both. Matching by
// relpath assumes both sides are the same crab repo checkout (possibly a
// different branch/commit), a reasonable identity key for a wrapper file.
const wrappers = computed<TaggedWrapper[]>(() => {
  const byPath = new Map<string, TaggedWrapper>();
  for (const w of localWrappers.value) byPath.set(w.relpath, { ...w, origin: "host" });
  for (const w of remoteWrappers.value) {
    const onHost = byPath.has(w.relpath);
    byPath.set(w.relpath, { ...w, origin: onHost ? "both" : "remote" });
  }
  return [...byPath.values()];
});
function originOf(relpath: string): WrapperOrigin | null {
  return wrappers.value.find((w) => w.relpath === relpath)?.origin ?? null;
}
/** Non-blocking heads-up when a chosen wrapper isn't on the currently targeted remote. */
function wrapperWarning(relpath: string): string {
  if (!relpath.trim() || !props.sourceCluster) return "";
  if (originOf(relpath) === "host") {
    return `Not found on ${props.sourceCluster}, running there may fail unless this wrapper is synced.`;
  }
  return "";
}
function wrapperLink(relpath: string): string | null {
  return wrapperSummaryLink(
    relpath,
    props.sourceCluster,
    remoteWrappers.value.map((w) => w.relpath),
    localWrappers.value.map((w) => w.relpath),
  );
}
function chooseWrapper(relpath: string) {
  const e = sel.value;
  if (e && wrapperFor.value !== null && e.apps[wrapperFor.value]) {
    e.apps[wrapperFor.value].path = relpath;
  }
  showWrapper.value = false;
  wrapperFor.value = null;
}
</script>

<template>
  <div v-if="sel" class="exp-edit">
    <label>Experiment name <input v-model="sel.name" /></label>
    <label>Description <input v-model="sel.description" placeholder="optional note" /></label>
  </div>

  <!-- Advanced: placement (the layout this experiment's apps attach to,
       inherited from the global layout unless overridden here) and the
       per-experiment run-setting overrides (local_options). Closed by default,
       open on load when the experiment already has something in it. -->
  <details v-if="sel" class="adv" :open="advancedOpen" @toggle="onAdvancedToggle">
    <summary class="adv-head">
      <svg class="chev" :class="{ open: advancedOpen }" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M9 6l6 6-6 6" />
      </svg>
      <span class="adv-title">Advanced</span>
    </summary>
    <div class="adv-body">
      <div class="place-section">
        <div class="seclabel">Placement</div>
        <div class="place">
          <span class="mini" role="img" :aria-label="miniLabel" :title="miniLabel">
            <i
              v-for="(m, mi) in miniGroups"
              :key="mi"
              :style="{ background: m.color, width: m.width + '%' }"
            />
          </span>
          <span v-if="groupNames.length" class="txt">
            Uses {{ sel.overrideLayout ? "its own" : "the global" }} layout:
            <b>{{ groupNames.join(" / ") }}</b
            >, order <b>{{ effectiveLayout.order }}</b>
          </span>
          <span v-else class="txt">No layout: even blocks.</span>
          <span class="inh" :class="{ over: sel.overrideLayout }">{{
            sel.overrideLayout ? "override" : "inherited"
          }}</span>
          <span class="spacer" />
          <button class="btn" @click="toggleOverride">
            {{ sel.overrideLayout ? "Reset layout" : "Customize layout" }}
          </button>
        </div>
        <LayoutEditor v-if="sel.overrideLayout" :layout="sel.layout" scope="experiment" />
      </div>

      <div class="ov-block">
        <div class="seclabel">
          Override run settings
          <span v-if="overridesActive" class="ov-badge">active</span>
        </div>
        <div class="ov-body">
          <label class="ov-ppn"
            >Processes per node
            <input v-model="sel.ppn" placeholder="inherit (global)" inputmode="numeric" />
          </label>
          <OptionsFields :options="sel.options" unset-label="inherit" />
        </div>
      </div>
    </div>
  </details>

  <!-- App flow: a dependency tree. Roots run together; an arrow points
       from an app to each app that starts after it. Colour = layout group. -->
  <div v-if="sel && sel.apps.length" class="flow">
    <div class="flow-roots">
      <FlowChain v-for="root in flow" :key="root.index" :node="root" />
    </div>
  </div>

  <!-- Which cluster's wrappers the app picker lists (only a choice with several connected) -->
  <div v-if="sel && connectedClusters.length > 1" class="wrapper-source">
    <label
      >Wrappers from
      <select v-model="sourceClusterModel">
        <option v-for="c in connectedClusters" :key="c" :value="c">{{ c }}</option>
      </select>
    </label>
  </div>

  <!-- Apps -->
  <div v-if="sel" class="apps">
    <AppCard
      v-for="(app, i) in sel.apps"
      :key="i"
      :app="app"
      :index="i"
      :other-indices="otherIndices(i)"
      :group-names="groupNames"
      :color-for-group="colorForGroup"
      :wrapper-warning="wrapperWarning"
      :wrapper-link="wrapperLink"
      @remove="removeApp(i)"
      @open-wrapper-picker="openWrapperPicker(i)"
    />
    <button class="btn" @click="addApp">+ Add app</button>
  </div>

  <ConfirmButton
    v-if="sel"
    v-slot="{ trigger }"
    class="remove-exp"
    :label="sel.name || 'this experiment'"
    @confirm="emit('remove-experiment', expIndex)"
  >
    <button class="btn danger" @click="trigger">Remove experiment</button>
  </ConfirmButton>

  <WrapperPickerModal
    v-if="showWrapper"
    :wrappers="wrappers"
    :source-cluster="sourceCluster"
    :busy="wrapperCatalogBusy"
    @choose="chooseWrapper"
    @close="showWrapper = false"
  />
</template>

<style scoped>
.btn {
  background: var(--bg2);
  border: 1px solid var(--border);
  color: var(--text);
  border-radius: var(--r);
  padding: 0.35rem 0.8rem;
  cursor: pointer;
  font-family: var(--sans);
}
.btn:hover:not(:disabled) {
  border-color: var(--accent);
}
.btn.danger {
  border-color: var(--danger);
  color: var(--danger);
}
.btn.danger:hover:not(:disabled) {
  background: var(--danger);
  color: var(--text);
}

input,
textarea,
select {
  background: var(--bg2);
  border: 1px solid var(--border);
  color: var(--text);
  border-radius: var(--r);
  padding: 0.35rem 0.5rem;
  font-family: var(--mono);
  font-size: var(--t-md);
}
input:focus,
textarea:focus,
select:focus {
  outline: none;
  border-color: var(--accent);
}

/* Experiment editor */
.exp-edit {
  display: flex;
  flex-direction: column;
  gap: 0.9rem;
  max-width: 38rem;
}
.exp-edit label {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  color: var(--text2);
  font-size: var(--t-md);
}

/* App flow diagram (nodes + edges live in FlowChain.vue) */
.flow {
  overflow-x: auto;
  border: 1px solid var(--border);
  border-radius: var(--r);
  padding: 0.75rem;
  background: var(--bg2);
}
.flow-roots {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
  align-items: flex-start;
  width: max-content;
}

/* Wrapper source select */
.wrapper-source label {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  color: var(--text2);
  font-size: var(--t-sm);
}

/* Apps — clearly separated cards */
.apps {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}
.remove-exp {
  align-self: flex-start;
}

/* Placement summary card (ported from the approved integration.html mockup) */
.place-section {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}
.seclabel {
  font-family: var(--sans);
  font-size: var(--t-xs);
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text3);
  font-weight: 700;
}
.place {
  border: 1px solid var(--border);
  border-radius: var(--r);
  background: var(--bg2);
  padding: 0.6rem 0.85rem;
  display: flex;
  align-items: center;
  gap: 0.7rem;
  flex-wrap: wrap;
}
.place .mini {
  display: flex;
  height: 20px;
  width: 120px;
  border-radius: 4px;
  overflow: hidden;
  border: 1px solid var(--border);
  flex-shrink: 0;
}
.place .mini i {
  display: block;
  font-style: normal;
}
.place .txt {
  font-family: var(--sans);
  font-size: var(--t-sm);
  color: var(--text2);
}
.place .txt b {
  color: var(--text);
}
.place .inh {
  font-family: var(--sans);
  font-size: var(--t-xs);
  color: var(--text3);
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 0.05rem 0.45rem;
  white-space: nowrap;
}
.place .inh.over {
  color: var(--accent);
  border-color: var(--accent);
}
.place .spacer {
  flex: 1;
}

/* Advanced: placement + run-setting overrides in one disclosure */
.adv {
  border: 1px solid var(--border);
  border-radius: var(--r2);
  background: var(--bg2);
}
.adv[open] {
  border-color: var(--accent);
}
.adv-head {
  display: flex;
  align-items: center;
  gap: 0.55rem;
  cursor: pointer;
  padding: 0.7rem 0.9rem;
  color: var(--text);
  font-family: var(--sans);
  font-size: var(--t-md);
  list-style: none;
}
.adv-head::-webkit-details-marker {
  display: none;
}
.adv-head:hover {
  background: var(--bg1);
  border-radius: var(--r2);
}
.chev {
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
  color: var(--text3);
  transition: transform 0.12s ease;
}
.chev.open {
  transform: rotate(90deg);
  color: var(--accent);
}
.adv-title {
  font-weight: 600;
}
.adv-body {
  display: flex;
  flex-direction: column;
  gap: 1.1rem;
  padding: 0 0.9rem 0.9rem;
}
.ov-block {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}
.ov-badge {
  font-size: var(--t-xs);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--accent);
  border: 1px solid var(--accent);
  border-radius: 999px;
  padding: 0 0.4rem;
  margin-left: 0.4rem;
}
.ov-body {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}
.ov-ppn {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  max-width: 12rem;
  color: var(--text2);
  font-size: var(--t-sm);
}
</style>
