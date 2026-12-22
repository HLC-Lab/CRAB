<script setup lang="ts">
// The jobs rail beside the fabric map: the running jobs largest first, then the pending ones with
// how long they wait and why, four filters (mine, crab, running, pending) and a search box. The
// list is the keyboard and screen reader twin of the map's colours. Hovering or focusing a job
// lights its nodes on the map; a click selects them (shift adds, alt takes them out). The logic
// of order, filters and search is in `lib/jobOverlay.ts`.
import { countOf } from "@/lib/plural";
import { computed, ref } from "vue";
import VirtualRows from "@/components/fabric/VirtualRows.vue";
import {
  NO_RAIL_FILTERS,
  type HoveredJob,
  OTHER_COLOR,
  railRows,
  waitText,
  type JobModel,
  type PendingJob,
  type RailFilters,
  type RunningJob,
} from "@/lib/jobOverlay";
import type { SelectMode } from "@/lib/selection";
import { usageLine, usageView, type UsageView } from "@/lib/jobUsage";

const props = defineProps<{
  model: JobModel | null;
  /** The banner when the site shows only your jobs. */
  banner?: string | null;
  /** The last poll's failure; the list shows the previous answer under it. */
  error?: string | null;
  /** Why there is no queue at all. */
  unavailable?: string | null;
  loading?: boolean;
  /** The job lit from the map (its row is marked). */
  activeId?: string | null;
  /** Start with these filters and this search (the page does not keep them). */
  initialFilters?: Partial<RailFilters>;
  initialSearch?: string;
}>();

const emit = defineEmits<{
  hover: [job: HoveredJob | null];
  select: [job: RunningJob, mode: SelectMode];
}>();

/** Row heights in px, as the style below lays them out: one line, or two. */
const ROW = 24;
const TWO_LINE_ROW = 42;

function runningHeight(job: RunningJob): number {
  return usageOf(job) ? TWO_LINE_ROW : ROW;
}

const pendingHeight = () => TWO_LINE_ROW;
const jobKey = (row: RunningJob | PendingJob) => row.job.id;

const filters = ref<RailFilters>({ ...NO_RAIL_FILTERS, ...props.initialFilters });
const search = ref(props.initialSearch ?? "");

const rows = computed(() =>
  props.model !== null
    ? railRows(props.model, filters.value, search.value)
    : { running: [] as RunningJob[], pending: [] as PendingJob[] },
);

const FILTERS: { key: keyof RailFilters; label: string; title: string }[] = [
  { key: "mine", label: "mine", title: "Only your own jobs" },
  { key: "crab", label: "crab", title: "Only jobs CRAB submitted" },
  { key: "running", label: "running", title: "Only running jobs" },
  { key: "pending", label: "pending", title: "Only pending jobs" },
];

function toggle(key: keyof RailFilters) {
  filters.value = { ...filters.value, [key]: !filters.value[key] };
}

const summary = computed(() => {
  const m = props.model;
  if (m === null) return "";
  let busy = 0;
  for (const r of m.running) busy += r.nodes.length;
  return `${m.running.length} running · ${m.pending.length} pending · ${countOf(busy, "node")} busy`;
});

const filtered = computed(() => {
  const f = filters.value;
  return f.mine || f.crab || f.running || f.pending || search.value.trim() !== "";
});

function swatch(job: RunningJob): Record<string, string> {
  const id = job.color === OTHER_COLOR ? "other" : String(job.color);
  return { background: `var(--fab-job-${id})` };
}

function owner(job: { user: string; mine: boolean }): string {
  return job.mine ? "you" : job.user;
}

function clear() {
  emit("hover", null);
}

function clearFilters() {
  filters.value = { ...NO_RAIL_FILTERS };
  search.value = "";
}

function lightRunning(job: RunningJob) {
  emit("hover", { id: job.job.id, nodes: job.nodes });
}

function lightPending(job: PendingJob) {
  emit("hover", { id: job.job.id, nodes: job.expected });
}

function pick(job: RunningJob, event: MouseEvent) {
  emit("select", job, event.altKey ? "subtract" : event.shiftKey ? "add" : "replace");
}

/** The live usage of one of your running jobs (when the queue was asked for it), or null. */
function usageOf(job: RunningJob): UsageView | null {
  return job.job.mine ? usageView(job.job) : null;
}

/** The tooltip of the usage line: each step on its own line. */
function usageTitle(job: RunningJob): string {
  const view = usageOf(job);
  if (view === null) return "";
  const steps = view.steps.map(
    (s) => `${s.step}: ${s.cpu || "no CPU figure"}, ${s.rss || "no memory figure"}`,
  );
  // The line itself is cut to the row's width, so the tooltip starts with all of it.
  return [usageLine(view), ...steps].join("\n");
}

function startText(job: PendingJob): string {
  return props.model ? waitText(job.job, props.model.generatedAt) : "";
}
</script>

<template>
  <div class="jobs-rail" data-testid="jobs-rail" @mouseleave="clear">
    <p v-if="banner" class="jr-banner" role="note" data-testid="jobs-banner">{{ banner }}</p>
    <p v-if="error" class="jr-error" role="alert">
      {{ error }}<template v-if="model"> Showing the last answer.</template>
    </p>

    <p v-if="unavailable" class="jr-empty" role="status">{{ unavailable }}</p>
    <p v-else-if="model === null" class="jr-empty" role="status">
      {{ loading ? "Reading the queue…" : "No queue answer yet." }}
    </p>

    <template v-else>
      <div class="jr-filters" role="group" aria-label="Filter jobs">
        <button
          v-for="f in FILTERS"
          :key="f.key"
          type="button"
          class="jr-chip"
          :aria-pressed="filters[f.key]"
          :title="f.title"
          @click="toggle(f.key)"
        >
          {{ f.label }}
        </button>
        <input
          v-model="search"
          class="jr-search"
          type="search"
          aria-label="Search jobs"
          placeholder="id, user, name"
          autocomplete="off"
        />
      </div>
      <p class="jr-summary" data-testid="jobs-summary">{{ summary }}</p>
      <p class="jr-legend" aria-hidden="true">
        <span><i class="jr-key own"></i>yours</span>
        <span><i class="jr-key plan"></i>planned for a pending job</span>
      </p>

      <p v-if="filtered && rows.running.length + rows.pending.length === 0" class="jr-empty">
        No job matches.
        <button type="button" class="jr-link" @click="clearFilters">Clear filters</button>
      </p>
      <p v-else-if="rows.running.length + rows.pending.length === 0" class="jr-empty">
        No jobs running or waiting.
      </p>

      <section v-if="rows.running.length > 0" aria-labelledby="jr-running">
        <h3 id="jr-running" class="pf-sec">
          Running <span class="jr-n">{{ rows.running.length }}</span>
          <span class="jr-cols">nodes · elapsed</span>
        </h3>
        <VirtualRows :items="rows.running" :height-of="runningHeight" :key-of="jobKey">
          <template #default="{ item: r }">
            <button
              type="button"
              class="jr-row"
              :class="{ lit: activeId === r.job.id, mine: r.job.mine }"
              :data-testid="`job-row-${r.job.id}`"
              :title="`${r.job.name}, ${r.job.partition}${r.missing > 0 ? `, ${r.missing} hosts not on this map` : ''}`"
              @mouseenter="lightRunning(r)"
              @focus="lightRunning(r)"
              @blur="clear"
              @click="pick(r, $event)"
            >
              <i class="jr-sw" :style="swatch(r)" aria-hidden="true"></i>
              <span class="jr-id">{{ r.job.id }}</span>
              <span class="jr-user">{{ owner(r.job) }}</span>
              <span class="jr-num">{{ r.job.node_count }}</span>
              <span class="jr-time">{{ r.job.elapsed ?? "" }}</span>
              <span class="jr-name" :class="{ crab: r.job.crab }">{{ r.job.name }}</span>
              <span
                v-if="usageOf(r)"
                class="jr-usage"
                :title="usageTitle(r)"
                :data-testid="`job-usage-${r.job.id}`"
                >{{ usageLine(usageOf(r)!) }}</span
              >
            </button>
          </template>
        </VirtualRows>
      </section>

      <section v-if="rows.pending.length > 0" aria-labelledby="jr-pending">
        <h3 id="jr-pending" class="pf-sec">
          Pending <span class="jr-n">{{ rows.pending.length }}</span>
          <span class="jr-cols">nodes · wait · reason</span>
        </h3>
        <VirtualRows :items="rows.pending" :height-of="pendingHeight" :key-of="jobKey">
          <template #default="{ item: p }">
            <button
              type="button"
              class="jr-row pending"
              :class="{ lit: activeId === p.job.id, mine: p.job.mine }"
              :data-testid="`job-row-${p.job.id}`"
              :title="
                p.expected.length > 0
                  ? `${p.job.name}: Slurm plans ${countOf(p.expected.length, 'node')} for it (dashed on the map)`
                  : `${p.job.name}: no nodes planned yet`
              "
              @mouseenter="lightPending(p)"
              @focus="lightPending(p)"
              @blur="clear"
            >
              <i class="jr-sw dashed" aria-hidden="true"></i>
              <span class="jr-id">{{ p.job.id }}</span>
              <span class="jr-user">{{ owner(p.job) }}</span>
              <span class="jr-num">{{ p.job.node_count }}</span>
              <span class="jr-time">{{ startText(p) }}</span>
              <span class="jr-name" :class="{ crab: p.job.crab }">{{ p.job.name }}</span>
              <span class="jr-reason">{{ p.job.reason }}</span>
            </button>
          </template>
        </VirtualRows>
      </section>
    </template>
  </div>
</template>

<style scoped>
.jobs-rail {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 10px;
  font-size: var(--fs-small);
  color: var(--text2);
}
.jr-banner,
.jr-error,
.jr-empty,
.jr-summary,
.jr-legend {
  margin: 0 14px;
}
.jr-banner {
  padding: 6px 9px;
  color: var(--text);
  background: var(--bg1);
  border: 1px solid var(--border);
  border-radius: 4px;
}
.jr-error {
  padding: 6px 9px;
  color: var(--warn);
  border: 1px solid var(--warn);
  border-radius: 4px;
}
.jr-empty,
.jr-summary {
  color: var(--text3);
}
.jr-summary {
  font-variant-numeric: tabular-nums;
}
.jr-link {
  padding: 0;
  font: inherit;
  color: var(--text2);
  text-decoration: underline;
  background: none;
  border: 0;
  cursor: pointer;
}
.jr-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 14px;
  color: var(--text3);
}
.jr-key {
  display: inline-block;
  width: 10px;
  height: 10px;
  margin-right: 5px;
  vertical-align: -1px;
  border-radius: 2px;
}
.jr-key.own {
  border: 1.5px solid var(--fab-mine);
}
.jr-key.plan {
  border: 1.5px dashed var(--text2);
}
.jr-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 0 14px;
}
.jr-chip {
  height: 26px;
  padding: 0 9px;
  font: inherit;
  color: var(--text2);
  background: none;
  border: 1px solid var(--border);
  border-radius: 4px;
  cursor: pointer;
}
.jr-chip:hover {
  color: var(--text);
  border-color: var(--border2);
}
.jr-chip[aria-pressed="true"] {
  color: var(--text);
  background: var(--sel-bg);
  border-color: var(--accent);
  box-shadow: inset 0 0 0 1px var(--accent);
}
.jr-search {
  flex: 1 1 8rem;
  min-width: 0;
  height: 26px;
  padding: 0 8px;
  font: var(--fs-small) var(--mono);
  color: var(--text);
  background: var(--bg1);
  border: 1px solid var(--border);
  border-radius: 4px;
}
.jr-search:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.jr-n {
  font-weight: 400;
  font-variant-numeric: tabular-nums;
  color: var(--text3);
}
.jr-cols {
  margin-left: auto;
  font-weight: 400;
  color: var(--text3);
}
.jr-row {
  display: grid;
  grid-template-columns: 10px 7ch 7ch 4ch 8ch minmax(0, 1fr);
  align-items: center;
  align-content: center;
  grid-auto-rows: 18px;
  gap: 0 7px;
  width: 100%;
  height: 100%;
  padding: 0 14px;
  font: var(--fs-small) var(--mono);
  font-variant-numeric: tabular-nums;
  text-align: left;
  color: var(--text2);
  background: none;
  border: 0;
  cursor: pointer;
}
.jr-row.pending .jr-reason {
  grid-column: 2 / -1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text3);
}
/* Your running job's CPU time per step, peak memory and energy, under its row. */
.jr-usage {
  grid-column: 2 / -1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text3);
}
.jr-row:hover,
.jr-row.lit {
  color: var(--text);
  background: var(--bg1);
}
.jr-row:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
.jr-row.mine .jr-user {
  color: var(--text);
}
.jr-sw {
  width: 9px;
  height: 9px;
  border-radius: 2px;
}
.jr-sw.dashed {
  border: 1px dashed var(--text2);
}
.jr-num {
  text-align: right;
  color: var(--text);
}
.jr-time {
  text-align: right;
  color: var(--text3);
  white-space: nowrap;
}
.jr-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.jr-name.crab {
  color: var(--accent);
}
.jr-id,
.jr-user {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
