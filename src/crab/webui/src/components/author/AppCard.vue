<script setup lang="ts">
// One app row inside ExperimentPane's Apps list: wrapper chip, layout-group
// picker (`on`), collect-metrics toggle, remove, args, start/end timing, CPUs,
// environment variables and wrapper attributes.
// `app` is the reactive AppDraft owned by the store's experiment array;
// mutating its fields here writes straight back (same pattern as
// LayoutEditor's `props.layout` mutation).
import { computed } from "vue";
import type { AppDraft } from "@/lib/config";
import { RouterLink } from "vue-router";
import ConfirmButton from "@/components/ConfirmButton.vue";
import WrapperSettings from "@/components/author/WrapperSettings.vue";

const props = defineProps<{
  app: AppDraft;
  index: number;
  otherIndices: number[];
  groupNames: string[];
  colorForGroup: (name: string) => string;
  wrapperWarning: (relpath: string) => string;
  /** The Wrappers page link for a wrapper's summary, null when there is none to show. */
  wrapperLink: (relpath: string) => string | null;
}>();
const emit = defineEmits<{
  remove: [];
  "open-wrapper-picker": [];
}>();
// Local alias so the template can mutate fields (same pattern as
// LayoutEditor's `props.layout` wrapping) without tripping vue/no-mutating-props.
const app = computed(() => props.app);
function addEnv() {
  app.value.env.push({ key: "", value: "" });
}
function removeEnv(i: number) {
  app.value.env.splice(i, 1);
}
// Groups offered by the picker: the layout's groups plus any stale `on` names
// still loaded from the config, so they can be unchecked.
const onChoices = computed(() => {
  const extra = props.app.on.filter((name) => !props.groupNames.includes(name));
  return [...props.groupNames, ...extra];
});
function toggleOn(name: string, checked: boolean): void {
  const current = app.value.on;
  if (checked) {
    if (!current.includes(name)) current.push(name);
  } else {
    const at = current.indexOf(name);
    if (at >= 0) current.splice(at, 1);
  }
}
// An app that starts after another one and names no group runs on that app's nodes (ADR-032).
// Display only: the server-side config check owns the rule and its errors.
const reuseLabel = computed(() =>
  props.app.startKind === "after" ? `on #${props.app.startAfter || "0"}'s nodes` : "",
);
</script>

<template>
  <div class="app">
    <div class="app-row">
      <span class="idx">#{{ index }}</span>
      <button
        class="wrap-chip"
        :class="{ empty: !app.path }"
        title="Choose or change the wrapper"
        @click="emit('open-wrapper-picker')"
      >
        <span class="chip-text">{{ app.path || "Choose wrapper…" }}</span>
        <svg class="chip-ic" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M9 6l6 6-6 6" />
        </svg>
      </button>
      <span v-if="wrapperWarning(app.path)" class="wrap-warn" :title="wrapperWarning(app.path)"
        >&#9888;</span
      >
      <RouterLink
        v-if="wrapperLink(app.path)"
        :to="wrapperLink(app.path) ?? ''"
        class="wrap-about"
        title="Open this wrapper's page: what it measures and how it runs"
        >About this wrapper</RouterLink
      >
      <button
        type="button"
        class="toggle"
        role="switch"
        :aria-checked="app.collect"
        title="Parse and store this app's metrics"
        @click="app.collect = !app.collect"
      >
        <span class="swi" :class="{ off: !app.collect }" />
        collect metrics
      </button>
      <ConfirmButton
        v-slot="{ trigger }"
        :label="app.path || `app #${index}`"
        @confirm="emit('remove')"
      >
        <button type="button" class="icon-btn danger" title="Remove app" @click="trigger">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M5 7h14" />
            <path d="M9 7V5h6v2" />
            <path d="M7 7l1 13h8l1-13" />
          </svg>
        </button>
      </ConfirmButton>
    </div>
    <div v-if="onChoices.length" class="on-pick">
      <span class="on-title">On</span>
      <label v-for="g in onChoices" :key="g" class="on-opt">
        <input
          type="checkbox"
          :checked="app.on.includes(g)"
          @change="toggleOn(g, ($event.target as HTMLInputElement).checked)"
        />
        <span class="on-dot" :style="{ background: colorForGroup(g) }" />
        {{ g }}
      </label>
      <span v-if="!app.on.length" class="on-all">every group</span>
    </div>
    <label class="args"
      >Args, passed to the app's program
      <input v-model="app.args" class="full" placeholder="optional" spellcheck="false" />
    </label>
    <div class="timing">
      <label
        >Starts
        <select v-model="app.startKind">
          <option value="at_start">at start</option>
          <option value="delay">after a delay</option>
          <option value="after">after another app</option>
        </select>
      </label>
      <label v-if="app.startKind === 'delay'">Delay (s) <input v-model="app.startDelay" /></label>
      <label v-if="app.startKind === 'after'"
        >After
        <select v-model="app.startAfter">
          <option v-for="j in otherIndices" :key="j" :value="String(j)">#{{ j }}</option>
        </select>
      </label>
      <span v-if="reuseLabel && !groupNames.length" class="reuse">{{ reuseLabel }}</span>
      <label
        >Ends
        <select v-model="app.endKind">
          <option value="complete">runs to completion</option>
          <option value="force">stops when the others finish</option>
          <option value="timed">stops after N seconds</option>
        </select>
      </label>
      <label v-if="app.endKind === 'timed'">Seconds <input v-model="app.endTimed" /></label>
      <label title="Cores this app runs on, such as 0-15,32"
        >CPUs
        <input v-model="app.cpus" class="cpus" placeholder="all cores" spellcheck="false" />
      </label>
      <label title="Empty: this experiment's value, else the global value"
        >Processes per node
        <input
          v-model="app.ppn"
          class="ppn"
          placeholder="inherit (experiment)"
          inputmode="numeric"
        />
      </label>
    </div>
    <div class="env">
      <div class="env-head">
        <span class="env-title">Environment</span>
        <button type="button" class="env-add" @click="addEnv">+ Add variable</button>
      </div>
      <div v-for="(row, i) in app.env" :key="i" class="env-row">
        <input v-model="row.key" class="env-key" placeholder="NAME" spellcheck="false" />
        <span class="env-eq">=</span>
        <input v-model="row.value" class="env-val" placeholder="value" spellcheck="false" />
        <button type="button" class="icon-btn danger" title="Remove variable" @click="removeEnv(i)">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M6 6l12 12" />
            <path d="M18 6L6 18" />
          </svg>
        </button>
      </div>
    </div>
    <WrapperSettings :app="app" />
  </div>
</template>

<style scoped>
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
input[type="checkbox"] {
  padding: 0;
  accent-color: var(--accent);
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

.app {
  border: 1px solid var(--border);
  border-radius: var(--r2);
  padding: 0.9rem;
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
  background: var(--bg2);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.15);
}
.app-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.idx {
  color: var(--text3);
  font-size: var(--t-sm);
  font-weight: 600;
}
.full {
  width: 100%;
}

/* Wrapper chip (opens the picker) */
.wrap-chip {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  background: var(--bg1);
  border: 1px solid var(--border);
  border-radius: var(--r);
  padding: 0.4rem 0.6rem;
  cursor: pointer;
  color: var(--text);
  font-family: var(--mono);
  font-size: var(--t-md);
  text-align: left;
}
.wrap-chip:hover {
  border-color: var(--accent);
}
.wrap-chip.empty .chip-text {
  color: var(--text3);
}
.chip-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.chip-ic {
  width: 15px;
  height: 15px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
  color: var(--text3);
  flex-shrink: 0;
}
.wrap-warn {
  color: var(--warn);
  font-size: 0.9rem;
  cursor: help;
}
.args {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  color: var(--text2);
  font-size: var(--t-sm);
}
.wrap-about {
  white-space: nowrap;
  color: var(--text3);
  font-family: var(--sans);
  font-size: var(--t-sm);
  text-decoration: none;
}
.wrap-about:hover {
  color: var(--accent);
  text-decoration: underline;
}
.reuse {
  padding-bottom: 0.35rem;
  color: var(--text3);
  font-family: var(--sans);
  font-size: var(--t-sm);
}
.timing {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 0.85rem;
  align-items: end;
  padding-top: 0.5rem;
  border-top: 1px dashed var(--border);
}
.timing label {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  color: var(--text2);
  font-size: var(--t-sm);
}
.cpus {
  width: 9rem;
}
.ppn {
  width: 12rem;
}
.env {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  padding-top: 0.5rem;
  border-top: 1px dashed var(--border);
}
.env-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  color: var(--text2);
  font-size: var(--t-sm);
}
.env-add {
  background: transparent;
  border: none;
  color: var(--accent);
  cursor: pointer;
  font-family: var(--sans);
  font-size: var(--t-sm);
  padding: 0;
}
.env-row {
  display: flex;
  align-items: center;
  gap: 0.4rem;
}
.env-key {
  width: 12rem;
}
.env-val {
  flex: 1;
  min-width: 0;
}
.env-eq {
  color: var(--text3);
  font-family: var(--mono);
}

/* Per-app layout-group picker: checkboxes, none checked = every group */
.on-pick {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem 0.85rem;
  padding-top: 0.45rem;
  border-top: 1px dashed var(--border);
}
.on-title {
  color: var(--text3);
  font-family: var(--sans);
  font-size: var(--t-xs);
  text-transform: uppercase;
  letter-spacing: 0.06em;
  font-weight: 700;
}
.on-opt {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  color: var(--text2);
  font-size: var(--t-sm);
  cursor: pointer;
}
.on-dot {
  width: 8px;
  height: 8px;
  border-radius: 3px;
  flex-shrink: 0;
}
.on-all {
  color: var(--text3);
  font-size: var(--t-sm);
  font-family: var(--sans);
}

/* Collect-metrics toggle switch */
.toggle {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  background: transparent;
  border: none;
  cursor: pointer;
  font-family: var(--sans);
  font-size: var(--t-sm);
  color: var(--text2);
  padding: 0;
  white-space: nowrap;
}
.toggle .swi {
  width: 30px;
  height: 17px;
  border-radius: 999px;
  background: var(--accent);
  position: relative;
  flex-shrink: 0;
  transition: background 0.12s ease;
}
.toggle .swi.off {
  background: var(--bg3);
}
.toggle .swi::after {
  content: "";
  position: absolute;
  top: 2px;
  left: 15px;
  width: 13px;
  height: 13px;
  border-radius: 50%;
  background: #fff;
  transition: left 0.12s ease;
}
.toggle .swi.off::after {
  left: 2px;
  background: var(--text3);
}
</style>
