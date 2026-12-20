<script setup lang="ts">
import { computed, onMounted, ref, watch, watchEffect } from "vue";
import { useAuthorStore } from "@/stores/author";
import { useRemotesStore } from "@/stores/remotes";
import { useCatalogStore } from "@/stores/catalog";
import { cloneExperiment, emptyExperiment, validateDraft } from "@/lib/config";
import ConfirmModal from "@/components/ConfirmModal.vue";
import LibraryBar from "@/components/author/LibraryBar.vue";
import AuthorRail from "@/components/author/AuthorRail.vue";
import BasicsPane from "@/components/author/BasicsPane.vue";
import LayoutPane from "@/components/author/LayoutPane.vue";
import RunSettingsPane from "@/components/author/RunSettingsPane.vue";
import ExperimentPane from "@/components/author/ExperimentPane.vue";
import JsonPanel from "@/components/author/JsonPanel.vue";

const store = useAuthorStore();
const remotes = useRemotesStore();
const catalog = useCatalogStore();
const d = store.draft;

// What the main pane shows: a global section or one experiment.
type GlobalId = "job" | "layout" | "run";
const view = ref<{ kind: "global" | "exp"; id: GlobalId | number }>({ kind: "global", id: "job" });
function selectGlobal(id: GlobalId) {
  view.value = { kind: "global", id };
}
function selectExp(i: number) {
  view.value = { kind: "exp", id: i };
}
const sel = computed(() =>
  view.value.kind === "exp" ? (d.experiments[view.value.id as number] ?? null) : null,
);
// Index of the currently-selected experiment, or null when a global section
// is showing. Used to guard the "Remove experiment" action in the pane.
const curExpIndex = computed(() => (view.value.kind === "exp" ? (view.value.id as number) : null));

// -- Cluster source for the wrapper/node pickers ---------------------------
// Shared between BasicsPane (reads it, for the nodes reference) and
// ExperimentPane (owns picking it, for the wrapper catalog), so it lives here.
const connectedClusters = computed(() =>
  remotes.items.filter((r) => r.connected).map((r) => r.name),
);
const sourceCluster = ref("");
watchEffect(() => {
  if (!connectedClusters.value.includes(sourceCluster.value)) {
    sourceCluster.value = connectedClusters.value[0] ?? "";
  }
});

// The selected cluster's wrapper catalog (the one the picker shows), once loaded. Without a
// connected cluster or a loaded list there is nothing to check against.
const wrapperCatalog = computed(() => {
  const cluster = sourceCluster.value;
  const list = cluster ? catalog.benchmarks[cluster]?.wrappers : undefined;
  if (!list) return undefined;
  return { cluster, wrappers: new Set(list.map((w) => w.relpath)) };
});
// ExperimentPane loads the same catalog, but only while an experiment is open; the preview needs
// it whichever pane shows. The store caches it, so this is one request per cluster.
const anyWrapperPath = computed(() => d.experiments.some((e) => e.apps.some((a) => a.path.trim())));
watch(
  [anyWrapperPath, sourceCluster],
  () => {
    const cluster = sourceCluster.value;
    if (anyWrapperPath.value && cluster && !catalog.busy[cluster]) catalog.loadBenchmarks(cluster);
  },
  { immediate: true },
);
const issues = computed(() => validateDraft(d, wrapperCatalog.value));
const showIssues = ref(false);

const showJson = ref(false);

onMounted(() => {
  store.loadLibrary();
  remotes.refresh(); // to know which clusters are connected for the pickers
});

function selectAfterLoad() {
  if (d.experiments.length) selectExp(0);
  else selectGlobal("job");
}

function addExperiment() {
  d.experiments.push(emptyExperiment(`experiment_${d.experiments.length + 1}`));
  selectExp(d.experiments.length - 1);
}

// Removes the experiment at `i` (any row, not necessarily the selected one:
// the rail hover-trash can delete a row without first navigating to it).
function removeExperiment(i: number) {
  d.experiments.splice(i, 1);
  if (view.value.kind !== "exp") return;
  const cur = view.value.id as number;
  if (cur === i) {
    if (d.experiments.length) selectExp(Math.min(i, d.experiments.length - 1));
    else selectGlobal("job");
  } else if (cur > i) {
    view.value = { kind: "exp", id: cur - 1 };
  }
}

// Rail trash icon requests removal via the confirm modal instead of removing
// immediately; the target index is held until the modal is confirmed/cancelled.
const removeExperimentTarget = ref<number | null>(null);
function requestRemoveExperiment(i: number): void {
  removeExperimentTarget.value = i;
}
function confirmRemoveExperiment(): void {
  if (removeExperimentTarget.value !== null) removeExperiment(removeExperimentTarget.value);
  removeExperimentTarget.value = null;
}

// Duplicates the experiment at `i`, inserting the copy right after it and
// selecting it. Mirrors the library's own "<name> copy" naming convention
// (see store/library.py's duplicate()).
function duplicateExperiment(i: number): void {
  const src = d.experiments[i];
  const copy = cloneExperiment(src);
  copy.name = src.name.trim() ? `${src.name.trim()} copy` : "";
  d.experiments.splice(i + 1, 0, copy);
  selectExp(i + 1);
}
</script>

<template>
  <section class="author">
    <LibraryBar v-model:show-json="showJson" @new="selectGlobal('job')" @opened="selectAfterLoad" />

    <p v-if="store.error" class="banner err">{{ store.error }}</p>
    <p v-if="store.notice" class="banner info">{{ store.notice }}</p>

    <!-- Non-blocking shape-validation summary -->
    <div class="validity" :class="issues.length ? 'warn' : 'ok'">
      <button v-if="issues.length" class="vbtn" @click="showIssues = !showIssues">
        ⚠ {{ issues.length }} thing{{ issues.length === 1 ? "" : "s" }} to fix
        <span class="caret">{{ showIssues ? "▾" : "▸" }}</span>
      </button>
      <span v-else class="vok">✓ Ready to submit</span>
      <ul v-if="showIssues && issues.length" class="issue-list">
        <li v-for="(msg, i) in issues" :key="i">{{ msg }}</li>
      </ul>
    </div>

    <div class="layout">
      <AuthorRail
        :view="view"
        @select-global="selectGlobal"
        @select-exp="selectExp"
        @add-experiment="addExperiment"
        @duplicate-experiment="duplicateExperiment"
        @request-remove-experiment="requestRemoveExperiment"
      />

      <!-- Pane section: the selected section or experiment, full width -->
      <section class="pane">
        <!-- GLOBAL · Basics -->
        <template v-if="view.kind === 'global' && view.id === 'job'">
          <BasicsPane :source-cluster="sourceCluster" />
        </template>

        <!-- GLOBAL · Layout -->
        <template v-else-if="view.kind === 'global' && view.id === 'layout'">
          <LayoutPane :source-cluster="sourceCluster" />
        </template>

        <!-- GLOBAL · Run settings (convergence, output & advanced, slurm) -->
        <template v-else-if="view.kind === 'global' && view.id === 'run'">
          <RunSettingsPane />
        </template>

        <!-- EXPERIMENT -->
        <template v-else-if="sel">
          <ExperimentPane
            :exp-index="curExpIndex!"
            v-model:source-cluster="sourceCluster"
            @remove-experiment="removeExperiment"
          />
        </template>

        <p v-else class="empty pad">Select a section or experiment to edit.</p>
      </section>

      <JsonPanel v-if="showJson" @imported="selectAfterLoad" />
    </div>

    <!-- Remove-experiment confirm, triggered from the rail's trash icon -->
    <ConfirmModal
      v-if="removeExperimentTarget !== null"
      title="Remove this experiment?"
      :message="`Remove ${d.experiments[removeExperimentTarget]?.name ? '“' + d.experiments[removeExperimentTarget]!.name + '”' : 'this experiment'}? This cannot be undone.`"
      confirm-label="Remove"
      @confirm="confirmRemoveExperiment"
      @cancel="removeExperimentTarget = null"
    />
  </section>
</template>

<style scoped>
.author {
  padding: 1.25rem 1.5rem;
  max-width: 98rem;
  overflow-x: auto;
}

.layout {
  display: grid;
  grid-template-columns: 15rem minmax(0, 1fr) auto;
  gap: 1rem;
  align-items: start;
}
/* Below 90rem the JSON panel takes a row of its own (see JsonPanel.vue): no third column, so no empty column and gap beside the pane. */
@media (max-width: 90rem) {
  .layout {
    grid-template-columns: 15rem minmax(0, 1fr);
  }
}
@media (max-width: 56rem) {
  .author {
    padding: 1rem 0.75rem;
  }
  .layout {
    grid-template-columns: minmax(0, 1fr);
  }
  .pane {
    padding: 1rem;
  }
}
.pane {
  background: var(--bg1);
  border: 1px solid var(--border);
  border-radius: var(--r2);
  padding: 1.5rem;
  min-height: 18rem;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1.1rem;
}
.empty {
  color: var(--text3);
  font-size: var(--t-md);
}
.empty.pad {
  padding: 2rem;
}

.banner {
  padding: 0.5rem 0.75rem;
  border-radius: var(--r);
  margin-bottom: 1rem;
}
.banner.err {
  background: rgba(245, 101, 101, 0.12);
  color: var(--danger);
  border: 1px solid var(--danger);
}
.banner.info {
  background: var(--accent-glow);
  color: var(--text2);
  border: 1px solid var(--border2);
}

.validity {
  margin-bottom: 1rem;
  font-size: var(--t-md);
}
.validity .vok {
  color: var(--ok);
}
.vbtn {
  background: transparent;
  border: none;
  color: var(--warn);
  cursor: pointer;
  font-family: var(--sans);
  font-size: var(--t-md);
  padding: 0;
}
.caret {
  color: var(--text3);
}
.issue-list {
  list-style: none;
  margin-top: 0.4rem;
  padding-left: 0.5rem;
  border-left: 2px solid var(--warn);
  color: var(--text2);
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
}
</style>
