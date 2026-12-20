<script setup lang="ts">
// Node-layout editor: named groups by node count or share, placement order
// (+ stride / seed), strict, cores; job level also shows switch labels and
// fixed hosts, and keeps `switches` / `idle_wait` as loaded (read-only JSON).
// Mutates the passed LayoutDraft in place; `scope` hides the job-only fields
// for an experiment's own layout.
import { computed } from "vue";
import {
  CORES_MODES,
  LAYOUT_ORDERS,
  emptyLayoutGroup,
  type LayoutDraft,
  type LayoutGroupDraft,
  type LayoutMeasure,
} from "@/lib/config";

const props = defineProps<{
  layout: LayoutDraft;
  scope: "job" | "experiment";
  /** Job scope: show "Choose on cluster" in each group row; the owner of the dialog listens. */
  choosable?: boolean;
  /** With `choosable`: false (no cluster connected) disables the button. */
  canChoose?: boolean;
  /** The sentences to show under a group's row, e.g. what its pick wrote. */
  notesOf?: (group: LayoutGroupDraft) => string[];
}>();
const emit = defineEmits<{ choose: [index: number] }>();
const l = computed(() => props.layout);
const isJob = computed(() => props.scope === "job");

function addGroup(): void {
  const taken = new Set(l.value.groups.map((g) => g.name.trim()));
  let n = l.value.groups.length + 1;
  while (taken.has(`group_${n}`)) n++;
  const g = emptyLayoutGroup(`group_${n}`);
  g.nodes = "1";
  l.value.groups.push(g);
}

function removeGroup(i: number): void {
  l.value.groups.splice(i, 1);
}

function setMeasure(g: LayoutGroupDraft, measure: LayoutMeasure): void {
  g.measure = measure;
  if (measure === "nodes") g.share = "";
  else g.nodes = "";
}

function setOrder(order: string): void {
  l.value.order = order;
  l.value.orderSet = true;
  if (order !== "random") l.value.seed = "";
  if (order !== "interleaved") l.value.stride = "";
  else if (!l.value.stride.trim()) l.value.stride = "1";
}

// Engine default: strict is true when absent.
const strict = computed({
  get: () => l.value.strict !== "false",
  set: (checked: boolean) => {
    l.value.strict = checked ? "" : "false";
  },
});

// Engine default: cores is disjoint when absent. A loaded explicit "disjoint"
// stays until the user picks something else.
const cores = computed({
  get: () => l.value.cores || "disjoint",
  set: (value: string) => {
    l.value.cores = value === "disjoint" && l.value.cores !== "disjoint" ? "" : value;
  },
});

const switchesJson = computed(() =>
  l.value.switches === undefined ? "" : JSON.stringify(l.value.switches),
);
const idleWaitJson = computed(() =>
  l.value.idleWait === undefined ? "" : JSON.stringify(l.value.idleWait),
);
</script>

<template>
  <div class="layout-editor">
    <p v-if="!l.groups.length" class="empty">No layout: each app gets an even block of nodes.</p>

    <div v-if="l.groups.length" class="groups">
      <div v-for="(g, i) in l.groups" :key="i" class="group-row">
        <div class="g-fields">
          <label class="f-name"
            >Name
            <input v-model="g.name" class="group-name" placeholder="group_1" spellcheck="false" />
          </label>
          <label class="f-amount"
            >By
            <span class="amount">
              <select
                class="group-measure"
                :value="g.measure"
                aria-label="Group kind"
                @change="setMeasure(g, ($event.target as HTMLSelectElement).value as LayoutMeasure)"
              >
                <option value="nodes">nodes</option>
                <option value="share">%</option>
              </select>
              <input
                v-if="g.measure === 'nodes'"
                v-model="g.nodes"
                class="group-amount"
                inputmode="numeric"
                placeholder="1"
                aria-label="Nodes"
              />
              <input
                v-else
                v-model="g.share"
                class="group-amount"
                inputmode="decimal"
                placeholder="50"
                aria-label="Share %"
              />
            </span>
          </label>
          <template v-if="isJob">
            <label class="f-switch"
              >Switch
              <input
                v-model="g.switch"
                class="group-switch"
                placeholder="none"
                spellcheck="false"
              />
            </label>
            <label class="f-hosts"
              >Hosts
              <input
                v-model="g.hosts"
                class="group-hosts"
                placeholder="n1, n2"
                spellcheck="false"
              />
            </label>
            <button
              v-if="choosable"
              type="button"
              class="choose-group"
              :disabled="!canChoose || !g.name.trim()"
              :title="
                !canChoose
                  ? 'Connect a cluster to choose nodes on it'
                  : !g.name.trim()
                    ? 'Name the group first'
                    : 'Pick the nodes on the cluster fabric map'
              "
              @click="emit('choose', i)"
            >
              Choose on cluster
            </button>
          </template>
          <template v-if="notesOf">
            <p v-for="note in notesOf(g)" :key="note" class="g-note">{{ note }}</p>
          </template>
        </div>
        <button
          type="button"
          class="remove-group"
          title="Remove group"
          :aria-label="`Remove group ${i + 1}`"
          @click="removeGroup(i)"
        >
          &times;
        </button>
      </div>
    </div>

    <div class="actions">
      <button type="button" class="add-group" @click="addGroup">+ Add group</button>
    </div>

    <div class="layout-opts">
      <label
        >Order
        <select
          class="layout-order"
          :value="l.order"
          @change="setOrder(($event.target as HTMLSelectElement).value)"
        >
          <option v-for="o in LAYOUT_ORDERS" :key="o" :value="o">{{ o }}</option>
        </select>
      </label>
      <label v-if="l.order === 'interleaved'"
        >Stride
        <input
          v-model="l.stride"
          class="layout-stride"
          inputmode="numeric"
          placeholder="1"
          aria-label="Stride"
        />
      </label>
      <label v-if="l.order === 'random'"
        >Seed
        <input
          v-model="l.seed"
          class="layout-seed"
          inputmode="numeric"
          placeholder="random"
          aria-label="Seed"
        />
      </label>
      <label
        >Cores
        <select v-model="cores" class="layout-cores">
          <option v-for="c in CORES_MODES" :key="c" :value="c">{{ c }}</option>
        </select>
      </label>
      <label class="check">
        <input v-model="strict" type="checkbox" class="layout-strict" />
        Strict
      </label>
    </div>

    <div v-if="isJob && (l.switches !== undefined || l.idleWait !== undefined)" class="kept">
      <div v-if="l.switches !== undefined" class="kept-row">
        <span>switches</span><code>{{ switchesJson }}</code>
      </div>
      <div v-if="l.idleWait !== undefined" class="kept-row">
        <span>idle_wait</span><code>{{ idleWaitJson }}</code>
      </div>
    </div>
  </div>
</template>

<style scoped>
.layout-editor {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  max-width: 46rem;
}
.empty {
  color: var(--text3);
  font-size: var(--t-sm);
}
label {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  color: var(--text2);
  font-size: var(--t-sm);
}
input,
select {
  background: var(--bg2);
  border: 1px solid var(--border);
  color: var(--text);
  border-radius: var(--r);
  padding: 0.35rem 0.5rem;
  font-family: var(--mono);
  font-size: var(--t-md);
}
input::placeholder {
  color: var(--text3);
  opacity: 0.75;
}
input:focus,
select:focus {
  outline: none;
  border-color: var(--accent);
}
input[type="checkbox"] {
  padding: 0;
  accent-color: var(--accent);
}
.groups {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
}
.group-row {
  display: flex;
  align-items: flex-end;
  gap: 0.5rem;
  border: 1px solid var(--border);
  border-radius: var(--r);
  padding: 0.55rem 0.65rem;
  background: var(--bg1);
}
.g-fields {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 0.5rem 0.7rem;
}
.amount {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
}
.group-name {
  width: 8rem;
}
.group-measure {
  padding: 0.35rem 0.3rem;
}
.group-amount {
  width: 4.5rem;
}
.group-switch {
  width: 7rem;
}
.group-hosts {
  width: 10rem;
}
.choose-group {
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--r);
  color: var(--accent);
  cursor: pointer;
  font-family: var(--sans);
  font-size: var(--t-sm);
  padding: 0.4rem 0.45rem;
}
.choose-group:hover:not(:disabled) {
  border-color: var(--accent);
}
.choose-group:disabled {
  color: var(--text3);
  cursor: default;
}
.g-note {
  flex: 0 0 100%;
  margin: 0;
  color: var(--text3);
  font-size: var(--t-sm);
}
.remove-group {
  flex: 0 0 auto;
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--r);
  color: var(--text3);
  cursor: pointer;
  font-size: 1.05rem;
  line-height: 1;
  padding: 0.35rem 0.45rem;
}
.remove-group:hover {
  border-color: var(--border);
  color: var(--danger);
}
.actions {
  display: flex;
  align-items: center;
  gap: 0.75rem;
}
.add-group {
  background: transparent;
  border: 1px dashed var(--border2);
  color: var(--text2);
  border-radius: var(--r);
  padding: 0.35rem 0.75rem;
  cursor: pointer;
  font-size: var(--t-sm);
  font-family: var(--sans);
}
.add-group:hover {
  border-color: var(--accent);
  color: var(--accent);
}
.layout-opts {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 0.5rem 1rem;
  padding-top: 0.2rem;
}
.layout-stride,
.layout-seed {
  width: 4.8rem;
}
.layout-order,
.layout-cores {
  font-family: var(--sans);
  font-size: var(--t-sm);
  padding: 0.38rem 0.45rem;
}
label.check {
  flex-direction: row;
  align-items: center;
  gap: 0.4rem;
  padding-bottom: 0.38rem;
}
.kept {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  border-top: 1px dashed var(--border);
  padding-top: 0.5rem;
  color: var(--text3);
  font-size: var(--t-xs);
}
.kept-row {
  display: flex;
  align-items: baseline;
  gap: 0.5rem;
}
.kept-row span {
  flex: 0 0 auto;
  font-family: var(--sans);
  text-transform: uppercase;
  letter-spacing: 0.05em;
}
.kept-row code {
  min-width: 0;
  font-family: var(--mono);
  color: var(--text2);
  overflow-wrap: anywhere;
}
</style>
