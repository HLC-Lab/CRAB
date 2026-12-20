<script setup lang="ts">
// Choose a layout group's nodes on the cluster: the fabric map of the remote as a dialog. The
// author selects nodes on the map, says how the group should keep that choice (one leaf switch,
// one cell, these exact hosts, or the count only), reads what `crab validate` says the pick would
// run on, and applies. The dialog writes nothing itself: it emits the host names and the form,
// and the Layout pane writes the group through `stores/author.ts` and `lib/layoutPicks.ts`.
//
// The map is the same workspace the fabric page shows (`FabricWorkspace`, variant "picker"), on
// the same fabric store: opening the dialog replaces the selection with the group's hosts.
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { api } from "@/api/client";
import ModalDialog from "@/components/ModalDialog.vue";
import FabricWorkspace from "@/components/fabric/FabricWorkspace.vue";
import type { FabricMode } from "@/lib/fabricFacets";
import { availableForms, type Form } from "@/lib/layoutFromSelection";
import { createPreviewRunner, levelNames, previewLine, type PreviewState } from "@/lib/layoutPicks";
import { useAuthorStore } from "@/stores/author";
import { useFabricStore } from "@/stores/fabric";
import type { CrabConfig } from "@/api/types";

const props = defineProps<{
  remote: string;
  groupName: string;
  /** Position of the group in the layout's group list. */
  groupIndex: number;
  /** The group's current `hosts`, maybe empty: the selection the dialog opens with. */
  initialHosts: string[];
  /** What the parent could not write, shown until the selection or the form changes. */
  applyError?: string;
}>();
const emit = defineEmits<{
  close: [];
  apply: [pick: { nodes: string[]; form: Form }];
  "update:applyError": [message: string];
}>();

const fabric = useFabricStore();
const author = useAuthorStore();
const mode = ref<FabricMode>("state");

// The selection: opens as the group's hosts, once the fabric of this remote is there.
const seedNote = ref("");
let seeded = false;
function seed() {
  const index = fabric.index;
  const selection = fabric.selection;
  if (seeded || index === null || selection === null || fabric.remote !== props.remote) return;
  seeded = true;
  try {
    const unknown = selection.fromHostlist(props.initialHosts.join(","), (name) =>
      index.indexOf.get(name),
    );
    if (unknown.length > 0) {
      const n = unknown.length;
      seedNote.value = `${n} of the group's hosts ${n === 1 ? "was" : "were"} not found on ${props.remote}.`;
    }
  } catch {
    seedNote.value = "The group's hosts could not be read, so none are selected.";
  }
  fabric.selectionChanged();
}
watch(() => [fabric.index, fabric.remote], seed, { immediate: true });

const selected = computed<number[]>(() => {
  void fabric.version;
  if (fabric.index === null || fabric.selection === null || fabric.remote !== props.remote) {
    return [];
  }
  return fabric.selection.indices();
});
const selectedNames = computed<string[]>(() => {
  const index = fabric.index;
  return index === null ? [] : selected.value.map((node) => index.hosts[node]);
});

// The form: the author's choice while the selection still allows it, else the strongest one.
const forms = computed<Form[]>(() =>
  fabric.index === null ? [] : availableForms(fabric.index, selected.value),
);
const chosen = ref<Form | null>(null);
const form = computed<Form | null>(() =>
  chosen.value !== null && forms.value.includes(chosen.value)
    ? chosen.value
    : (forms.value[0] ?? null),
);

const names = computed(() =>
  fabric.index === null ? null : levelNames(fabric.index, fabric.answer?.fabric?.layout_hint),
);
const FORM_LABELS: Record<Form, () => string> = {
  leaf: () => {
    const leaf = names.value?.leaf ?? "leaf";
    return `On one ${leaf === "leaf" ? "leaf switch" : leaf}`;
  },
  within: () => `Within one ${names.value?.unit ?? "group"}`,
  pin: () => "These exact hosts",
  count: () => "Count only (placement is dropped)",
};

// The preview: the draft with this pick applied, checked by `crab validate` on the cluster.
const candidate = computed<{ config: CrabConfig | null; error: string }>(() => {
  const index = fabric.index;
  if (index === null || form.value === null || selectedNames.value.length === 0) {
    return { config: null, error: "" };
  }
  try {
    const config = author.pickConfig(
      index,
      props.remote,
      props.groupIndex,
      selectedNames.value,
      form.value,
    );
    return { config, error: "" };
  } catch (e) {
    return { config: null, error: e instanceof Error ? e.message : "This pick cannot be written." };
  }
});
// The poll refreshes the node states every so often: only a change of the config asks again.
const candidateKey = computed(() => JSON.stringify(candidate.value.config));

const preview = ref<PreviewState>({ kind: "idle" });
const runner = createPreviewRunner<CrabConfig>({
  run: (config) => api.remotes.layoutPreview(props.remote, config),
  onChange: (state) => (preview.value = state),
});
function ask() {
  const config = candidate.value.config;
  if (config === null) {
    runner.cancel();
    preview.value = { kind: "idle" };
  } else {
    runner.schedule(config);
  }
}
watch(candidateKey, ask);
watch([candidateKey, form], () => emit("update:applyError", ""));
onMounted(ask);
onBeforeUnmount(() => runner.cancel());

// The cells of the fabric: a leaf straight under the top switch is in none of them.
const cellIds = computed<ReadonlySet<string> | null>(() =>
  fabric.index === null
    ? null
    : new Set(fabric.index.groups.filter((g) => g.level === 1).map((g) => g.id)),
);

const line = computed(
  () =>
    props.applyError ||
    candidate.value.error ||
    previewLine(preview.value, {
      form: form.value ?? "pin",
      groupName: props.groupName.trim(),
      leafName: names.value?.leaf ?? "leaf",
      unitName: names.value?.unit ?? null,
      cellIds: cellIds.value,
    }),
);
const lineIsError = computed(() => Boolean(props.applyError || candidate.value.error));

const count = computed(() => selectedNames.value.length);
const applyLabel = computed(() =>
  count.value === 0 ? "Use nodes" : `Use ${count.value} ${count.value === 1 ? "node" : "nodes"}`,
);

function apply() {
  if (form.value === null || count.value === 0) return;
  emit("apply", { nodes: selectedNames.value, form: form.value });
}
</script>

<template>
  <ModalDialog
    class="npd-bg"
    dialog-class="npd"
    labelledby="npd-title"
    data-testid="node-picker"
    @close="emit('close')"
  >
    <header class="npd-head">
      <!-- Focus lands on the title, which stays put: the map below re-renders while the
           fabric loads, and focus on one of its controls would fall back to <body>. -->
      <h2 id="npd-title" tabindex="-1" autofocus>
        Choose nodes for {{ groupName }} on {{ remote }}
      </h2>
      <p v-if="seedNote" class="npd-seed" role="status">{{ seedNote }}</p>
    </header>

    <div class="npd-body">
      <FabricWorkspace :name="remote" :mode="mode" variant="picker" @update:mode="mode = $event" />
    </div>

    <footer class="npd-foot">
      <div class="npd-row">
        <fieldset v-if="forms.length" class="npd-forms">
          <legend>Keep the choice as</legend>
          <label v-for="f in forms" :key="f" class="npd-form">
            <input
              type="radio"
              name="npd-form"
              :value="f"
              :checked="form === f"
              @change="chosen = f"
            />
            <span>{{ FORM_LABELS[f]() }}</span>
            <span v-if="f === 'pin' && form === 'pin'" class="npd-tie"
              >This config then only runs on {{ remote }}.</span
            >
          </label>
        </fieldset>
        <p v-else class="npd-hint">Select nodes on the map to choose them for this group.</p>
        <div class="npd-buttons">
          <button type="button" class="npd-btn" @click="emit('close')">Cancel</button>
          <button
            type="button"
            class="npd-btn primary"
            :disabled="count === 0 || form === null"
            @click="apply"
          >
            {{ applyLabel }}
          </button>
        </div>
      </div>
      <p
        class="npd-preview"
        :class="{ error: lineIsError }"
        :role="lineIsError ? 'alert' : 'status'"
        data-testid="picker-preview"
      >
        {{ line }}
      </p>
    </footer>
  </ModalDialog>
</template>

<style scoped>
.npd-bg {
  position: fixed;
  inset: 0;
  /* Above the app header (z-index 100): the dialog is tall and would slide under it. */
  z-index: 110;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.55);
}
/* The dialog container lives in ModalDialog, not in this component's markup, so its rules reach
   it through :deep(). It takes most of the window: the map needs the room. */
.npd-bg :deep(.npd) {
  display: flex;
  flex-direction: column;
  width: min(98vw, 1600px);
  height: min(94vh, 1000px);
  overflow: hidden;
  background: var(--bg1);
  border: 1px solid var(--border2);
  border-radius: var(--r2);
}
.npd-head {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 16px;
  padding: 10px 14px 8px;
  border-bottom: 1px solid var(--border);
}
.npd-head h2 {
  margin: 0;
  font-family: var(--sans);
  font-size: var(--t-lg);
  color: var(--text);
  outline: none;
}
.npd-seed {
  margin: 0;
  font: var(--t-sm) var(--mono);
  color: var(--warn);
}
.npd-body {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.npd-foot {
  padding: 10px 14px 12px;
  border-top: 1px solid var(--border);
  background: var(--bg);
}
.npd-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 20px;
}
.npd-forms {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 18px;
  margin: 0;
  padding: 0;
  border: 0;
  font: var(--t-sm) var(--mono);
  color: var(--text);
}
.npd-forms legend {
  float: left;
  margin-right: 14px;
  padding: 0;
  font: var(--t-sm) var(--mono);
  color: var(--text3);
}
.npd-form {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
}
.npd-form input {
  accent-color: var(--accent);
}
.npd-tie {
  font: var(--t-sm) var(--mono);
  color: var(--warn);
}
.npd-hint {
  margin: 0;
  font: var(--t-sm) var(--mono);
  color: var(--text3);
}
.npd-buttons {
  display: flex;
  gap: 8px;
}
.npd-btn {
  padding: 0.38rem 0.9rem;
  font: var(--t-sm) var(--mono);
  color: var(--text);
  background: var(--bg2);
  border: 1px solid var(--border);
  border-radius: var(--r);
  cursor: pointer;
}
.npd-btn:hover:not(:disabled) {
  border-color: var(--accent);
}
.npd-btn.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--bg);
  font-weight: 600;
}
.npd-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
.npd-preview {
  min-height: 1.3em;
  margin: 8px 0 0;
  font: var(--t-sm) var(--mono);
  color: var(--text2);
}
.npd-preview.error {
  color: var(--danger);
}
</style>
