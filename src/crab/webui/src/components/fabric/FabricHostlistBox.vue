<script setup lang="ts">
// The permanent hostlist box: type a Slurm hostlist and the selection follows; select on the map
// and the box shows the compact hostlist. While you type, a valid list applies after a short
// pause (Enter applies at once); an invalid one only says why and leaves the selection alone.
// When you leave the box it shows the selection's own hostlist again.
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { applyHostlistText, hostlistText, type HostlistApply } from "@/lib/fabricFacets";
import type { FabricIndex } from "@/lib/fabricIndex";
import { compressHostlist } from "@/lib/hostlist";
import type { NodeSelection } from "@/lib/selection";

const props = defineProps<{
  index: FabricIndex;
  selection: NodeSelection;
  /** Bumps whenever the selection changes; the bitset is not reactive. */
  version: number;
}>();
const emit = defineEmits<{ changed: [] }>();

/** How long typing pauses before a valid hostlist is applied. */
const APPLY_DELAY_MS = 350;

const input = ref<HTMLInputElement | null>(null);
const text = ref(hostlistText(props.selection, props.index));
const result = ref<HostlistApply>({ error: null, unknown: [] });
// The selection version the box already shows: a bump from elsewhere (a state poll) must not
// rewrite what the user is typing, and our own edit must not echo back.
let seen = props.selection.version;
let timer: ReturnType<typeof setTimeout> | null = null;

// A real example for the placeholder: the first nodes of this fabric. It says "e.g." so it is never
// taken for a typed selection.
const placeholder = computed(() => `e.g. ${compressHostlist(props.index.hosts.slice(0, 3))}`);

const note = computed(() => {
  if (result.value.error !== null) return result.value.error;
  const unknown = result.value.unknown;
  if (unknown.length === 0) return "";
  const shown = unknown.slice(0, 3).join(", ");
  const more = unknown.length > 3 ? ` and ${unknown.length - 3} more` : "";
  return `Not nodes of this fabric: ${shown}${more}`;
});

function clearTimer() {
  if (timer !== null) clearTimeout(timer);
  timer = null;
}

function apply() {
  clearTimer();
  result.value = applyHostlistText(props.selection, props.index, text.value);
  if (result.value.error === null) {
    seen = props.selection.version;
    emit("changed");
  }
}

function onInput() {
  clearTimer();
  result.value = { error: null, unknown: [] };
  timer = setTimeout(apply, APPLY_DELAY_MS);
}

function show() {
  seen = props.selection.version;
  text.value = hostlistText(props.selection, props.index);
  result.value = { error: null, unknown: [] };
}

function onBlur() {
  if (timer !== null) apply();
  // A list with unknown names keeps its note; a clean one gives way to the selection's own text.
  if (result.value.error === null && result.value.unknown.length === 0) show();
}

watch(
  () => [props.selection, props.index],
  () => show(),
);
watch(
  () => props.version,
  () => {
    if (props.selection.version !== seen) show();
  },
);

onBeforeUnmount(clearTimer);

defineExpose({ focus: () => input.value?.focus() });
</script>

<template>
  <div class="fv-hostlist">
    <label class="hl-label" for="fabric-hostlist">Hostlist</label>
    <input
      id="fabric-hostlist"
      ref="input"
      v-model="text"
      type="text"
      class="hl-input"
      :class="{ bad: result.error !== null }"
      spellcheck="false"
      autocomplete="off"
      :placeholder="placeholder"
      :aria-invalid="result.error !== null"
      aria-describedby="fabric-hostlist-note"
      @blur="onBlur"
      @input="onInput"
      @keydown.enter.prevent="apply"
    />
    <p
      id="fabric-hostlist-note"
      class="hl-note"
      :class="{ bad: result.error !== null }"
      role="status"
    >
      {{ note }}
    </p>
  </div>
</template>

<style scoped>
.fv-hostlist {
  position: relative;
  flex: 0 1 auto;
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.hl-label {
  font-size: var(--fs-small);
  color: var(--text3);
}
.hl-input {
  flex: 0 1 260px;
  width: 260px;
  min-width: 150px;
  max-width: 100%;
  height: 28px;
  padding: 0 10px;
  font: var(--fs-small) var(--mono);
  color: var(--text);
  background: var(--bg1);
  border: 1px solid var(--border);
  border-radius: 4px;
}
.hl-input::placeholder {
  color: var(--text3);
}
.hl-input:focus-visible {
  outline: 2px solid var(--fab-select);
  outline-offset: 1px;
}
.hl-input.bad {
  border-color: var(--danger);
}
.hl-note {
  position: absolute;
  top: 100%;
  right: 0;
  z-index: 5;
  max-width: 420px;
  margin: 3px 0 0;
  padding: 0;
  font: var(--fs-small) var(--mono);
  color: var(--text2);
  background: var(--bg);
}
.hl-note:empty {
  display: none;
}
.hl-note.bad {
  color: var(--danger);
}
@media (max-width: 36rem) {
  .fv-hostlist {
    flex: 1;
  }
  .hl-label {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
  }
  .hl-input {
    flex: 1;
    width: auto;
    min-width: 0;
  }
  .hl-note {
    left: 0;
    right: auto;
  }
}
</style>
