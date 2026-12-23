<script setup lang="ts">
// The jobs rail beside the fabric map, one list at a time: the running jobs largest first, the
// pending ones with why they wait, or the users by the nodes they hold. Arrays fold into one row.
// The list is the keyboard and screen reader twin of the map's colours: hovering or focusing a row
// lights its nodes on the map, a click selects them (shift adds, alt takes them out). The order
// and filters are in `lib/jobOverlay.ts`, the folding and the words in `lib/jobList.ts`.
import { computed, ref, shallowRef } from "vue";
import VirtualRows from "@/components/fabric/VirtualRows.vue";
import {
  NO_RAIL_FILTERS,
  unionNodes,
  railRows,
  waitText,
  type HoveredJob,
  type JobModel,
  type PendingJob,
  type RailFilters,
  type RunningJob,
  type UserLoad,
} from "@/lib/jobOverlay";
import {
  elapsedAt,
  foldRows,
  reasonWords,
  seconds,
  shownId,
  tasksOf,
  waitingFor,
  type ListRow,
} from "@/lib/jobList";
import { numberText } from "@/lib/plural";
import type { SelectMode } from "@/lib/selection";
import { usageLine, usageView, type UsageView } from "@/lib/jobUsage";

export type RailTab = "running" | "pending" | "users";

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
  /** The cluster's time of the last reading (epoch ms): run times are written for it. */
  readAt?: number;
  /** How many nodes the fabric has, for "n of m nodes busy". */
  nodes?: number;
  /** Start on this list, with these filters and this search (the page does not keep them). */
  initialTab?: RailTab;
  initialFilters?: Partial<RailFilters>;
  initialSearch?: string;
}>();

const emit = defineEmits<{
  hover: [job: HoveredJob | null];
  /** Select these nodes; `label` names the step in the undo list. */
  select: [nodes: ArrayLike<number>, mode: SelectMode, label: string];
}>();

/** Row heights in px, as the style below lays them out: one line, or two. */
const ROW = 24;
const TWO_LINE_ROW = 42;
/** Reasons shown before the rest is behind "n more". */
const REASONS_SHOWN = 4;

type JobRow = ListRow<RunningJob> | ListRow<PendingJob>;
/** A row of the users' list: a user, or one of an opened user's jobs. */
type UserRow = { kind: "user"; key: string; user: UserLoad; open: boolean } | ListRow<RunningJob>;

const tab = ref<RailTab>(props.initialTab ?? "running");
const filters = ref<RailFilters>({ ...NO_RAIL_FILTERS, ...props.initialFilters });
const search = ref(props.initialSearch ?? "");
/** The arrays (base id) and users (`user name`) that are open. */
const open = shallowRef<ReadonlySet<string>>(new Set());
/** Only the pending jobs that wait for this (the words), or all. */
const reason = ref<string | null>(null);
const allReasons = ref(false);

const jobs = computed(() =>
  props.model !== null
    ? railRows(props.model, filters.value, search.value)
    : { running: [] as RunningJob[], pending: [] as PendingJob[] },
);

/** The users that match: by name, or by one of their jobs. */
const users = computed<UserLoad[]>(() => {
  const model = props.model;
  if (model === null) return [];
  if (!filtered.value) return model.users;
  const found = new Set<string>();
  for (const r of jobs.value.running) found.add(r.job.user);
  for (const p of jobs.value.pending) found.add(p.job.user);
  return model.users.filter((u) => found.has(u.user));
});

const waiting = computed(() => waitingFor(jobs.value.pending));
const reasonsListed = computed(() =>
  allReasons.value ? waiting.value : waiting.value.slice(0, REASONS_SHOWN),
);

const jobRows = computed<JobRow[]>(() => {
  if (tab.value === "running") return foldRows(jobs.value.running, open.value);
  const only = reason.value;
  const pending = jobs.value.pending;
  return foldRows(
    only === null ? pending : pending.filter((p) => reasonWords(p.job.reason) === only),
    open.value,
  );
});

const userRows = computed<UserRow[]>(() => {
  const model = props.model;
  if (model === null) return [];
  const rows: UserRow[] = [];
  for (const user of users.value) {
    const isOpen = open.value.has(`user ${user.user}`);
    rows.push({ kind: "user", key: `user ${user.user}`, user, open: isOpen });
    if (!isOpen) continue;
    const theirs = jobs.value.running.filter((r) => r.job.user === user.user);
    for (const row of foldRows(theirs, open.value)) rows.push(row);
  }
  return rows;
});

/** The most nodes one user holds: the full width of a user's bar. */
const mostNodes = computed(() => props.model?.users[0]?.nodes ?? 0);

const tabs = computed(() => [
  { key: "running" as const, label: "Running", n: jobs.value.running.length },
  { key: "pending" as const, label: "Pending", n: jobs.value.pending.length },
  { key: "users" as const, label: "Users", n: users.value.length },
]);

const FILTERS: { key: keyof RailFilters; label: string; title: string }[] = [
  { key: "mine", label: "mine", title: "Only your own jobs" },
  { key: "crab", label: "crab", title: "Only jobs CRAB submitted" },
];

function toggle(key: keyof RailFilters) {
  filters.value = { ...filters.value, [key]: !filters.value[key] };
}

function toggleOpen(key: string) {
  const next = new Set(open.value);
  if (!next.delete(key)) next.add(key);
  open.value = next;
}

const filtered = computed(
  () => filters.value.mine || filters.value.crab || search.value.trim() !== "",
);
const empty = computed(() =>
  tab.value === "users" ? userRows.value.length === 0 : jobRows.value.length === 0,
);

function owner(job: { user: string; mine: boolean }): string {
  return job.mine ? "you" : job.user;
}

function swatch(color: number): Record<string, string> {
  return { background: `var(--fab-job-${color})` };
}

/** The live usage of one of your running jobs (when the queue was asked for it), or null. */
function usageOf(job: RunningJob): UsageView | null {
  return job.job.mine ? usageView(job.job) : null;
}

/** The tooltip of the usage line: the line itself (the row may cut it), then each step. */
function usageTitle(job: RunningJob): string {
  const view = usageOf(job);
  if (view === null) return "";
  const steps = view.steps.map(
    (s) => `${s.step}: ${s.cpu || "no CPU figure"}, ${s.rss || "no memory figure"}`,
  );
  return [usageLine(view), ...steps].join("\n");
}

const running = (entry: RunningJob | PendingJob): entry is RunningJob => "nodes" in entry;

function nodesOfEntry(entry: RunningJob | PendingJob): Int32Array {
  return running(entry) ? entry.nodes : entry.expected;
}

/** The nodes of an array's rows, worked out once per row: the rows are made again when they change. */
const arrayNodes = new WeakMap<object, Int32Array>();

function nodesOfArray(row: Extract<JobRow, { kind: "array" }>): Int32Array {
  let nodes = arrayNodes.get(row);
  if (nodes === undefined) {
    nodes = unionNodes(props.model!.owner.length, row.entries.map(nodesOfEntry));
    arrayNodes.set(row, nodes);
  }
  return nodes;
}

function nodesOfUser(user: UserLoad): Int32Array {
  const model = props.model!;
  return unionNodes(
    model.owner.length,
    user.running.map((i) => model.running[i].nodes),
  );
}

/** The longest run time among an array's running tasks. */
function longest(entries: ReadonlyArray<RunningJob>): string {
  let best = "";
  let most = -1;
  for (const { job } of entries) {
    const text = elapsedAt(job, props.readAt ?? 0) ?? "";
    const s = seconds(text) ?? -1;
    if (s > most) [best, most] = [text, s];
  }
  return best;
}

/** What a pending job says on the right: when it should start, else what it waits for. */
function waitsFor(entry: PendingJob): string {
  const wait = props.model ? waitText(entry.job, props.model.generatedAt) : "no estimate";
  return wait === "no estimate" ? reasonWords(entry.job.reason) : wait;
}

function rowTitle(entry: RunningJob | PendingJob): string {
  const { job } = entry;
  const parts = [job.id, job.name, job.partition];
  if (!running(entry)) {
    parts.push(reasonWords(job.reason));
    if (entry.expected.length > 0) {
      parts.push(`Slurm plans ${numberText(entry.expected.length)} nodes for it`);
    }
  } else if (entry.missing > 0) {
    parts.push(`${entry.missing} hosts not on this map`);
  }
  return parts.join(" · ");
}

const tasksIn = (entries: ReadonlyArray<RunningJob | PendingJob>) =>
  entries.reduce((sum, e) => sum + tasksOf(e.job), 0);

const jobHeight = (row: JobRow | UserRow) =>
  row.kind === "job" && running(row.entry) && row.entry.job.mine ? TWO_LINE_ROW : ROW;
const rowKey = (row: JobRow | UserRow) => row.key;

function clear() {
  emit("hover", null);
}

function light(id: string, nodes: ArrayLike<number>) {
  emit("hover", { id, nodes });
}

function pick(nodes: ArrayLike<number>, event: MouseEvent, label: string) {
  if (nodes.length === 0) return;
  emit("select", nodes, event.altKey ? "subtract" : event.shiftKey ? "add" : "replace", label);
}

function clearFilters() {
  filters.value = { ...NO_RAIL_FILTERS };
  search.value = "";
  reason.value = null;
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
      <p class="jr-summary" data-testid="jobs-summary">
        <b>{{ numberText(model.busy) }}</b>
        <template v-if="nodes"> of {{ numberText(nodes) }}</template> nodes busy<template
          v-if="model.shared > 0"
          >, {{ numberText(model.shared) }} shared</template
        >
      </p>
      <div class="jr-tabs" role="group" aria-label="List">
        <button
          v-for="t in tabs"
          :key="t.key"
          type="button"
          class="jr-tab"
          :aria-pressed="tab === t.key"
          :data-testid="`jobs-tab-${t.key}`"
          @click="tab = t.key"
        >
          {{ t.label }} <span class="jr-n">{{ numberText(t.n) }}</span>
        </button>
      </div>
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

      <p class="jr-legend" aria-hidden="true">
        <span><i class="jr-key own"></i>yours</span>
        <span><i class="jr-key shared"></i>shared</span>
        <span><i class="jr-key plan"></i>planned</span>
      </p>

      <ul v-if="tab === 'pending' && waiting.length > 0" class="jr-reasons" aria-label="Why">
        <li v-for="w in reasonsListed" :key="w.words">
          <button
            type="button"
            :aria-pressed="reason === w.words"
            @click="reason = reason === w.words ? null : w.words"
          >
            <b>{{ numberText(w.jobs) }}</b> {{ w.words }}
          </button>
        </li>
        <li v-if="waiting.length > REASONS_SHOWN">
          <button type="button" class="jr-link" @click="allReasons = !allReasons">
            {{ allReasons ? "fewer" : `${waiting.length - REASONS_SHOWN} more reasons` }}
          </button>
        </li>
      </ul>

      <p v-if="empty && (filtered || reason !== null)" class="jr-empty">
        No job matches.
        <button type="button" class="jr-link" @click="clearFilters">Clear filters</button>
      </p>
      <p v-else-if="empty" class="jr-empty">
        {{ tab === "pending" ? "No jobs waiting." : "No jobs running." }}
      </p>

      <section v-else :aria-label="tab">
        <h3 class="pf-sec jr-head" :class="tab">
          <template v-if="tab === 'users'">
            <span>user</span><span class="jr-r">nodes</span><span class="jr-r">running</span>
            <span class="jr-r">pending</span>
          </template>
          <template v-else>
            <span>job</span><span>user</span><span class="jr-r">nodes</span>
            <span class="jr-r">{{ tab === "running" ? "elapsed" : "waits" }}</span>
          </template>
        </h3>
        <VirtualRows
          :key="tab"
          :items="tab === 'users' ? userRows : jobRows"
          :height-of="jobHeight"
          :key-of="rowKey"
        >
          <template #default="{ item: row }">
            <div v-if="row.kind === 'user'" class="jr-line">
              <button
                type="button"
                class="jr-fold"
                :aria-expanded="row.open"
                :aria-label="`Jobs of ${owner(row.user)}`"
                :disabled="row.user.running.length === 0"
                @click="toggleOpen(row.key)"
              >
                <i class="jr-sw" :style="swatch(row.user.color)" aria-hidden="true"></i>
              </button>
              <button
                type="button"
                class="jr-row user"
                :class="{ mine: row.user.mine }"
                :data-testid="`user-row-${row.user.user}`"
                @mouseenter="light(row.key, nodesOfUser(row.user))"
                @focus="light(row.key, nodesOfUser(row.user))"
                @blur="clear"
                @click="pick(nodesOfUser(row.user), $event, `user ${row.user.user}`)"
              >
                <span class="jr-user">{{ owner(row.user) }}</span>
                <span class="jr-bar" aria-hidden="true"
                  ><i
                    :style="{
                      width: `${mostNodes > 0 ? (100 * row.user.nodes) / mostNodes : 0}%`,
                      ...swatch(row.user.color),
                    }"
                  ></i
                ></span>
                <span class="jr-num">{{ numberText(row.user.nodes) }}</span>
                <span class="jr-time">{{ numberText(row.user.running.length) }}</span>
                <span class="jr-time">{{ numberText(row.user.pending.length) }}</span>
              </button>
            </div>

            <div v-else-if="row.kind === 'array'" class="jr-line">
              <button
                type="button"
                class="jr-fold"
                :aria-expanded="row.open"
                :aria-label="`Tasks of job ${row.base}`"
                @click="toggleOpen(row.base)"
              >
                <span aria-hidden="true">{{ row.open ? "▾" : "▸" }}</span>
              </button>
              <button
                type="button"
                class="jr-row"
                :class="{ mine: row.entries[0].job.mine }"
                :data-testid="`array-row-${row.base}`"
                :title="`${row.entries[0].job.name} · ${row.entries[0].job.partition}`"
                @mouseenter="light(row.key, nodesOfArray(row))"
                @focus="light(row.key, nodesOfArray(row))"
                @blur="clear"
                @click="pick(nodesOfArray(row), $event, `job ${row.base}`)"
              >
                <i
                  class="jr-sw"
                  :class="{ dashed: tab === 'pending' }"
                  :style="running(row.entries[0]) ? swatch(row.entries[0].color) : undefined"
                  aria-hidden="true"
                ></i>
                <span class="jr-id"
                  >{{ row.base }} <em>×{{ numberText(tasksIn(row.entries)) }}</em></span
                >
                <span class="jr-user">{{ owner(row.entries[0].job) }}</span>
                <span class="jr-num">{{
                  numberText(
                    running(row.entries[0])
                      ? nodesOfArray(row).length
                      : row.entries[0].job.node_count,
                  )
                }}</span>
                <span class="jr-time">{{
                  running(row.entries[0])
                    ? longest(row.entries as RunningJob[])
                    : waitsFor(row.entries[0])
                }}</span>
              </button>
            </div>

            <div v-else class="jr-line" :class="{ part: row.part }">
              <button
                type="button"
                class="jr-row"
                :class="{ lit: activeId === row.entry.job.id, mine: row.entry.job.mine }"
                :data-testid="`job-row-${row.entry.job.id}`"
                :title="rowTitle(row.entry)"
                @mouseenter="light(row.entry.job.id, nodesOfEntry(row.entry))"
                @focus="light(row.entry.job.id, nodesOfEntry(row.entry))"
                @blur="clear"
                @click="pick(nodesOfEntry(row.entry), $event, `job ${row.entry.job.id}`)"
              >
                <i
                  class="jr-sw"
                  :class="{ dashed: !running(row.entry) }"
                  :style="running(row.entry) ? swatch(row.entry.color) : undefined"
                  aria-hidden="true"
                ></i>
                <span class="jr-id"
                  >{{ shownId(row.entry.job) }}
                  <em v-if="row.entry.job.tasks">×{{ numberText(row.entry.job.tasks) }}</em></span
                >
                <span class="jr-user">{{ owner(row.entry.job) }}</span>
                <span class="jr-num">{{ numberText(row.entry.job.node_count) }}</span>
                <span class="jr-time">{{
                  running(row.entry)
                    ? (elapsedAt(row.entry.job, readAt ?? 0) ?? "")
                    : waitsFor(row.entry)
                }}</span>
                <template v-if="running(row.entry) && row.entry.job.mine">
                  <span
                    class="jr-sub"
                    :title="usageTitle(row.entry)"
                    :data-testid="usageOf(row.entry) ? `job-usage-${row.entry.job.id}` : undefined"
                  >
                    <span :class="{ crab: row.entry.job.crab }">{{ row.entry.job.name }}</span>
                    <template v-if="usageOf(row.entry)">
                      · {{ usageLine(usageOf(row.entry)!) }}</template
                    >
                  </span>
                </template>
              </button>
            </div>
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
.jr-summary b {
  font-weight: 600;
  color: var(--text);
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
.jr-tabs {
  display: flex;
  margin: 0 14px;
  border-bottom: 1px solid var(--border);
}
.jr-tab {
  padding: 4px 10px 6px;
  font: inherit;
  color: var(--text2);
  background: none;
  border: 0;
  border-bottom: 2px solid transparent;
  margin-bottom: -1px;
  cursor: pointer;
}
.jr-tab:hover {
  color: var(--text);
}
.jr-tab[aria-pressed="true"] {
  color: var(--text);
  border-bottom-color: var(--accent);
}
.jr-n {
  font-variant-numeric: tabular-nums;
  color: var(--text3);
}
.jr-filters {
  display: flex;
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
  flex: 1;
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
.jr-reasons {
  margin: 0;
  padding: 0 8px;
  list-style: none;
}
.jr-reasons button {
  display: flex;
  gap: 8px;
  width: 100%;
  padding: 2px 6px;
  font: inherit;
  text-align: left;
  color: var(--text2);
  background: none;
  border: 0;
  border-radius: 4px;
  cursor: pointer;
}
.jr-reasons b {
  min-width: 5ch;
  text-align: right;
  font-variant-numeric: tabular-nums;
  color: var(--text);
}
.jr-reasons button:hover,
.jr-reasons button[aria-pressed="true"] {
  background: var(--sel-bg);
}
.jr-reasons button.jr-link {
  padding-left: calc(5ch + 14px);
  color: var(--text3);
}
/* One grid for the column names and the rows, so they line up. */
.jr-head,
.jr-row {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr) 5ch minmax(8ch, 0.9fr);
  gap: 0 8px;
  padding: 0 14px 0 32px;
}
.jr-head {
  font-weight: 400;
  color: var(--text3);
}
.jr-head.users,
.jr-row.user {
  grid-template-columns: 9ch minmax(0, 1fr) 6ch 7ch 7ch;
}
.jr-head.users span:first-child {
  grid-column: 1 / 3;
}
.jr-r {
  text-align: right;
}
.jr-line {
  position: relative;
  height: 100%;
}
.jr-line.part .jr-row {
  padding-left: 44px;
}
.jr-line.part .jr-row > .jr-sw {
  left: 28px;
}
.jr-fold {
  position: absolute;
  z-index: 1;
  top: 0;
  bottom: 0;
  left: 0;
  width: 14px;
  display: grid;
  place-items: center;
  padding: 0;
  font: inherit;
  color: var(--text2);
  background: none;
  border: 0;
  cursor: pointer;
}
.jr-fold:hover {
  color: var(--text);
}
.jr-fold:disabled {
  cursor: default;
}
.jr-row {
  position: relative;
  align-items: center;
  align-content: center;
  grid-auto-rows: 18px;
  width: 100%;
  height: 100%;
  font: var(--fs-small) var(--mono);
  font-variant-numeric: tabular-nums;
  text-align: left;
  color: var(--text2);
  background: none;
  border: 0;
  cursor: pointer;
}
.jr-row:hover,
.jr-row.lit {
  color: var(--text);
  background: var(--bg1);
}
.jr-row:focus-visible,
.jr-fold:focus-visible,
.jr-tab:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.jr-row > .jr-sw {
  position: absolute;
  left: 16px;
  top: 7px;
}
/* A user's mark is its arrow's button. */
.jr-line:has(> .jr-row.user) .jr-fold {
  width: 30px;
}
.jr-id em {
  font-style: normal;
  color: var(--text3);
}
.jr-id,
.jr-user,
.jr-time,
.jr-sub {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.jr-row.mine .jr-user {
  color: var(--text);
  font-weight: 700;
}
.jr-sub {
  grid-column: 1 / -1;
  color: var(--text3);
}
.jr-sub .crab {
  color: var(--accent);
}
.jr-sw {
  display: block;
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
}
.jr-bar {
  height: 6px;
}
.jr-bar i {
  display: block;
  height: 100%;
  min-width: 1px;
  border-radius: 0 3px 3px 0;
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
  background: var(--fab-job-7);
}
.jr-key.shared {
  background: linear-gradient(225deg, transparent 0 45%, var(--fab-job-other) 45%);
}
.jr-key.plan {
  border: 1.5px dashed var(--text2);
}
</style>
