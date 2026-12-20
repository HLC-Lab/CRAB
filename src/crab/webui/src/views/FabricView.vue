<script setup lang="ts">
// The fabric page of one remote (/remotes/:name/fabric): the switch tree and nodes on a map, the
// facets that dim it, the hostlist box and the result bar that read and write the one node
// selection, and the group list in a side panel. The page owns no data of its own: the fabric,
// the polled node states and the selection live in `stores/fabric.ts`; the logic of the controls
// is in `lib/fabricFacets.ts`. The mode (State, Jobs, Traffic) lives in the URL as `?mode=`.
import { computed, markRaw, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useRoute, useRouter, type LocationQueryRaw } from "vue-router";
import FabricFacets from "@/components/fabric/FabricFacets.vue";
import FabricGroupList from "@/components/fabric/FabricGroupList.vue";
import FabricHostlistBox from "@/components/fabric/FabricHostlistBox.vue";
import FabricMap from "@/components/fabric/FabricMap.vue";
import FabricResultBar from "@/components/fabric/FabricResultBar.vue";
import FabricTopBar from "@/components/fabric/FabricTopBar.vue";
import {
  NO_FACETS,
  copyHostlist,
  countMask,
  fabricCounts,
  facetMask,
  facetOptions,
  hasLiveState,
  modeFromQuery,
  withMode,
  summarizeSelection,
  summaryLine,
  clockText,
  dateText,
  summaryParts,
  type FabricMode,
  type Facets,
} from "@/lib/fabricFacets";
import type { LayoutInput } from "@/lib/fabricLayout";
import { layoutInputOf } from "@/lib/fabricMapCard";
import { useFabricStore } from "@/stores/fabric";

const route = useRoute();
const router = useRouter();
const store = useFabricStore();

const name = computed(() => String(route.params.name ?? ""));
const mode = computed(() => modeFromQuery(route.query.mode));

// The side panel opens by default where there is room beside the map, and whenever a mode that
// shows its note there is chosen.
const panelOpen = ref(
  mode.value !== "state" || (typeof window !== "undefined" && window.innerWidth >= 900),
);
const facets = ref<Facets>(NO_FACETS());
const copyNote = ref("");
const hostlistBox = ref<InstanceType<typeof FabricHostlistBox> | null>(null);
const map = ref<InstanceType<typeof FabricMap> | null>(null);
let copyTimer: ReturnType<typeof setTimeout> | null = null;

const hasFabric = computed(() => store.status === "ready" && store.index !== null);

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

const counts = computed(() =>
  store.index ? fabricCounts(store.index, store.answer?.fabric?.layout_hint) : null,
);

const summaryText = computed(() => (counts.value ? summaryLine(counts.value) : ""));
const savedAt = computed(() => (store.fromCache ? dateText(store.cachedAt) : ""));

// A state answer that names no node (a preset without Slurm) is no live state at all.
const states = computed(() => (hasLiveState(store.states) ? store.states : null));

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
  void router.replace({ query: withMode(route.query, next) as LocationQueryRaw });
  if (next !== "state") panelOpen.value = true;
}

function retry() {
  void store.load(name.value, { refresh: true });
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

// "/" jumps to the hostlist box, as in the keyboard rules of the picker.
function onKey(event: KeyboardEvent) {
  if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return;
  const target = event.target as HTMLElement | null;
  if (target && /^(input|textarea|select)$/i.test(target.tagName)) return;
  event.preventDefault();
  hostlistBox.value?.focus();
}

function start(remote: string) {
  facets.value = NO_FACETS();
  void store.load(remote);
  store.startPolling(remote);
}

onMounted(() => {
  start(name.value);
  window.addEventListener("keydown", onKey);
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKey);
  store.stopPolling();
  if (copyTimer !== null) clearTimeout(copyTimer);
});

watch(name, (next) => {
  if (next) start(next);
});

const MODE_NOTE: Record<FabricMode, string> = {
  state: "",
  jobs: "Jobs on the map come in the next step.",
  traffic: "Traffic on the map comes in the next step.",
};
</script>

<template>
  <section class="fabric-view">
    <FabricTopBar
      :remote="name"
      :summary="summaryText"
      :state-time="states ? clockText(store.stateTakenAt) : ''"
      :saved-at="savedAt"
      :mode="mode"
      :panel-open="panelOpen"
      :loading="store.status === 'loading'"
      :has-fabric="hasFabric"
      @update:mode="setMode"
      @toggle-panel="panelOpen = !panelOpen"
      @refresh="retry"
    />

    <p v-if="store.status === 'loading' && !store.index" class="fv-message" role="status">
      Reading the fabric from {{ name }}…
    </p>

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
      <p v-if="states === null && (store.stateNote || store.stateError)" class="fv-notice">
        {{ store.stateNote ?? store.stateError }}
      </p>

      <div class="fv-tools">
        <FabricFacets
          v-model:facets="facets"
          :options="options"
          :has-states="states !== null"
          :matching="matching"
          :total="store.index.hosts.length"
          @select-matching="selectMatching"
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
        <div class="fv-map">
          <FabricMap
            ref="map"
            :input="input"
            :states="states"
            :selection="store.selection"
            :version="store.version"
            :match="mask"
            @select="changed"
          />
        </div>
        <aside v-if="panelOpen" id="fabric-panel" class="fv-panel" aria-label="Groups">
          <div class="fv-panel-body">
            <p v-if="MODE_NOTE[mode]" class="fv-soon" data-testid="fabric-mode-note">
              {{ MODE_NOTE[mode] }}
            </p>
            <FabricGroupList
              :index="store.index"
              :states="states"
              :selection="store.selection"
              :version="store.version"
              @toggle="map?.toggleGroup($event)"
              @zoom="map?.zoomToGroup($event)"
            />
          </div>
        </aside>
      </div>

      <FabricResultBar
        :parts="parts"
        :mix="summary.states"
        :selected="summary.nodes"
        :undo-label="undoLabel"
        :redo-label="redoLabel"
        :copy-note="copyNote"
        @copy="copy"
        @undo="undo"
        @redo="redo"
        @clear="clearSelection"
      />
    </template>
  </section>
</template>

<style scoped>
/* The page fills the window under the app's top bar and above its status bar. */
.fabric-view {
  display: flex;
  flex-direction: column;
  min-height: calc(100dvh - 48px - 2.1rem);
  background: var(--bg);
}
.fv-message {
  max-width: 44rem;
  margin: 2rem auto;
  padding: 0 1rem;
  color: var(--text2);
}
.fv-message p {
  margin: 0 0 0.75rem;
}
.fv-retry {
  padding: 0.35rem 0.8rem;
  font-family: var(--mono);
  color: var(--text);
  background: var(--bg2);
  border: 1px solid var(--border);
  border-radius: var(--r);
  cursor: pointer;
}
.fv-retry:hover {
  border-color: var(--accent);
}
.fv-notice {
  margin: 0;
  padding: 6px 14px;
  font: var(--t-sm) var(--mono);
  color: var(--text3);
  border-bottom: 1px solid var(--border);
}
.fv-tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 18px;
  padding: 8px 14px 10px;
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
}
.fv-map > :deep(.fabric-map) {
  position: absolute;
  inset: 0;
  height: auto;
}
/* The panel is as tall as the map and scrolls inside: a long group list never stretches the page. */
.fv-panel {
  position: relative;
  flex: none;
  width: 340px;
  border-left: 1px solid var(--border);
  background: var(--bg);
}
.fv-panel-body {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  padding: 10px;
  overflow-y: auto;
}
.fv-soon {
  margin: 0 0 10px;
  padding: 8px 10px;
  font: var(--t-sm) var(--mono);
  color: var(--text2);
  background: var(--bg1);
  border: 1px solid var(--border);
  border-radius: 4px;
}
@media (max-width: 56rem) {
  /* No room beside the map: the panel opens over it. */
  .fv-panel {
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    z-index: 6;
    width: min(340px, 100%);
    box-shadow: -8px 0 24px rgba(0, 0, 0, 0.35);
  }
  .fv-tools {
    padding: 8px 10px;
  }
}
@media (max-width: 36rem) {
  /* Room for the key strip under the map on a phone. */
  .fv-main {
    min-height: 420px;
  }
}
</style>
