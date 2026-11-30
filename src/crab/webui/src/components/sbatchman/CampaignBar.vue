<script setup lang="ts">
// Jobs file settings. The dashboard writes no environment (ADR-045): jobs take theirs from the
// SbatchMan config, so this card holds the `configs:` key that tells SbatchMan which configs file
// to read.
// The shared sweep variables are edited here, once; each group's Variables card shows them read-only.
import { computed } from "vue";
import { VARIABLES_COPY } from "@/lib/sbatchman";
import { useSbatchmanStore } from "@/stores/sbatchman";
import VariablesEditor from "@/components/sbatchman/VariablesEditor.vue";

const store = useSbatchmanStore();
// On an umbrella install an empty field writes the umbrella's own configs file: show it.
const derived = computed(() => (store.configsFile.trim() ? "" : store.configsRef));
</script>

<template>
  <div class="bar">
    <label class="configs">
      Configs file
      <input
        v-model="store.configsFile"
        :placeholder="derived || '../../.local/configs.<cluster>.yaml'"
      />
      <small v-if="derived">Empty = {{ derived }} (this cluster's file).</small>
      <small v-else>Empty = no configs: key.</small>
    </label>
    <div class="shared-vars" role="group" :aria-label="VARIABLES_COPY.sharedTitle">
      <span class="label">{{ VARIABLES_COPY.sharedTitle }}</span>
      <VariablesEditor :variables="store.variables" />
    </div>
    <div class="run-files">
      <label class="check">
        <input v-model="store.keepRunFiles" type="checkbox" />
        Keep run files
      </label>
      <label class="check">
        <input v-model="store.saveAppOutput" type="checkbox" />
        Save app output
      </label>
      <small>Check one run's size before a large job.</small>
    </div>
  </div>
</template>

<style scoped>
.bar {
  display: flex;
  flex-direction: column;
  gap: var(--s-2, 0.5rem);
}
.configs {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  max-width: 38rem;
  color: var(--text2);
  font-size: var(--t-md);
}
.shared-vars,
.run-files {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  max-width: 38rem;
  color: var(--text2);
  font-size: var(--t-md);
}
.shared-vars {
  max-width: 46rem;
}
label.check {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 0.4rem;
}
input[type="text"],
input:not([type]) {
  background: var(--bg2);
  border: 1px solid var(--border);
  color: var(--text);
  border-radius: var(--r);
  padding: 0.35rem 0.5rem;
  font-family: var(--mono);
  font-size: var(--t-md);
}
input[type="checkbox"] {
  margin: 0;
  accent-color: var(--accent);
}
input:focus {
  outline: none;
  border-color: var(--accent);
}
.configs small,
.run-files small {
  display: block;
  max-width: 38rem;
  color: var(--text3);
  font-size: var(--t-sm);
}
</style>
