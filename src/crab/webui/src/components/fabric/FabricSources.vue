<script setup lang="ts">
// The side panel behind the map's "Network from" chip: what the map shows and where each comes from.
import { computed } from "vue";
import type { components } from "@/api/generated";
import { fabricFacts, ORIGIN_WORDS } from "@/lib/fabricSources";

const props = defineProps<{ fabric: components["schemas"]["Fabric"] }>();
const emit = defineEmits<{ close: [] }>();

const rows = computed(() => fabricFacts(props.fabric));
const document = computed(() => props.fabric.physical?.source ?? null);
</script>

<template>
  <div class="fs" data-testid="fabric-sources">
    <header class="pf-head">
      <h2 class="pf-title">Where this comes from</h2>
      <button type="button" class="fs-close" @click="emit('close')">Close</button>
    </header>
    <div class="fs-body">
      <table>
        <tbody>
          <tr v-for="row in rows" :key="row.what">
            <th scope="row">{{ row.what }}</th>
            <td :class="{ unknown: row.from === 'unknown' }">
              {{ ORIGIN_WORDS[row.from] }}
              <small v-if="row.note">{{ row.note }}</small>
            </td>
          </tr>
        </tbody>
      </table>
      <p v-if="document !== null">Documentation: {{ document }}</p>
    </div>
  </div>
</template>

<style scoped>
.fs {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  font-size: var(--fs-small);
  color: var(--text);
}
.fs-close {
  margin-left: auto;
  height: 26px;
  padding: 0 7px;
  font-size: var(--fs-small);
  color: var(--text2);
  background: none;
  border: 1px solid var(--border);
  border-radius: 4px;
  cursor: pointer;
}
.fs-body {
  min-height: 0;
  overflow: auto;
  padding: 6px 14px;
}
table {
  width: 100%;
  border-collapse: collapse;
}
th,
td {
  padding: 6px 0;
  text-align: left;
  vertical-align: top;
  border-bottom: 1px solid var(--border);
}
th {
  font-weight: 400;
  color: var(--text2);
  padding-right: 10px;
}
td.unknown {
  color: var(--text3);
}
small {
  display: block;
  color: var(--text3);
}
p {
  color: var(--text3);
}
</style>
