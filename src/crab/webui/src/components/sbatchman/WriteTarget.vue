<script setup lang="ts">
// The "Write to umbrella" block in the SbatchMan page's sticky top bar: where the file will
// land in the umbrella clone on this machine, the benchmark folder it goes into (existing folders
// are suggested, a new name is allowed) and the Save jobs file button. When saving is not possible the reason
// sits next to the button: a problem count that opens the problem list, or the reason there is no
// umbrella. When the clone already has a file with this name it asks whether to replace it. The
// problem count opens the list of problems right under the button (a popover that hangs below the
// bar, so the sticky bar stays one compact row). Presentational only: the store owns the state and
// does the API call.
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { JobsFileWritten } from "@/api/types";
import CopyButton from "@/components/CopyButton.vue";
import SyncButton from "@/components/SyncButton.vue";
// Only commands get a copy icon; a lone flag mentioned in a sentence (`--dry-run`) does not.
import { isCopyableCommand } from "@/lib/clipboard";

// What the folder is, for the field's tooltip.
const BENCHMARK_HINT =
  "A folder under benchmarks/ in the umbrella on this laptop. The jobs file is written there. Pick one or type a new name. Leave it empty to use the first folder in the list (alphabetical order); the grey text in the empty field is that default, not a value you typed.";

const props = defineProps<{
  /** The umbrella clone was found; without it nothing can be written. */
  umbrellaOk: boolean;
  /** Why there is no umbrella, with commands between backticks. */
  noUmbrellaReason: string;
  /** Where the file will land on this machine, from the store. Empty until known. */
  targetPath: string;
  busy: boolean;
  /** Number of validation problems; Save jobs file is disabled while it is above zero. */
  problemCount: number;
  /** The problems themselves (validateCampaign output), listed when the count is pressed. */
  issues: string[];
  canWrite: boolean;
  /** The folder as typed, and the one used when it is empty. */
  benchmark: string;
  defaultBenchmark: string;
  /** Existing benchmark folders, offered as suggestions. */
  benchmarks: string[];
  /** Why the folder blocks Save jobs file, if it does. */
  benchmarkProblem: string | null;
  lastWrite: JobsFileWritten | null;
  /** What to do after the write (nothing is launched), one step per line; commands sit between backticks. */
  nextStep: string;
  /** The clone already has a file with this name: ask before replacing it. */
  needsOverwrite: boolean;
}>();
const emit = defineEmits<{
  "update:benchmark": [string];
  write: [];
  replace: [];
}>();

// The problem list: toggled by the count, closed by Escape, a click elsewhere, or when the
// last problem is fixed (the count is gone then).
const root = ref<HTMLElement | null>(null);
const problemsOpen = ref(false);
function onDocClick(e: MouseEvent): void {
  if (problemsOpen.value && root.value && !root.value.contains(e.target as Node)) {
    problemsOpen.value = false;
  }
}
function onKey(e: KeyboardEvent): void {
  if (e.key === "Escape") problemsOpen.value = false;
}
onMounted(() => {
  document.addEventListener("click", onDocClick);
  document.addEventListener("keydown", onKey);
});
onBeforeUnmount(() => {
  document.removeEventListener("click", onDocClick);
  document.removeEventListener("keydown", onKey);
});
watch(
  () => props.problemCount,
  (n) => {
    if (n === 0) problemsOpen.value = false;
  },
);

// The directory part is dimmed context, the file name is what changes with the jobs file name.
const targetDir = computed(() => props.targetPath.slice(0, props.targetPath.lastIndexOf("/") + 1));
const targetFile = computed(() => props.targetPath.slice(props.targetPath.lastIndexOf("/") + 1));

/** Text with commands between backticks: odd parts are code. */
function codeParts(text: string): { text: string; code: boolean }[] {
  return text.split("`").map((part, i) => ({ text: part, code: i % 2 === 1 }));
}
const reasonParts = computed(() => codeParts(props.noUmbrellaReason));
const nextStepLines = computed(() =>
  props.nextStep
    .split("\n")
    .filter(Boolean)
    .map((line) => codeParts(line)),
);
/** The step that names `sbatchman sync`: the Sync now button sits on that line. */
function isSyncStep(parts: { text: string; code: boolean }[]): boolean {
  return parts.some((p) => p.code && p.text === "sbatchman sync");
}
</script>

<template>
  <section ref="root" class="write-target" aria-label="Write to umbrella">
    <div class="main">
      <div v-if="umbrellaOk" class="lbl folder">
        <label class="seclabel" for="benchmark-folder">Benchmark folder</label>
        <input
          id="benchmark-folder"
          list="benchmark-folders"
          autocomplete="off"
          spellcheck="false"
          :value="benchmark"
          :placeholder="defaultBenchmark || 'a folder name'"
          :title="BENCHMARK_HINT"
          :aria-invalid="benchmarkProblem ? 'true' : undefined"
          @input="emit('update:benchmark', ($event.target as HTMLInputElement).value)"
        />
        <datalist id="benchmark-folders">
          <option v-for="b in benchmarks" :key="b" :value="b" />
        </datalist>
      </div>
      <p v-else class="none" role="status">
        <template v-for="(part, i) in reasonParts" :key="i"
          ><code v-if="part.code">{{ part.text }}</code
          ><template v-else>{{ part.text }}</template></template
        >
      </p>

      <div class="go">
        <button
          v-if="problemCount"
          type="button"
          class="problems"
          title="Show what to fix"
          aria-controls="write-problems"
          :aria-expanded="problemsOpen"
          @click="problemsOpen = !problemsOpen"
        >
          {{ problemCount }} problem{{ problemCount === 1 ? "" : "s" }}
        </button>
        <button type="button" class="btn primary" :disabled="!canWrite" @click="emit('write')">
          {{ busy ? "Saving…" : "Save jobs file" }}
        </button>
      </div>
    </div>

    <!-- The whole path, wrapped rather than cut: it is where the file goes. After a write the
         notice below names the path it wrote, so this line makes way for it. -->
    <p v-if="targetPath && !lastWrite" class="staging" :title="targetPath">
      &rarr; <span class="dir">{{ targetDir }}</span
      ><b>{{ targetFile }}</b>
    </p>

    <div v-if="problemsOpen && issues.length" id="write-problems" class="problem-pop">
      <p class="pop-title">
        {{ issues.length }} problem{{ issues.length === 1 ? "" : "s" }} to fix before writing
      </p>
      <ul>
        <li v-for="msg in issues" :key="msg">{{ msg }}</li>
      </ul>
    </div>

    <p v-if="benchmarkProblem" class="out problem" role="alert">{{ benchmarkProblem }}</p>

    <div v-if="needsOverwrite" class="out replace" role="alert">
      <span>This file already exists in the umbrella.</span>
      <button type="button" class="btn" :disabled="busy" @click="emit('replace')">Replace</button>
    </div>

    <div v-if="lastWrite" class="out written" role="status">
      <p class="line">
        <b class="ok">Saved</b> to
        <span class="written-path" :title="lastWrite.path">{{ lastWrite.relative_path }}</span>
      </p>
      <div v-for="(parts, n) in nextStepLines" :key="n" class="line steps">
        <span class="step"
          ><template v-for="(part, i) in parts" :key="i"
            ><template v-if="part.code"
              ><code>{{ part.text }}</code
              ><CopyButton v-if="isCopyableCommand(part.text)" :text="part.text" /></template
            ><template v-else>{{ part.text }}</template></template
          ></span
        >
        <SyncButton v-if="isSyncStep(parts)" />
      </div>
    </div>
  </section>
</template>

<style scoped>
.write-target {
  position: relative;
  margin-left: auto;
  min-width: 0;
  max-width: 100%;
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  border: 1px solid var(--border);
  border-radius: var(--r2);
  background: var(--bg1);
  padding: 0.45rem 0.45rem 0.45rem 0.9rem;
}
.main {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.8rem;
}
.lbl {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
  min-width: 0;
}
.seclabel {
  font-family: var(--sans);
  font-size: var(--t-xs);
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text2);
  font-weight: 700;
}
.folder input {
  width: 11rem;
  background: var(--bg2);
  border: 1px solid var(--border);
  color: var(--text);
  border-radius: var(--r);
  padding: 0.35rem 0.5rem;
  font-family: var(--mono);
  font-size: var(--t-sm);
}
.folder input:focus {
  outline: none;
  border-color: var(--accent);
}
.folder input[aria-invalid="true"] {
  border-color: var(--warn);
}
.out.problem {
  color: var(--warn);
}
/* Its own line under the controls, wrapped when long: nothing of the path is cut off. */
.staging {
  margin: 0;
  max-width: 60rem;
  font-family: var(--mono);
  font-size: var(--t-sm);
  color: var(--text2);
  overflow-wrap: anywhere;
}
.staging b {
  color: var(--text);
  font-weight: 600;
}
/* Hangs under the bar instead of growing it: the sticky bar stays one compact row. */
.problem-pop {
  position: absolute;
  top: calc(100% + 0.5rem);
  right: 0;
  z-index: 60;
  width: min(34rem, 90vw);
  max-height: 50vh;
  overflow: auto;
  padding: 0.6rem 0.9rem;
  background: var(--bg1);
  border: 1px solid var(--warn);
  border-radius: var(--r2);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
  font-size: var(--t-sm);
  color: var(--warn);
}
.pop-title {
  margin: 0 0 0.25rem;
  font-weight: 600;
}
.problem-pop ul {
  margin: 0;
  padding-left: 1.1rem;
  color: var(--text2);
}
.none {
  margin: 0;
  color: var(--text2);
  font-size: var(--t-sm);
  padding: 0.4rem 0;
}
.none code {
  font-family: var(--mono);
  color: var(--text);
}
.go {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  flex-shrink: 0;
}
.problems {
  background: transparent;
  border: none;
  color: var(--warn);
  font-family: var(--sans);
  font-size: var(--t-sm);
  font-weight: 600;
  text-decoration: underline;
  cursor: pointer;
  padding: 0;
}
.btn {
  background: var(--bg2);
  border: 1px solid var(--border);
  color: var(--text);
  border-radius: var(--r);
  padding: 0.5rem 1.1rem;
  cursor: pointer;
  font-family: var(--sans);
  font-size: var(--t-md);
  font-weight: 700;
  white-space: nowrap;
}
.btn.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
  box-shadow: 0 0 0 3px var(--accent-glow);
}
.btn.primary:disabled {
  box-shadow: none;
}
.btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.out {
  margin: 0;
  max-width: 60rem;
  font-size: var(--t-sm);
  color: var(--text2);
  overflow-wrap: anywhere;
}
.replace {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  color: var(--warn);
}
.replace .btn {
  padding: 0.3rem 0.8rem;
  font-size: var(--t-sm);
}
.written {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}
/* A step is its text, then (for the sync step) the Sync now button and its result on the same
   wrapping row. */
.written .line {
  margin: 0;
}
.written .line.steps {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.2rem 0.7rem;
}
.written .ok {
  color: var(--ok, var(--text));
  font-weight: 700;
}
.written-path {
  color: var(--text);
  font-family: var(--mono);
  overflow-wrap: anywhere;
  word-break: break-all;
}
.written code {
  font-family: var(--mono);
  color: var(--text);
  background: var(--bg2);
  border-radius: var(--r);
  padding: 0.05rem 0.3rem;
  overflow-wrap: anywhere;
}
</style>
