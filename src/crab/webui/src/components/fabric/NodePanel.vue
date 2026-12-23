<script setup lang="ts">
// The side panel of an open node in the scene map: its specs, the raw GPU/NIC matrix, the job on
// the node and your own job's live usage. The hardware diagram itself is drawn on the map canvas in
// the node's tile (lib/fabricSceneNode.ts), so this panel holds no SVG: it is the detail text that
// LeafNodeView used to fill; NodeView keeps its SVG for the old map until step Q6.
import { computed, onMounted, ref, watch } from "vue";
import type { FabricIndex } from "@/lib/fabricIndex";
import { STATE_ORDER } from "@/lib/fabricIndex";
import { groupTitle } from "@/lib/fabricNames";
import {
  buildNodeModel,
  formatKb,
  matrixView,
  type NodeJobInfo,
  type NodeJobRow,
} from "@/lib/nodeLayout";
import { publishNodeAnswer } from "@/lib/stage/nodeModels";
import { countsOf, probeLine } from "@/lib/nodeText";
import { factGroups } from "@/lib/nodeFacts";
import { memoryShare, usageLine, type UsageView } from "@/lib/jobUsage";
import { useNodeDetailStore } from "@/stores/nodeDetail";
import NodeMatrix from "./NodeMatrix.vue";

const props = defineProps<{
  remote: string;
  host: string;
  index?: FabricIndex | null;
  hint?: string | null;
  job?: NodeJobInfo | null;
  /** Every job of the queue on this node: a shared node lists them all. */
  jobs?: NodeJobRow[];
  usage?: UsageView | null;
  sharedBy?: number | null;
  initialMatrix?: boolean;
}>();

const emit = defineEmits<{ back: []; close: [] }>();

const store = useNodeDetailStore();
const entry = computed(() => store.entry(props.remote, props.host));

function ensure() {
  void store.load(props.remote, props.host);
}
onMounted(ensure);
watch(() => [props.remote, props.host], ensure);

// The map draws the opened node from the same answer this panel reads.
watch(
  () => [props.index, props.host, entry.value.answer] as const,
  ([index, host, answer]) => {
    if (index != null && answer !== null) publishNodeAnswer(index, host, answer);
  },
  { immediate: true },
);

const showMatrix = ref(props.initialMatrix ?? false);
watch(
  () => props.host,
  () => {
    showMatrix.value = false;
  },
);

const leaf = computed<string | null>(() => {
  const index = props.index;
  if (index == null) return null;
  const i = index.indexOf.get(props.host);
  if (i === undefined) return null;
  const g = index.leafOf[i];
  return g === -1 || g === undefined ? null : groupTitle(index, g, props.hint);
});
const unavailable = computed(() => entry.value.answer?.available === false);
const unavailableNotes = computed(() => {
  const notes = entry.value.answer?.notes ?? [];
  return notes.length > 0 ? notes : ["No details are available for this node."];
});
const model = computed(() =>
  entry.value.answer !== null && !unavailable.value
    ? buildNodeModel(entry.value.answer, {
        leaf: leaf.value,
        host: props.host,
        hosts: props.index?.hosts,
      })
    : null,
);
const matrix = computed(() => (model.value !== null ? matrixView(model.value) : null));
const matrixOn = computed(() => showMatrix.value && matrix.value !== null);

function stateColor(state: string | null): string {
  return state !== null && (STATE_ORDER as readonly string[]).includes(state)
    ? `var(--fab-${state})`
    : "var(--fab-other)";
}

const jobInfo = computed<NodeJobInfo | null>(() => props.job ?? model.value?.job ?? null);

/** How many jobs of a shared node show before the rest is behind a button. */
const JOBS_SHOWN = 6;
const allJobs = ref(false);
const sharing = computed(() => ((props.jobs?.length ?? 0) > 1 ? props.jobs! : []));
const listed = computed(() => (allJobs.value ? sharing.value : sharing.value.slice(0, JOBS_SHOWN)));
watch(
  () => props.host,
  () => (allJobs.value = false),
);
const usageText = computed(() => (props.usage ? usageLine(props.usage) : ""));
const memShare = computed(() => memoryShare(props.usage ?? null, model.value?.totalMemKb ?? null));
const memTitle = computed(() =>
  memShare.value === null || props.usage == null || model.value?.totalMemKb == null
    ? ""
    : `Peak memory ${props.usage.peak} of ${formatKb(model.value.totalMemKb)} on the node`,
);
const counts = computed(() => (model.value !== null ? countsOf(model.value) : ""));
const probe = computed(() => (model.value !== null ? probeLine(model.value) : ""));
const missing = computed(() => {
  const m = model.value;
  if (m === null) return [];
  return [...m.missing, ...m.notes];
});

const groups = computed(() =>
  model.value === null ? [] : factGroups(model.value, props.sharedBy),
);
</script>

<template>
  <section class="np" :aria-label="`Node ${host}`" data-testid="node-panel">
    <header class="np-head pf-head">
      <h2 class="np-title pf-title">{{ host }}</h2>
      <span v-if="model !== null" class="np-state">
        <i :style="{ background: stateColor(model.state) }"></i>{{ model.state ?? "state unknown" }}
      </span>
      <p v-if="model !== null" class="np-counts">{{ counts }}</p>
      <span v-if="entry.refreshing" class="np-busy" role="status">Refreshing…</span>
      <button type="button" class="np-btn" title="Back to the map (Esc)" @click="emit('back')">
        Back
      </button>
      <button
        type="button"
        class="np-btn"
        :aria-pressed="matrixOn ? 'true' : 'false'"
        :disabled="matrix === null"
        :title="matrix === null ? 'The probe has no nvidia-smi topo -m table for this node' : ''"
        @click="showMatrix = !showMatrix"
      >
        Matrix
      </button>
      <button
        type="button"
        class="np-btn"
        :disabled="entry.refreshing || entry.status === 'loading'"
        title="Ask the cluster again"
        @click="store.refresh(remote, host)"
      >
        Refresh
      </button>
      <button type="button" class="np-btn" aria-label="Close node view" @click="emit('close')">
        Close
      </button>
    </header>

    <div v-if="model !== null" class="np-strip">
      <span v-if="model.documented" class="np-tag" data-testid="node-documented">
        documented, not measured
      </span>
      <div v-if="sharing.length > 0" class="np-jobs" data-testid="node-jobs">
        <span>{{ sharing.length }} jobs share this node</span>
        <ul>
          <li v-for="j in listed" :key="j.id">
            <i :style="{ background: `var(--fab-job-${j.color})` }" aria-hidden="true"></i>
            <em>{{ j.id }}</em>
            <span>{{ j.user }}</span>
            <span class="np-name" :title="j.name">{{ j.name }}</span>
            <span>{{ j.share }}</span>
            <span>{{ j.timeLeft ? `${j.timeLeft} left` : "" }}</span>
          </li>
        </ul>
        <button
          v-if="sharing.length > listed.length"
          type="button"
          class="np-btn"
          @click="allJobs = true"
        >
          +{{ sharing.length - listed.length }} more
        </button>
      </div>
      <span v-else-if="jobInfo !== null" class="np-job">
        <em>job {{ jobInfo.id }}</em> · {{ jobInfo.name }}
        <template v-if="jobInfo.user"> · {{ jobInfo.user }}</template>
        <template v-if="jobInfo.timeLeft"> · {{ jobInfo.timeLeft }} left</template>
      </span>
      <span v-else class="np-none">no job of yours</span>
      <span v-if="usageText !== ''" class="np-usage" data-testid="node-usage">
        {{ usageText }}
        <span
          v-if="memShare !== null"
          class="np-mem"
          role="img"
          :aria-label="memTitle"
          :title="memTitle"
          data-testid="node-mem"
          ><i :style="{ width: `${Math.max(2, Math.round(memShare * 100))}%` }"></i
        ></span>
      </span>
      <span v-if="model.leaf" class="np-leaf">{{ model.leaf }}</span>
    </div>

    <div v-if="model !== null && missing.length > 0" class="np-missing">
      <p v-for="n in missing" :key="n" class="np-note">{{ n }}</p>
    </div>
    <p v-if="entry.error !== null && entry.answer !== null" class="np-stale" role="alert">
      Could not refresh: {{ entry.error }}. Showing the last answer.
    </p>

    <div class="np-body">
      <p
        v-if="entry.status === 'idle' || entry.status === 'loading'"
        class="np-state-msg"
        role="status"
      >
        Loading {{ host }}…
      </p>
      <div v-else-if="entry.status === 'error'" class="np-state-msg" role="alert">
        <p>{{ entry.error }}</p>
        <button type="button" class="np-btn" @click="store.load(remote, host)">Try again</button>
      </div>
      <div v-else-if="unavailable" class="np-state-msg" role="status">
        <p v-for="n in unavailableNotes" :key="n">{{ n }}</p>
      </div>
      <NodeMatrix v-else-if="matrixOn && matrix !== null" :view="matrix" />
      <div v-else class="np-specs" data-testid="node-specs">
        <section v-for="group in groups" :key="group.title">
          <h3>{{ group.title }}</h3>
          <p v-for="row in group.rows" :key="row">{{ row }}</p>
        </section>
      </div>
    </div>

    <footer v-if="model !== null" class="np-foot">
      <span>{{ probe }}</span>
      <span v-if="model.leaf">{{ model.leaf }}</span>
    </footer>
  </section>
</template>

<style scoped>
.np {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  background: var(--bg);
  color: var(--text);
  font-size: var(--fs-small);
}
.np-title {
  font-family: var(--mono);
}
.np-counts {
  flex-basis: 100%;
  margin: 0 0 4px;
  font-variant-numeric: tabular-nums;
  color: var(--text3);
}
.np-busy {
  color: var(--text3);
}
.np-btn {
  height: 26px;
  padding: 0 7px;
  font-size: var(--fs-small);
  color: var(--text2);
  background: none;
  border: 1px solid var(--border);
  border-radius: 4px;
  cursor: pointer;
}
.np-btn:hover:not(:disabled) {
  border-color: var(--text3);
}
.np-btn[aria-pressed="true"] {
  background: var(--sel-bg);
  border-color: var(--text3);
}
.np-btn:disabled {
  color: var(--text3);
  cursor: default;
}
.np-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.np-strip {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 14px;
  padding: 8px 14px;
  color: var(--text2);
  border-bottom: 1px solid var(--border);
}
.np-state {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--text2);
}
.np-state i {
  display: block;
  width: 9px;
  height: 9px;
  border-radius: 2px;
}
.np-jobs {
  flex-basis: 100%;
  color: var(--text2);
}
.np-jobs ul {
  margin: 4px 0;
  padding: 0;
  list-style: none;
  font: var(--fs-small) var(--mono);
}
.np-jobs li {
  display: grid;
  grid-template-columns: 8px max-content max-content minmax(0, 1fr) max-content max-content;
  gap: 8px;
  align-items: center;
  height: 20px;
  white-space: nowrap;
}
.np-jobs i {
  width: 8px;
  height: 8px;
  border-radius: 2px;
}
.np-jobs em {
  font-style: normal;
  color: var(--text);
}
.np-name {
  overflow: hidden;
  text-overflow: ellipsis;
}
.np-job em {
  font-style: normal;
  color: var(--text);
}
.np-tag {
  color: var(--text);
  padding: 1px 7px;
  border: 1px dashed var(--text3);
  border-radius: 3px;
}
.np-none,
.np-leaf {
  color: var(--text3);
}
.np-usage {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--text2);
}
.np-mem {
  display: inline-block;
  width: 56px;
  height: 4px;
  background: var(--bg3);
  border-radius: 2px;
  overflow: hidden;
}
.np-mem i {
  display: block;
  height: 100%;
  background: var(--accent);
}
.np-missing {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--border);
}
.np-note {
  margin: 0;
  color: var(--text3);
}
.np-stale {
  margin: 0;
  padding: 6px 14px;
  color: var(--danger);
}
.np-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
.np-state-msg {
  padding: 24px 14px;
  color: var(--text2);
  display: flex;
  flex-direction: column;
  gap: 10px;
  align-items: flex-start;
}
.np-specs {
  font-family: var(--mono);
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 10px 14px;
  color: var(--text2);
}
.np-specs h3 {
  margin: 0 0 3px;
  color: var(--text);
  font-size: 12px;
  font-weight: 600;
}
.np-specs p {
  margin: 0;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.np-foot {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 4px 12px;
  padding: 8px 14px;
  border-top: 1px solid var(--border);
  background: var(--bg1);
  color: var(--text3);
}
</style>
