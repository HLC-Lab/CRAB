<script setup lang="ts">
// A wrapper's source: read-only, or (for a wrapper in this laptop's local/wrappers) an Edit button
// that swaps the text for a plain textarea. Save writes it through the backend, which refuses a
// text that does not parse or a file that changed on disk. The edit state lives in the store.
import { computed, nextTick, ref } from "vue";
import type { WrapperSource, WrapperTarget } from "@/api/types";
import { testApp, testView } from "@/lib/wrapperTree";
import { useWrappersStore } from "@/stores/wrappers";

const props = defineProps<{
  target: WrapperTarget;
  relpath: string;
  source: WrapperSource;
  /** The wrapper sits in the untracked local/wrappers folder. */
  local: boolean;
}>();

const store = useWrappersStore();
const key = computed(() => `${props.target.id}:${props.relpath}`);
const draft = computed(() => store.drafts[key.value]);
const editing = computed(() => draft.value !== undefined);
const editable = computed(() => store.canEdit(props.target, props.relpath, props.local));
const saveable = computed(() => store.canSave(props.target.id, props.relpath));
const saving = computed(() => !!store.saving[key.value]);
const saveError = computed(() => store.saveError[key.value]);
const saved = computed(() => !!store.saved[key.value]);

const box = ref<HTMLTextAreaElement | null>(null);
// As tall as the file (a little more), within 8 to 28 lines; the corner handle resizes it.
const rows = computed(() =>
  Math.min(28, Math.max(8, props.source.code.text.split("\n").length + 2)),
);
async function edit() {
  await store.startEdit(props.target.id, props.relpath);
  await nextTick();
  box.value?.focus();
}
function onInput(e: Event) {
  store.drafts[key.value] = (e.target as HTMLTextAreaElement).value;
  // The refusal was about the text as it was.
  store.saveError[key.value] = undefined;
}
function save() {
  void store.saveSource(props.target.id, props.relpath, draft.value ?? "");
}
function cancel() {
  store.cancelEdit(props.target.id, props.relpath);
}

// After a save: the wrapper's sample cases can run at once, with their verdict next to the button
// (the full result is under Samples).
const app = computed(() => testApp(props.relpath));
const testKey = computed(() => `${props.target.id}:${app.value}`);
const testRunning = computed(() => !!store.testing[testKey.value]);
const testFailed = computed(() => store.testError[testKey.value]);
const tested = computed(() => {
  const result = store.tests[testKey.value];
  return result ? testView(result, props.relpath) : null;
});
</script>

<template>
  <div class="src">
    <template v-if="editing">
      <textarea
        ref="box"
        class="box"
        aria-label="Source"
        spellcheck="false"
        autocomplete="off"
        wrap="off"
        :rows="rows"
        :value="draft"
        @input="onInput"
      ></textarea>
      <p v-if="saveError" class="error" role="alert">{{ saveError }}</p>
      <div class="row">
        <button type="button" class="btn primary" :disabled="!saveable" @click="save">
          {{ saving ? "Saving…" : "Save" }}
        </button>
        <button type="button" class="btn" :disabled="saving" @click="cancel">Cancel</button>
      </div>
    </template>

    <template v-else>
      <pre class="code" aria-label="Source"><code>{{ source.code.text }}</code></pre>
      <p v-if="source.code.truncated" class="quiet">
        Only the first 256 KiB are shown; the file is longer.
      </p>
      <div v-if="editable || saved" class="row">
        <button v-if="editable" type="button" class="btn" @click="edit">Edit</button>
        <template v-if="saved">
          <span role="status">Saved</span>
          <button
            v-if="app"
            type="button"
            class="btn"
            :disabled="testRunning"
            @click="store.runTest(target.id, relpath)"
          >
            {{ testRunning ? "Testing…" : "Test" }}
          </button>
          <span v-if="testFailed" class="bad" role="alert">{{ testFailed.message }}</span>
          <span v-else-if="tested" :class="tested.tone">{{ tested.text }}</span>
        </template>
      </div>
    </template>
  </div>
</template>

<style scoped>
.src {
  min-width: 0;
}
code,
pre,
.box {
  font-family: var(--mono);
}
.code,
.box {
  display: block;
  box-sizing: border-box;
  width: 100%;
  max-height: 32rem;
  overflow: auto;
  padding: 0.75rem 1rem;
  background: var(--bg1);
  border: 1px solid var(--border);
  border-radius: var(--r);
  white-space: pre;
  overflow-wrap: normal;
  color: var(--text);
  font-size: 0.9em;
  line-height: 1.45;
}
.box {
  max-height: none;
  resize: vertical;
}
.box:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.row {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 0.5rem 1rem;
  margin-top: 0.75rem;
}
.quiet,
.muted {
  color: var(--text3);
}
.ok {
  color: var(--text);
}
.bad,
.error {
  color: var(--danger);
}
.error {
  margin-top: 0.5rem;
  white-space: pre-line;
}
.btn {
  border: 1px solid var(--border);
  background: var(--bg2);
  color: var(--text);
  border-radius: var(--r);
  padding: 0.3rem 0.8rem;
  cursor: pointer;
  font-family: inherit;
  font-size: inherit;
}
.btn:hover {
  border-color: var(--border2);
}
.btn.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
}
.btn:disabled {
  opacity: 0.5;
  cursor: default;
}
</style>
