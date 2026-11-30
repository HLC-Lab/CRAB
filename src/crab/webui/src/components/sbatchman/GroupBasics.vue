<script setup lang="ts">
// A campaign group's SbatchMan-specific fields (tag template, SbatchMan
// config name, node count/ppn) and its sample tags. Deliberately NOT
// BasicsPane: those fields accept a raw `{var}` placeholder (e.g. numnodes
// "{nodes}"), which BasicsPane's shared draft.numnodes field also holds. This
// component checks nothing itself: SbatchMan expands `{var}` at launch time, so
// validateCampaign runs validateDraft on each group's experiment with a
// variable combination already substituted, and reports the problems in the preview.
import { computed } from "vue";
import { RouterLink } from "vue-router";
import type { Draft } from "@/lib/config";
import { configsLink } from "@/lib/configs";
import { CONFIG_HINT, CONFIG_PLACEHOLDER } from "@/lib/sbatchman";

const props = defineProps<{
  tag: string;
  configName: string;
  /** Config names the cluster's configs file defines, offered as suggestions (any text is valid). */
  configNames?: string[];
  /** The template's cluster blocks with their config names: where "Edit configs" opens. */
  clusters?: { name: string; configs: string[] }[];
  draft: Draft;
  samples: string[];
}>();
const emit = defineEmits<{
  "update:tag": [string];
  "update:configName": [string];
}>();

const tagModel = computed({
  get: () => props.tag,
  set: (v: string) => emit("update:tag", v),
});
const configNameModel = computed({
  get: () => props.configName,
  set: (v: string) => emit("update:configName", v),
});
const d = computed(() => props.draft);
// The Configs tab opens at this group's config. The jobs file lives in the Pinia store, so it
// is intact when the user comes back.
const configsTo = computed(() => configsLink(props.clusters ?? [], props.configName));
// The sample tags only say something when the tag has a {var} to fill in.
const showSamples = computed(() => props.samples.length > 0 && /\{[^}]+\}/.test(props.tag));
</script>

<template>
  <div class="grid">
    <label
      >Tag <input v-model="tagModel" placeholder="e.g. run_{nodes}" />
      <small>Names the jobs. {var} allowed.</small>
    </label>
    <label
      >SbatchMan config
      <input
        v-model="configNameModel"
        list="sbatchman-config-names"
        autocomplete="off"
        :placeholder="CONFIG_PLACEHOLDER"
      />
      <datalist id="sbatchman-config-names">
        <option v-for="n in configNames ?? []" :key="n" :value="n" />
      </datalist>
      <small
        >{{ CONFIG_HINT }}
        <RouterLink :to="configsTo" class="configs-link">Edit configs</RouterLink></small
      >
    </label>
    <label>Nodes <input v-model="d.numnodes" placeholder="e.g. {nodes}" /> </label>
    <label>Processes per node <input v-model="d.ppn" /> </label>
  </div>

  <p v-if="showSamples" class="samples">
    Sample tags: <span v-for="(s, i) in samples" :key="i" class="chip">{{ s }}</span>
  </p>
</template>

<style scoped>
.grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.9rem;
}
.grid label {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  color: var(--text2);
  font-size: var(--t-md);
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
small {
  color: var(--text3);
  font-size: var(--t-sm);
}
.configs-link {
  color: var(--accent);
  white-space: nowrap;
}

.samples {
  color: var(--text2);
  font-size: var(--t-sm);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.4rem;
}
.chip {
  font-family: var(--mono);
  background: var(--bg2);
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 0.05rem 0.5rem;
  color: var(--text);
}
</style>
