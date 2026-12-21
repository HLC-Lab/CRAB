<script setup lang="ts">
// "Where would it land?" in the Jobs rail: three boxes (nodes, GPUs per node, time), a button, and
// the answer of Slurm's `sbatch --test-only` (nothing is submitted): the estimated start in the
// cluster's own clock, the partition and how many nodes, or Slurm's refusal word for word. The
// nodes it would give are drawn on the map by the page. It holds the form only: the page asks the
// store and passes the answer down.
import { computed, ref, watch } from "vue";
import type { ForecastAnswer } from "@/api/types";
import {
  forecastResult,
  formQuery,
  type ForecastForm,
  type ForecastQuery,
} from "@/lib/fabricForecast";

const props = defineProps<{
  /** The form's starting values (they follow the machine: its GPUs per node). */
  defaults: ForecastForm;
  loading: boolean;
  answer: ForecastAnswer | null;
  /** A request that failed (not a refusal by Slurm). */
  error: string | null;
  /** How many of the answer's nodes are on this map. */
  known: number;
}>();

const emit = defineEmits<{ ask: [query: ForecastQuery]; clear: [] }>();

const form = ref<ForecastForm>({ ...props.defaults });
watch(
  () => props.defaults,
  (next) => (form.value = { ...next }),
);

const formError = ref<string | null>(null);
// Open while there is something to read; the visitor can fold it either way.
const folded = ref<boolean | null>(null);
const open = computed(() => folded.value ?? (props.answer !== null || props.error !== null));

const result = computed(() =>
  props.answer === null ? null : forecastResult(props.answer, props.known, Date.now()),
);

function ask() {
  const query = formQuery(form.value);
  if ("error" in query) {
    formError.value = query.error;
    return;
  }
  formError.value = null;
  emit("ask", query);
}

function clear() {
  formError.value = null;
  emit("clear");
}
</script>

<template>
  <details
    class="fc"
    data-testid="forecast"
    :open="open"
    @toggle="folded = ($event.target as HTMLDetailsElement).open"
  >
    <summary>Where would it land?</summary>
    <form class="fc-form" @submit.prevent="ask">
      <label>
        <span>nodes</span>
        <input
          v-model="form.nodes"
          class="fc-in"
          inputmode="numeric"
          autocomplete="off"
          aria-label="Nodes"
          data-testid="forecast-nodes"
        />
      </label>
      <label>
        <span>GPUs per node</span>
        <input
          v-model="form.gpus"
          class="fc-in"
          inputmode="numeric"
          autocomplete="off"
          aria-label="GPUs per node"
          data-testid="forecast-gpus"
        />
      </label>
      <label>
        <span>time</span>
        <input
          v-model="form.time"
          class="fc-in wide"
          autocomplete="off"
          aria-label="Time limit"
          title="Minutes, or 1:30:00, or 1-12:00"
          data-testid="forecast-time"
        />
      </label>
      <button type="submit" class="fc-go" :disabled="loading" data-testid="forecast-ask">
        {{ loading ? "Asking Slurm…" : "Ask" }}
      </button>
    </form>
    <p v-if="formError" class="fc-error" role="alert">{{ formError }}</p>
    <p v-else-if="error" class="fc-error" role="alert">{{ error }}</p>
    <div
      v-if="result"
      class="fc-result"
      :class="result.kind"
      role="status"
      data-testid="forecast-result"
    >
      <span class="fc-text" data-testid="forecast-text">{{ result.text }}</span>
      <span v-if="result.detail" class="fc-detail">{{ result.detail }}</span>
      <button type="button" class="fc-clear" data-testid="forecast-clear" @click="clear">
        Clear
      </button>
    </div>
    <p v-if="result && result.kind === 'start'" class="fc-key" aria-hidden="true">
      <i class="fc-sw"></i>dashed, bold: where Slurm would put it
    </p>
  </details>
</template>

<style scoped>
.fc {
  font: var(--t-sm) var(--mono);
  color: var(--text2);
}
.fc > summary {
  cursor: pointer;
  font: var(--t-xs) var(--mono);
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text3);
}
.fc > summary:hover {
  color: var(--text);
}
.fc-form {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 6px 8px;
  margin-top: 6px;
}
.fc-form label {
  display: flex;
  flex-direction: column;
  gap: 2px;
  color: var(--text3);
}
.fc-in {
  width: 5ch;
  height: 26px;
  padding: 0 6px;
  font: inherit;
  color: var(--text);
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 4px;
}
.fc-in.wide {
  width: 11ch;
}
.fc-in:focus-visible,
.fc-go:focus-visible,
.fc-clear:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.fc-go,
.fc-clear {
  height: 26px;
  padding: 0 10px;
  font: inherit;
  color: var(--text);
  background: var(--bg1);
  border: 1px solid var(--border2);
  border-radius: 4px;
  cursor: pointer;
}
.fc-go:hover:not(:disabled),
.fc-clear:hover {
  border-color: var(--accent);
}
.fc-go:disabled {
  color: var(--text3);
  cursor: progress;
}
.fc-clear {
  margin-left: auto;
  height: 22px;
  padding: 0 8px;
  color: var(--text2);
}
.fc-error {
  margin: 6px 0 0;
  color: var(--warn);
}
.fc-result {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 10px;
  margin-top: 8px;
  padding: 6px 8px;
  background: var(--bg1);
  border: 1px solid var(--border2);
  border-radius: 4px;
}
.fc-result.refused {
  border-color: var(--warn);
}
.fc-text {
  color: var(--text);
}
.fc-result.refused .fc-text {
  color: var(--warn);
}
.fc-detail {
  color: var(--text3);
}
.fc-key {
  margin: 4px 0 0;
  color: var(--text3);
}
.fc-sw {
  display: inline-block;
  width: 10px;
  height: 10px;
  margin-right: 5px;
  vertical-align: -1px;
  border: 2px dashed var(--text);
  border-radius: 2px;
}
</style>
