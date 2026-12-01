<script setup lang="ts">
// The jobs file bar: + New, Open… and the jobs file name. Open lists the `benchmarks/<folder>/*.yaml`
// files of the umbrella clone this server runs in (ADR-048), grouped by folder, with a search box;
// a file the editor cannot hold is shown disabled with the reason, never loaded lossy. Saving is
// the primary button of the write block next to this bar. A discard-unsaved-changes guard sits in
// front of New and Open, gated on store.isDirty.
import { computed, ref } from "vue";
import { useSbatchmanStore } from "@/stores/sbatchman";
import ConfirmModal from "@/components/ConfirmModal.vue";
import ModalDialog from "@/components/ModalDialog.vue";

const emit = defineEmits<{
  // Fired after the jobs file changed underneath the parent (a fresh blank one, or an opened
  // file), so it can reset pane selection.
  new: [];
  opened: [];
}>();

const store = useSbatchmanStore();

const showOpen = ref(false);
const query = ref("");

const matching = computed(() => {
  const q = query.value.trim().toLowerCase();
  const all = store.files;
  return q ? all.filter((f) => `${f.folder}/${f.file}`.toLowerCase().includes(q)) : all;
});
// The folders in listing order, each with its files.
const folders = computed(() => {
  const out: { folder: string; files: typeof matching.value }[] = [];
  for (const f of matching.value) {
    const last = out[out.length - 1];
    if (last && last.folder === f.folder) last.files.push(f);
    else out.push({ folder: f.folder, files: [f] });
  }
  return out;
});

function isCurrent(folder: string, file: string): boolean {
  const o = store.openedFile;
  return o !== null && o.folder === folder && o.file === file;
}

function showDialog(): void {
  query.value = "";
  showOpen.value = true;
  void store.loadFiles();
}
async function openRow(folder: string, file: string): Promise<void> {
  if (await store.openFile(folder, file)) {
    showOpen.value = false;
    emit("opened");
  }
}

// Discard-unsaved-changes guard for "+ New" and "Open…".
const showDiscardConfirm = ref(false);
const pendingAction = ref<"new" | "open" | null>(null);

function run(action: "new" | "open"): void {
  if (action === "new") {
    store.newCampaign();
    emit("new");
  } else {
    showDialog();
  }
}
function request(action: "new" | "open"): void {
  if (store.isDirty) {
    pendingAction.value = action;
    showDiscardConfirm.value = true;
  } else {
    run(action);
  }
}
function confirmDiscard(): void {
  showDiscardConfirm.value = false;
  if (pendingAction.value) run(pendingAction.value);
  pendingAction.value = null;
}
</script>

<template>
  <header class="bar">
    <div class="grp">
      <button class="btn" @click="request('new')">+ New</button>
      <button class="btn" @click="request('open')">Open…</button>
      <input
        v-model="store.name"
        class="name"
        placeholder="Jobs file name"
        title="Jobs file name (it gives the YAML file name)"
      />
      <span class="ext" aria-hidden="true">.yaml</span>
    </div>
  </header>

  <ConfirmModal
    v-if="showDiscardConfirm"
    title="Discard unsaved changes?"
    :message="`${pendingAction === 'new' ? 'Starting a new jobs file' : 'Opening another jobs file'} will discard the changes you haven't saved.`"
    confirm-label="Discard"
    @confirm="confirmDiscard"
    @cancel="showDiscardConfirm = false"
  />

  <ModalDialog
    v-if="showOpen"
    class="modal-bg"
    dialog-class="open-modal"
    label="Open a jobs file"
    @close="showOpen = false"
  >
    <input v-model="query" class="search" placeholder="Search jobs files…" autofocus />
    <p v-if="store.error" class="open-err" role="alert">{{ store.error }}</p>
    <div class="open-list">
      <section v-for="g in folders" :key="g.folder" class="folder">
        <h3>{{ g.folder }}</h3>
        <ul>
          <li
            v-for="f in g.files"
            :key="f.file"
            :class="{ current: isCurrent(f.folder, f.file), refused: f.reason }"
          >
            <button
              type="button"
              class="open-name"
              :disabled="f.reason !== null || store.busy"
              :aria-current="isCurrent(f.folder, f.file) ? 'true' : undefined"
              :aria-describedby="f.reason ? `why-${f.folder}-${f.file}` : undefined"
              @click="openRow(f.folder, f.file)"
            >
              {{ f.file }}
            </button>
            <p v-if="f.reason" :id="`why-${f.folder}-${f.file}`" class="why">
              Cannot open: {{ f.reason }}
            </p>
          </li>
        </ul>
      </section>
      <p v-if="store.filesBusy && !store.files.length" class="empty">Reading the umbrella…</p>
      <p v-else-if="!folders.length" class="empty">
        {{
          store.files.length
            ? "No matching jobs files."
            : "No jobs files in the umbrella yet. Save one and it shows up here."
        }}
      </p>
    </div>
  </ModalDialog>
</template>

<style scoped>
.bar {
  display: flex;
  flex-wrap: wrap;
  gap: 1rem;
}
.grp {
  display: flex;
  gap: 0.4rem;
  align-items: center;
  flex-wrap: wrap;
}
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

.name {
  width: 13rem;
}
.ext {
  color: var(--text3);
  font-family: var(--mono);
  font-size: var(--t-sm);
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

.empty {
  color: var(--text3);
  font-size: var(--t-md);
  padding: 0.4rem 0.65rem;
}

.modal-bg {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 50;
}

/* The dialog container (.open-modal) lives in ModalDialog, not in this component's markup, so its
   rules reach it through :deep(). */
.modal-bg :deep(.open-modal) {
  width: min(34rem, 92vw);
  padding: 0.75rem;
  background: var(--bg1);
  border: 1px solid var(--border);
  border-radius: var(--r2);
  outline: none;
}
.search {
  width: 100%;
  margin-bottom: 0.6rem;
  font-size: var(--t-md);
  padding: 0.5rem 0.6rem;
}
.open-err {
  color: var(--err, #c0392b);
  font-size: var(--t-sm);
  margin-bottom: 0.4rem;
}
.open-list {
  max-height: 24rem;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}
.folder h3 {
  font-size: var(--t-sm);
  font-weight: 600;
  color: var(--text2);
  padding: 0 0.65rem 0.2rem;
}
.folder ul {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
}
.folder li {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  padding: 0.4rem 0.65rem;
  border: 1px solid transparent;
  border-radius: var(--r);
}
.folder li:hover:not(.refused),
.folder li:focus-within {
  background: var(--bg2);
}
.folder li.current {
  border-color: var(--accent);
}
.open-name {
  background: transparent;
  border: none;
  padding: 0;
  font: inherit;
  font-family: var(--mono);
  text-align: left;
  cursor: pointer;
  color: var(--text);
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.open-name:disabled {
  cursor: default;
  color: var(--text3);
  font-weight: 500;
}
.why {
  color: var(--text3);
  font-size: var(--t-xs);
}
</style>
