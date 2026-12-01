<script setup lang="ts">
// Searchable overlay over this laptop's wrapper list (the one the Wrappers page shows, ADR-048).
// The list is loaded by ExperimentPane (it also needs it for each app row's "About this wrapper"
// link), so this component only filters, groups and renders what it is given. "Registered only"
// is the Library's switch (same store flag); a wrapper the jobs file uses stays listed. A row with
// no registered binary can take one right here (the Library's import form, a receipt).
import { computed, ref } from "vue";
import ModalDialog from "@/components/ModalDialog.vue";
import ImportBinaryForm from "@/components/wrappers/ImportBinaryForm.vue";
import type { WrapperEntry } from "@/api/types";
import { pickerFilter, pickerView } from "@/lib/wrapperTree";
import { canImport, isRegistered, isUnregistered, LOCAL_TARGET } from "@/lib/wrappers";
import { useWrappersStore } from "@/stores/wrappers";

const props = defineProps<{
  wrappers: WrapperEntry[];
  busy: boolean;
  /** The list's load error ("" when there is none). */
  error: string;
  /** Relpaths the jobs file uses: they stay listed whatever "Registered only" says. */
  keep: string[];
}>();
const emit = defineEmits<{
  choose: [string];
  close: [];
  retry: [];
}>();

const store = useWrappersStore();

const wrapperQuery = ref("");
const collapsedSuites = ref<Set<string>>(new Set());
function toggleSuite(group: string): void {
  const next = new Set(collapsedSuites.value);
  if (next.has(group)) next.delete(group);
  else next.add(group);
  collapsedSuites.value = next;
}
// A suite stays open while searching, so a match is never hidden inside a
// collapsed suite the user forgot about.
function isSuiteOpen(group: string): boolean {
  return wrapperQuery.value.trim() !== "" || !collapsedSuites.value.has(group);
}

// With nothing registered (a fresh laptop) the filter is off here, whatever the box says.
const filter = computed(() => pickerFilter(props.wrappers, store.registeredOnly));
const view = computed(() =>
  pickerView(props.wrappers, {
    query: wrapperQuery.value,
    registeredOnly: filter.value.registeredOnly,
    keep: props.keep,
  }),
);
const wrapperGroups = computed(() => view.value.groups);
// The path within its suite, e.g. "blink/v7/a2a.py" → "v7/a2a.py".
function subPath(relpath: string, group: string): string {
  return group && relpath.startsWith(group + "/") ? relpath.slice(group.length + 1) : relpath;
}
// The file name, shown as the row's title.
function fileName(relpath: string): string {
  return relpath.slice(relpath.lastIndexOf("/") + 1);
}
// Offer "+ Add" when the typed query isn't already an exact wrapper path.
const trimmedQuery = computed(() => wrapperQuery.value.trim());
const canAddFree = computed(
  () => !!trimmedQuery.value && !props.wrappers.some((w) => w.relpath === trimmedQuery.value),
);

// One Register binary form open at a time.
const registering = ref("");
function toggleRegister(relpath: string): void {
  registering.value = registering.value === relpath ? "" : relpath;
}
</script>

<template>
  <ModalDialog
    class="modal-bg"
    dialog-class="modal card wrapper-modal"
    label="Choose a wrapper"
    @close="emit('close')"
  >
    <header class="wm-head">
      <input
        v-model="wrapperQuery"
        class="search"
        placeholder="Search wrappers by name, path, or group…"
        autofocus
      />
      <label class="wm-reg" title="Hide wrappers with no registered binary on this laptop">
        <input
          type="checkbox"
          :checked="store.registeredOnly"
          @change="store.setRegisteredOnly(($event.target as HTMLInputElement).checked)"
        />
        Registered only
      </label>
      <span class="wm-src">This laptop</span>
    </header>

    <p v-if="busy && !wrappers.length" class="wm-state">Loading wrappers…</p>

    <div v-else class="wrapper-list">
      <p v-if="error" class="wm-hint err">
        {{ error }}
        <button class="btn" @click="emit('retry')">Retry</button>
      </p>
      <p v-if="filter.none" class="wm-hint">
        No wrapper is registered on this laptop yet: showing all.
      </p>
      <p v-if="view.hidden" class="wm-hint">
        {{ view.hidden }} {{ view.hidden === 1 ? "wrapper" : "wrappers" }} not registered on this
        machine {{ view.hidden === 1 ? "is" : "are" }} hidden.
        <button class="wm-link" @click="store.setRegisteredOnly(false)">Show all</button>
      </p>
      <template v-for="[group, items] in wrapperGroups" :key="group">
        <button type="button" class="wg-head" @click="toggleSuite(group)">
          <svg
            class="chev"
            :class="{ open: isSuiteOpen(group) }"
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
            <path d="M9 6l6 6-6 6" />
          </svg>
          <span class="wg-title">{{ group }}</span>
        </button>
        <div v-for="w in items" v-show="isSuiteOpen(group)" :key="w.relpath" class="wrap-item">
          <button
            class="wrap-row"
            :class="{ unloadable: !w.loadable }"
            :title="w.error || w.relpath"
            @click="emit('choose', w.relpath)"
          >
            <span class="wrap-main">
              <span class="wrap-name">{{ fileName(w.relpath) }}</span>
              <span class="wrap-path">{{ subPath(w.relpath, group) }}</span>
            </span>
            <span class="wrap-tags">
              <span v-if="isRegistered(w)" class="tag ok" title="A program is registered for it"
                >registered</span
              >
              <span
                v-else-if="isUnregistered(w)"
                class="tag"
                title="No program is registered for it on this laptop. It can still be chosen."
                >not registered</span
              >
              <span v-if="w.metrics.length" class="tag"
                >{{ w.metrics.length }} metric{{ w.metrics.length === 1 ? "" : "s" }}</span
              >
              <span
                v-if="!w.loadable"
                class="tag warn"
                title="Introspection failed. The path still works."
                >unloadable</span
              >
            </span>
          </button>
          <button
            v-if="isUnregistered(w) && canImport(w)"
            type="button"
            class="wm-link"
            :aria-expanded="registering === w.relpath"
            @click="toggleRegister(w.relpath)"
          >
            Register binary
          </button>
          <ImportBinaryForm
            v-if="registering === w.relpath && isUnregistered(w)"
            class="wm-form"
            :target="LOCAL_TARGET"
            target-label="This laptop"
            :wrapper="w"
            @done="registering = ''"
            @cancel="registering = ''"
          />
        </div>
      </template>
      <p v-if="!wrapperGroups.length && !canAddFree && !view.hidden" class="empty">
        Type a wrapper path to add it.
      </p>
    </div>

    <!-- Force a path that isn't in the list (a wrapper this laptop does not have yet) -->
    <button v-if="canAddFree" class="wm-add" @click="emit('choose', trimmedQuery)">
      + Add "{{ trimmedQuery }}"
      <span class="wm-add-hint">use this path even if it's not in this laptop's wrappers</span>
    </button>
  </ModalDialog>
</template>

<style scoped>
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

.modal-bg {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 50;
}
/* The dialog container (.modal.card.wrapper-modal) lives in ModalDialog, not in
   this component's markup, so its rules reach it through :deep(). */
.modal-bg :deep(.modal) {
  width: min(40rem, 92vw);
  padding: 1.25rem;
}
.modal-bg :deep(.card) {
  background: var(--bg1);
  border: 1px solid var(--border);
  border-radius: var(--r2);
}
.search {
  width: 100%;
  margin-bottom: 0.6rem;
  font-size: var(--t-md);
  padding: 0.5rem 0.6rem;
}
.empty {
  color: var(--text3);
  font-size: var(--t-md);
}

/* shared tag pill (wrapper picker rows) */
.tag {
  font-size: var(--t-xs);
  color: var(--text3);
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 0 0.4rem;
}
.tag.warn {
  color: var(--warn);
  border-color: var(--warn);
}
.tag.ok {
  color: var(--ok);
  border-color: currentColor;
}
.wm-reg {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  font-size: var(--t-sm);
  color: var(--text2);
  white-space: nowrap;
  cursor: pointer;
}
.wm-link {
  background: none;
  border: 0;
  padding: 0;
  color: var(--accent);
  font-family: var(--sans);
  font-size: var(--t-sm);
  white-space: nowrap;
  cursor: pointer;
  text-decoration: underline;
}
.wm-form {
  flex-basis: 100%;
}

.chev {
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
  color: var(--text3);
  transition: transform 0.12s ease;
}
.chev.open {
  transform: rotate(90deg);
  color: var(--accent);
}

/* Wrapper picker overlay */
.modal-bg :deep(.wrapper-modal) {
  width: min(44rem, 94vw);
  padding: 0.75rem;
  display: flex;
  flex-direction: column;
  outline: none;
}
.wm-head {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin-bottom: 0.6rem;
}
.wm-head .search {
  flex: 1;
  margin-bottom: 0;
}
.wm-src {
  font-size: var(--t-sm);
  color: var(--text3);
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 0.1rem 0.5rem;
  white-space: nowrap;
}
.wm-state {
  color: var(--text2);
  font-size: var(--t-md);
  padding: 1rem 0.5rem;
}
.wm-hint {
  color: var(--text3);
  font-size: var(--t-sm);
  padding: 0.3rem 0.2rem;
}
.wm-hint.err {
  color: var(--danger);
}
.wrapper-list {
  max-height: 26rem;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
}
/* Prominent suite headers (wrappers/<suite>/…) */
.wg-head {
  position: sticky;
  top: 0;
  background: var(--bg1);
  color: var(--accent);
  font-family: var(--sans);
  font-size: var(--t-lg);
  font-weight: 700;
  letter-spacing: 0.01em;
  padding: 0.7rem 0.55rem 0.3rem;
  border: none;
  border-bottom: 1px solid var(--border);
  margin-bottom: 0.15rem;
  width: 100%;
  display: flex;
  align-items: center;
  gap: 0.45rem;
  cursor: pointer;
  text-align: left;
}
.wg-head:not(:first-child) {
  margin-top: 0.5rem;
}
.wg-head:hover {
  background: var(--bg2);
}
.wg-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.wrap-item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}
.wrap-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  flex: 1;
  min-width: 0;
  text-align: left;
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--r);
  padding: 0.4rem 0.55rem;
  cursor: pointer;
  color: var(--text);
}
.wrap-row:hover {
  background: var(--bg2);
  border-color: var(--accent);
}
.wrap-row.unloadable {
  opacity: 0.7;
}
.wrap-main {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
  min-width: 0;
}
.wrap-name {
  font-size: var(--t-md);
}
.wrap-path {
  font-size: var(--t-sm);
  color: var(--text3);
  font-family: var(--mono);
}
.wrap-tags {
  display: flex;
  gap: 0.25rem;
  flex-shrink: 0;
}
.wm-add {
  margin-top: 0.5rem;
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
  align-items: flex-start;
  background: var(--bg2);
  border: 1px dashed var(--accent);
  border-radius: var(--r);
  padding: 0.5rem 0.6rem;
  cursor: pointer;
  color: var(--accent);
  font-family: var(--mono);
  font-size: var(--t-md);
  text-align: left;
}
.wm-add:hover {
  background: var(--accent-glow);
}
.wm-add-hint {
  color: var(--text3);
  font-size: var(--t-sm);
}
</style>
