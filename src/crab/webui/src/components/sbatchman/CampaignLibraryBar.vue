<script setup lang="ts">
// Campaign save/load library, mirroring components/author/LibraryBar.vue:
// New / Browse… / Save, a searchable Browse overlay (hover duplicate/delete), and
// a discard-unsaved-changes guard gated on store.isDirty. Unlike the Author page,
// the campaign name is an always-visible field here (no Basics tab to hide it in),
// so there is no separate name-prompt-on-save modal.
import { computed, ref } from "vue";
import type { CampaignEntry } from "@/api/types";
import { useSbatchmanStore } from "@/stores/sbatchman";
import ConfirmModal from "@/components/ConfirmModal.vue";
import ModalDialog from "@/components/ModalDialog.vue";

const emit = defineEmits<{
  // Fired after the campaign actually changed underneath the parent (a fresh
  // blank campaign, or a loaded library entry), so it can reset pane selection.
  new: [];
  opened: [];
}>();

const store = useSbatchmanStore();

// A saved entry's own group count, without deriving a full SbatchmanCampaign
// (that needs a live store, not an arbitrary library entry).
function groupCount(e: CampaignEntry): number {
  const spec = e.spec as { groups?: unknown[] };
  return Array.isArray(spec.groups) ? spec.groups.length : 0;
}

// Browse overlay (searchable library picker)
const showOpen = ref(false);
const openQuery = ref("");
const filteredLibrary = computed(() => {
  const q = openQuery.value.trim().toLowerCase();
  const lib = store.library;
  return q ? lib.filter((e) => e.name.toLowerCase().includes(q)) : lib;
});
async function openEntry(id: string) {
  await store.open(id);
  emit("opened");
  showOpen.value = false;
  openQuery.value = "";
}

function duplicateLibraryEntry(id: string): void {
  store.duplicateCampaign(id);
  showOpen.value = false;
  openQuery.value = "";
}

const removeLibraryTarget = ref<{ id: string; name: string } | null>(null);
function requestRemoveLibraryEntry(id: string, name: string): void {
  removeLibraryTarget.value = { id, name };
}
// Deleting the campaign that is open in the editor also resets the editor, so
// unsaved edits would go with it: say so in the confirmation.
const removeMessage = computed(() => {
  const t = removeLibraryTarget.value;
  if (!t) return "";
  const base = `Delete “${t.name}”? This cannot be undone.`;
  return t.id === store.entryId && store.isDirty
    ? `${base} It is open in the editor with unsaved changes, which will be lost too.`
    : base;
});
async function confirmRemoveLibraryEntry(): Promise<void> {
  const t = removeLibraryTarget.value;
  removeLibraryTarget.value = null;
  if (!t) return;
  const wasOpen = t.id === store.entryId;
  await store.removeCampaign(t.id);
  if (wasOpen && store.entryId === null) emit("new"); // only if it was really removed
}

// Discard-unsaved-changes guard for "+ New" and "Browse…", gated on real
// dirtiness (store.isDirty).
const showDiscardConfirm = ref(false);
const pendingAction = ref<"new" | "open" | null>(null);

function requestNew(): void {
  if (store.isDirty) {
    pendingAction.value = "new";
    showDiscardConfirm.value = true;
  } else {
    store.newCampaign();
    emit("new");
  }
}
function requestBrowse(): void {
  if (store.isDirty) {
    pendingAction.value = "open";
    showDiscardConfirm.value = true;
  } else {
    showOpen.value = true;
  }
}
function confirmDiscard(): void {
  showDiscardConfirm.value = false;
  if (pendingAction.value === "new") {
    store.newCampaign();
    emit("new");
  } else if (pendingAction.value === "open") {
    showOpen.value = true;
  }
  pendingAction.value = null;
}
</script>

<template>
  <header class="bar">
    <div class="grp">
      <button class="btn" @click="requestNew">+ New</button>
      <button class="btn" @click="requestBrowse">Browse…</button>
      <input
        v-model="store.name"
        class="name"
        placeholder="Jobs file name"
        title="Jobs file name (used for the saved entry and the YAML file name)"
      />
      <button class="btn primary" :disabled="store.busy" @click="store.save">
        {{ store.busy ? "Saving…" : "Save" }}
      </button>
    </div>
  </header>

  <!-- Discard-unsaved-changes confirm, for New/Browse when the campaign is dirty -->
  <ConfirmModal
    v-if="showDiscardConfirm"
    title="Discard unsaved changes?"
    :message="`${pendingAction === 'new' ? 'Starting a new jobs file' : 'Opening another jobs file'} will discard the changes you haven't saved.`"
    confirm-label="Discard"
    @confirm="confirmDiscard"
    @cancel="showDiscardConfirm = false"
  />

  <!-- Browse overlay: searchable library picker with hover duplicate/delete -->
  <ModalDialog
    v-if="showOpen"
    class="modal-bg"
    dialog-class="open-modal"
    label="Open a saved jobs file"
    @close="showOpen = false"
  >
    <input v-model="openQuery" class="search" placeholder="Search saved jobs files…" autofocus />
    <ul class="open-list">
      <li v-for="e in filteredLibrary" :key="e.id" :class="{ current: e.id === store.entryId }">
        <div class="open-main">
          <button
            type="button"
            class="open-name"
            :aria-current="e.id === store.entryId ? 'true' : undefined"
            @click="openEntry(e.id)"
          >
            {{ e.name }}
          </button>
          <span class="open-actions">
            <button
              type="button"
              class="icon-btn"
              title="Duplicate jobs file"
              @click.stop="duplicateLibraryEntry(e.id)"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <rect x="9" y="9" width="11" height="11" rx="2" />
                <path d="M5 15V5a2 2 0 0 1 2-2h10" />
              </svg>
            </button>
            <button
              type="button"
              class="icon-btn danger"
              title="Delete jobs file"
              @click.stop="requestRemoveLibraryEntry(e.id, e.name)"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M5 7h14" />
                <path d="M9 7V5h6v2" />
                <path d="M7 7l1 13h8l1-13" />
              </svg>
            </button>
          </span>
        </div>
        <div class="open-sub">
          <span class="open-count"
            >{{ groupCount(e) }} group{{ groupCount(e) === 1 ? "" : "s" }}</span
          >
          <span class="open-date">Updated {{ e.updated_at.slice(0, 10) }}</span>
        </div>
      </li>
      <li v-if="!filteredLibrary.length" class="empty">
        {{ store.library.length ? "No matching jobs files." : "No saved jobs files yet." }}
      </li>
    </ul>
  </ModalDialog>

  <ConfirmModal
    v-if="removeLibraryTarget"
    title="Delete this jobs file?"
    :message="removeMessage"
    confirm-label="Delete"
    @confirm="confirmRemoveLibraryEntry"
    @cancel="removeLibraryTarget = null"
  />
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
.btn:disabled {
  opacity: 0.4;
  cursor: default;
}
.btn.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
}
.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: 1px solid transparent;
  color: var(--text2);
  border-radius: var(--r);
  padding: 0.2rem;
  cursor: pointer;
}
.icon-btn:hover {
  border-color: var(--border);
  color: var(--text);
}
.icon-btn svg {
  width: 18px;
  height: 18px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.75;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.name {
  width: 16rem;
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

.empty {
  color: var(--text3);
  font-size: var(--t-md);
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

/* Open overlay. The dialog container (.open-modal) lives in ModalDialog, not in
   this component's markup, so its rules reach it through :deep(). */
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
.open-list {
  list-style: none;
  max-height: 24rem;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
}
.open-list li {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  padding: 0.55rem 0.65rem;
  border: 1px solid transparent;
  border-radius: var(--r);
}
.open-list li:hover,
.open-list li:focus-within {
  background: var(--bg2);
}
.open-list li.current {
  border-color: var(--accent);
}
.open-main {
  display: flex;
  align-items: center;
}
.open-name {
  background: transparent;
  border: none;
  padding: 0;
  font: inherit;
  text-align: left;
  cursor: pointer;
  color: var(--text);
  font-weight: 600;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* The entry's whole row opens it: the button stretches over the row, and the
   action buttons sit above that layer. */
.open-name::after {
  content: "";
  position: absolute;
  inset: 0;
}
.open-actions {
  position: relative;
  z-index: 1;
  margin-block: -0.3rem;
  display: inline-flex;
  align-items: center;
  gap: 0.15rem;
  opacity: 0;
  transition: opacity 0.1s ease;
}
.open-list li:hover .open-actions,
.open-list li:focus-within .open-actions {
  opacity: 1;
}
.open-sub {
  display: flex;
  align-items: center;
  gap: 0.6rem;
}
.open-count {
  color: var(--text2);
  font-size: var(--t-sm);
  font-weight: 500;
}
.open-date {
  color: var(--text3);
  font-size: var(--t-xs);
}
</style>
