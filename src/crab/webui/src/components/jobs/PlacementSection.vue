<script setup lang="ts">
// Where a run's nodes landed: per layout group the request next to the hosts it got and their
// switches, under one summary line. Presentational: `lib/placement.ts` does the wording. Shown
// only when the job recorded a layout (`placement` is null otherwise).
import { computed } from "vue";
import type { FabricLevel, JobPlacement } from "@/api/types";
import { describePlacement, levelNamesOf } from "@/lib/placement";

const props = defineProps<{
  placement: JobPlacement | null;
  /** The cached fabric's levels, leaf first; without them the columns read "Leaf" and "Level 1". */
  levels?: readonly FabricLevel[] | null;
}>();

const view = computed(() =>
  props.placement ? describePlacement(props.placement, levelNamesOf(props.levels)) : null,
);

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
</script>

<template>
  <section v-if="view" class="placement" aria-labelledby="placement-title">
    <h2 id="placement-title">Placement</h2>
    <p class="summary" :class="view.met ? 'met' : 'unmet'">{{ view.summary }}</p>
    <ul v-if="!view.met && view.reasons.length" class="reasons">
      <li v-for="reason in view.reasons" :key="reason">{{ reason }}</li>
    </ul>
    <p v-if="view.seed !== null" class="seed">Random order, seed {{ view.seed }}.</p>
    <div class="scroll">
      <table>
        <caption class="sr-only">
          Layout groups: what was requested and the hosts each group got
        </caption>
        <thead>
          <tr>
            <th scope="col">Group</th>
            <th scope="col">Requested</th>
            <th scope="col">Hosts</th>
            <th scope="col">{{ capital(view.names.leaf) }}</th>
            <th scope="col">{{ capital(view.names.above) }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in view.rows" :key="row.name">
            <th scope="row" class="name">{{ row.name }}</th>
            <td>{{ row.requested }}</td>
            <td class="mono hosts">
              {{ row.hosts || "none"
              }}<span v-if="row.hosts" class="count"> ({{ row.count }})</span>
            </td>
            <td class="mono">{{ row.leaves }}</td>
            <td class="mono">{{ row.above }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.placement {
  margin: 0 0 1.25rem;
  font-family: var(--sans);
}
h2 {
  font-family: var(--sans);
  font-size: 1rem;
  margin: 0 0 0.4rem;
}
.summary {
  margin: 0 0 0.5rem;
  font-size: var(--t-md);
  color: var(--text);
}
.summary.unmet {
  border-left: 3px solid var(--warn);
  padding-left: 0.6rem;
}
.reasons {
  margin: 0 0 0.5rem;
  padding-left: 1.1rem;
  color: var(--text2);
  font-size: var(--t-sm);
}
.reasons li::marker {
  color: var(--warn);
}
.seed {
  margin: 0 0 0.5rem;
  color: var(--text3);
  font-size: var(--t-sm);
}
.scroll {
  overflow-x: auto;
  background: var(--bg1);
  border: 1px solid var(--border);
  border-radius: var(--r2);
}
table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--t-sm);
}
th,
td {
  text-align: left;
  vertical-align: top;
  padding: 0.45rem 0.75rem;
  border-bottom: 1px solid var(--border);
}
tbody tr:last-child th,
tbody tr:last-child td {
  border-bottom: 0;
}
thead th {
  color: var(--text3);
  font-weight: 500;
}
.name {
  font-family: var(--mono);
  font-weight: 500;
  color: var(--text);
}
.mono {
  font-family: var(--mono);
  white-space: nowrap;
}
.hosts {
  white-space: normal;
  min-width: 11rem;
  max-width: 30rem;
  overflow-wrap: anywhere;
}
.count {
  color: var(--text3);
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
</style>
