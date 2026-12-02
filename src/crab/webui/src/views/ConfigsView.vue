<script setup lang="ts">
// Configs: edits the umbrella's SbatchMan configs template (configs/clusters.yaml), one tab per
// cluster block. The file is edited line by line by the backend, so its comments stay. A value that
// holds a site placeholder (`{account}`, `{crab_dir}`) is read-only. Syncing and launching stay
// SbatchMan's job (ADR-026):
// after a save the page only names the next steps. `?cluster=&config=` opens a block and a
// config (the link from a jobs file group). The page is plain: no title row (the heading is for
// screen readers only), no helper lines, the shared settings and the node counts on one muted line.
import { computed, nextTick, onMounted, ref } from "vue";
import { useRoute } from "vue-router";
import CommandText from "@/components/CommandText.vue";
import ConfigCard from "@/components/configs/ConfigCard.vue";
import SyncButton from "@/components/SyncButton.vue";
import {
  checkClusterName,
  checkForm,
  checkSiteValue,
  pickCluster,
  type ConfigForm,
} from "@/lib/configs";
import { useConfigsStore } from "@/stores/configs";

const store = useConfigsStore();
const route = useRoute();

const info = computed(() => store.info);
const clusters = computed(() => info.value?.clusters ?? []);
const current = computed(() => clusters.value.find((c) => c.name === store.selected));
const forms = computed<ConfigForm[]>(() => store.drafts[store.selected] ?? []);
const originals = computed(() => store.originals[store.selected] ?? []);
const allowed = computed(() => info.value?.allowed_keys[current.value?.scheduler ?? ""] ?? []);
// SbatchMan's keys are unknown when it cannot be imported: then every field is offered.
const hasPartition = computed(
  () => allowed.value.length === 0 || allowed.value.includes("partition"),
);
const hasQos = computed(() => allowed.value.length === 0 || allowed.value.includes("qos"));
const readable = computed(() => info.value?.exists === true && !info.value.error);

function problemsOf(i: number) {
  const siblings = forms.value.filter((_, j) => j !== i);
  const form = forms.value[i];
  const was =
    form.index === null ? null : (originals.value.find((o) => o.index === form.index) ?? null);
  return checkForm(form, siblings, store.hasNodesVariable, was);
}

const highlight = ref("");
const cards = ref<HTMLElement | null>(null);

async function applyLink(): Promise<void> {
  if (!info.value) return;
  const wantedCluster = typeof route.query.cluster === "string" ? route.query.cluster : "";
  const wantedConfig = typeof route.query.config === "string" ? route.query.config : "";
  const known = clusters.value.some((c) => c.name === store.selected);
  if (wantedCluster || wantedConfig || !known) {
    store.select(pickCluster(info.value, wantedCluster, wantedConfig));
  }
  highlight.value = wantedConfig;
  if (!wantedConfig) return;
  await nextTick();
  const at = forms.value.findIndex((f) => f.name === wantedConfig);
  if (at >= 0) cards.value?.querySelector(`#config-${at}`)?.scrollIntoView({ block: "center" });
}

onMounted(async () => {
  // Unsaved edits survive a trip to another tab: only a clean page is read again.
  if (!store.info || !store.dirty) await store.load();
  await applyLink();
});

function addConfig(): void {
  const at = store.addConfig(store.selected);
  highlight.value = "";
  void nextTick(() => {
    const card = cards.value?.querySelector(`#config-${at}`);
    card?.scrollIntoView({ block: "center" });
    card?.querySelector("input")?.focus();
  });
}

// "+ Add cluster": a name, then the partition and QOS that go into the new block.
const adding = ref(false);
const newName = ref("");
const newPartition = ref("");
const newQos = ref("");
const nameProblem = computed(() =>
  newName.value === ""
    ? ""
    : checkClusterName(
        newName.value,
        clusters.value.map((c) => c.name),
      ),
);
const addProblem = computed(
  () =>
    checkClusterName(
      newName.value,
      clusters.value.map((c) => c.name),
    ) ||
    checkSiteValue("partition", newPartition.value) ||
    checkSiteValue("QOS", newQos.value),
);
function openAdd(): void {
  adding.value = true;
}
function closeAdd(): void {
  adding.value = false;
  newName.value = newPartition.value = newQos.value = "";
}
async function addCluster(): Promise<void> {
  if (addProblem.value) return;
  if (await store.addCluster(newName.value, newPartition.value, newQos.value)) closeAdd();
}

// A shared value on the muted line is one line: a multi-line value reads as a comma list.
function oneLine(value: string): string {
  return value
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "")
    .join(", ");
}

const status = computed(() => {
  if (store.problemCount > 0)
    return `${store.problemCount} ${store.problemCount === 1 ? "problem" : "problems"} to fix before saving`;
  if (store.dirty) return "Unsaved changes";
  return "";
});
</script>

<template>
  <section class="configs">
    <div class="page">
      <h1 class="sr-only">Configs</h1>

      <p v-if="store.loading && !info" class="muted">Reading the configs file…</p>
      <p v-else-if="store.loadError" class="banner err" role="alert">{{ store.loadError }}</p>

      <template v-else-if="info">
        <p v-if="info.error" class="banner err" role="alert">{{ info.error }}</p>
        <p v-else-if="!info.exists" class="banner info">
          This umbrella has no configs template yet. Add the first cluster to create it.
        </p>
        <p v-if="info.notice" class="banner info">{{ info.notice }}</p>
        <ul
          v-if="info.problems.length"
          class="banner warn problems"
          aria-label="Problems in the file"
        >
          <li v-for="p in info.problems" :key="p">{{ p }}</li>
        </ul>

        <div v-if="store.nextSteps.length" class="banner ok next" role="status">
          <button class="x" type="button" aria-label="Dismiss" @click="store.dismissNextSteps()">
            ×
          </button>
          <div class="saved-line">
            <p>
              Saved <code>{{ store.lastSaved }}</code
              >. Not on the cluster yet:
            </p>
            <SyncButton />
          </div>
          <ol>
            <li v-for="s in store.nextSteps" :key="s"><CommandText :text="s" /></li>
          </ol>
        </div>

        <div v-if="readable" class="actionbar">
          <button type="button" class="primary" :disabled="!store.canSave" @click="store.save()">
            {{ store.saving ? "Saving…" : "Save configs" }}
          </button>
          <button type="button" :disabled="!store.dirty || store.saving" @click="store.discard()">
            Discard
          </button>
          <span v-if="status" class="status" :class="{ bad: store.problemCount > 0 }">{{
            status
          }}</span>
          <span v-if="store.saveError" class="status bad" role="alert">{{ store.saveError }}</span>
          <code v-if="info.path" class="path">{{ info.path }}</code>
        </div>

        <div class="tabs" role="tablist" aria-label="Clusters">
          <button
            v-for="c in clusters"
            :key="c.name"
            type="button"
            role="tab"
            class="tab"
            :class="{ active: c.name === store.selected }"
            :aria-selected="c.name === store.selected"
            @click="store.select(c.name)"
          >
            {{ c.name }}
          </button>
          <button type="button" class="tab add" :aria-expanded="adding" @click="openAdd">
            + Add cluster
          </button>
        </div>

        <form v-if="adding || !info.exists" class="addform" @submit.prevent="addCluster">
          <label
            >Cluster name
            <input v-model="newName" autocomplete="off" spellcheck="false" />
            <small v-if="nameProblem" class="err">{{ nameProblem }}</small>
          </label>
          <label
            >Partition
            <input v-model="newPartition" autocomplete="off" spellcheck="false" />
          </label>
          <label
            >QoS
            <input v-model="newQos" autocomplete="off" spellcheck="false" />
          </label>
          <p class="hint">
            Adds a block with this partition, this QoS and no configs, and creates
            <code>site/{{ newName.trim() || "&lt;name&gt;" }}.env</code>.
            <template v-if="store.dirty"> Save or discard your edits first.</template>
          </p>
          <div class="row">
            <button
              type="submit"
              class="primary"
              :disabled="!!addProblem || store.dirty || store.saving"
            >
              Add cluster
            </button>
            <button v-if="info.exists" type="button" @click="closeAdd">Cancel</button>
          </div>
        </form>

        <div v-if="readable" class="line">
          <template v-if="current && current.defaults.length">
            <b>Shared by every config in {{ current.name }}</b>
            <span>({{ current.scheduler || "no scheduler" }}, read-only):</span>
            <span
              v-for="d in current.defaults"
              :key="d.key"
              class="kv"
              :title="d.token ? 'Filled by install.sh from .local/site.yaml' : undefined"
              >{{ d.key }}=<code>{{ oneLine(d.value) }}</code></span
            >
          </template>
          <label
            class="nodes"
            title="The values {nodes} takes in config names, shared by every cluster"
          >
            <b>Node counts</b>
            <input v-model="store.nodesText" placeholder="1, 2, 4, 8" spellcheck="false" />
          </label>
          <small v-if="store.nodesProblem" class="err">{{ store.nodesProblem }}</small>
        </div>

        <div v-if="current && readable" class="panel" role="tabpanel" :aria-label="current.name">
          <ul ref="cards" class="cards">
            <li v-for="(form, i) in forms" :id="`config-${i}`" :key="form.index ?? `new-${i}`">
              <ConfigCard
                :form="form"
                :problems="problemsOf(i)"
                :has-partition="hasPartition"
                :has-qos="hasQos"
                :highlight="highlight !== '' && form.name === highlight"
                @remove="store.removeConfig(store.selected, i)"
              />
            </li>
          </ul>
          <p v-if="!forms.length" class="muted">{{ current.name }} has no configs yet.</p>
          <button type="button" class="addcfg" @click="addConfig">+ Add config</button>
        </div>
      </template>
    </div>
  </section>
</template>

<style scoped>
/* The page scrolls inside itself (app header 48px + status bar above and below), like SbatchMan.
   The scroll container spans the window so its scrollbar sits at the right edge; the content
   column keeps its width in the middle. */
.configs {
  height: calc(100vh - 48px - 2.4rem);
  overflow: auto;
}
.page {
  padding: 1rem 1.5rem 1.5rem;
  max-width: 64rem;
  margin-inline: auto;
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
.path {
  margin-left: auto;
  color: var(--text3);
  font-size: var(--t-sm);
}
.muted {
  color: var(--text3);
}
.banner {
  padding: 0.5rem 0.75rem;
  border-radius: var(--r);
  margin: 0 0 0.9rem;
}
.banner.err {
  background: rgba(245, 101, 101, 0.12);
  color: var(--danger);
  border: 1px solid var(--danger);
  white-space: pre-line;
}
.banner.info {
  background: var(--accent-glow);
  color: var(--text2);
  border: 1px solid var(--border2);
}
.banner.warn {
  border: 1px solid var(--warn);
  color: var(--text2);
  list-style: none;
}
.banner.ok {
  border: 1px solid var(--ok);
  color: var(--text2);
  position: relative;
}
/* The Saved line, then the Sync now button and its result on the same wrapping row. */
.saved-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.2rem 0.7rem;
  padding-right: 1.5rem;
}
.next ol {
  margin: 0.3rem 0 0 1.2rem;
}
.x {
  position: absolute;
  top: 0.2rem;
  right: 0.4rem;
  background: none;
  border: none;
  color: var(--text2);
  cursor: pointer;
  font-size: var(--t-lg);
}
.actionbar {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  margin: 0 0 0.9rem;
  position: sticky;
  top: -1rem;
  z-index: 20;
  background: var(--bg);
  padding: 0.6rem 0;
}
button {
  background: var(--bg2);
  border: 1px solid var(--border);
  color: var(--text);
  border-radius: var(--r);
  padding: 0.35rem 0.8rem;
  font: inherit;
  cursor: pointer;
}
button:hover:not(:disabled) {
  border-color: var(--accent);
}
button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
button.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
}
.status {
  color: var(--text2);
  font-size: var(--t-md);
}
.status.bad {
  color: var(--danger);
  white-space: pre-line;
}
input {
  background: var(--bg2);
  border: 1px solid var(--border);
  color: var(--text);
  border-radius: var(--r);
  padding: 0.35rem 0.5rem;
  font-family: var(--mono);
  font-size: var(--t-md);
}
input:focus {
  outline: none;
  border-color: var(--accent);
}
small {
  color: var(--text3);
  font-size: var(--t-sm);
}
small.err {
  color: var(--danger);
}
.tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem;
  border-bottom: 1px solid var(--border);
  margin-bottom: 1rem;
}
.tab {
  border: none;
  border-radius: var(--r) var(--r) 0 0;
  background: none;
  color: var(--text2);
}
.tab.active {
  color: var(--text);
  box-shadow: inset 0 -2px 0 var(--accent);
  background: var(--sel-bg);
}
.tab.add {
  margin-left: auto;
  color: var(--accent);
}
.addform {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 0.75rem 1rem;
  padding: 0.75rem 0.9rem;
  border: 1px solid var(--border);
  border-radius: var(--r);
  margin-bottom: 1rem;
  background: var(--bg1);
}
.addform label {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  color: var(--text2);
  font-size: var(--t-md);
}
.addform .hint {
  flex: 1 1 100%;
  color: var(--text3);
  font-size: var(--t-sm);
}
.addform .row {
  display: flex;
  gap: 0.5rem;
  flex: 1 1 100%;
}
/* The shared settings and the node counts: one muted line. */
.line {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.2rem 0.6rem;
  margin: 0 0 1.1rem;
  color: var(--text3);
  font-size: var(--t-sm);
}
.line b {
  color: var(--text2);
  font-weight: 500;
}
.kv code {
  color: var(--text2);
  overflow-wrap: anywhere;
}
.kv[title] {
  text-decoration: underline dotted;
}
.nodes {
  display: inline-flex;
  align-items: baseline;
  gap: 0.4rem;
}
.nodes input {
  width: 9rem;
  padding: 0.1rem 0.4rem;
  font-size: var(--t-sm);
}
.cards {
  list-style: none;
  display: flex;
  flex-direction: column;
  margin-bottom: 1rem;
}
.addcfg {
  border-style: dashed;
  color: var(--accent);
}
code {
  font-family: var(--mono);
}
</style>
