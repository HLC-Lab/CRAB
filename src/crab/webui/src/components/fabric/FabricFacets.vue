<script setup lang="ts">
// The facet row: partition, GPU type and feature chips and an "Idle now" switch. They dim the
// nodes that do not match and recount the key; they never add map levels. A chip is a toggle: the
// values chosen inside one facet add up (any of them), the facets together narrow (all of them).
// A facet with a single value on this cluster would filter nothing, so it is left out. On a phone
// (36rem or less) the whole row folds into one "Filters" disclosure, closed until it is opened.
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import {
  NO_FACETS,
  NO_GPU,
  facetsActive,
  type FacetKey,
  type FacetOption,
  type Facets,
} from "@/lib/fabricFacets";

const props = defineProps<{
  facets: Facets;
  options: Record<FacetKey, FacetOption[]>;
  /** Whether the node states are live: "Idle now" needs them. */
  hasStates: boolean;
  /** Nodes that pass the facets, and all nodes. */
  matching: number;
  total: number;
}>();
const emit = defineEmits<{
  "update:facets": [facets: Facets];
  "select-matching": [];
}>();

const NARROW = "(max-width: 36rem)";
const narrow = ref(false);
let media: MediaQueryList | null = null;
function onMedia(event: MediaQueryListEvent) {
  narrow.value = event.matches;
}
onMounted(() => {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
  media = window.matchMedia(NARROW);
  narrow.value = media.matches;
  media.addEventListener("change", onMedia);
});
onBeforeUnmount(() => media?.removeEventListener("change", onMedia));

const GROUPS: { key: FacetKey; label: string }[] = [
  { key: "partitions", label: "Partition" },
  { key: "gpuTypes", label: "GPU type" },
  { key: "features", label: "Feature" },
];

const groups = computed(() =>
  GROUPS.map((g) => ({ ...g, options: props.options[g.key] })).filter(
    (g) => g.options.length > 1 || props.facets[g.key].length > 0,
  ),
);
const visible = computed(() => groups.value.length > 0 || props.hasStates);
const active = computed(() => facetsActive(props.facets));

function label(key: FacetKey, value: string): string {
  return key === "gpuTypes" && value === NO_GPU ? "no GPU" : value;
}

function toggle(key: FacetKey, value: string) {
  const current = props.facets[key];
  const next = current.includes(value) ? current.filter((v) => v !== value) : [...current, value];
  emit("update:facets", { ...props.facets, [key]: next });
}

function toggleIdle() {
  emit("update:facets", { ...props.facets, idleNow: !props.facets.idleNow });
}
</script>

<template>
  <div v-if="visible" class="fv-facets" role="group" aria-label="Filter the map">
    <component :is="narrow ? 'details' : 'div'" class="fx-fold">
      <summary v-if="narrow" class="fx-sum">
        Filters<span v-if="active" class="fx-n">
          · {{ matching.toLocaleString("en-US") }} of
          {{ total.toLocaleString("en-US") }} match</span
        >
      </summary>
      <div class="fx-body">
        <div v-for="g in groups" :key="g.key" class="fx-group" role="group" :aria-label="g.label">
          <span class="fx-label">{{ g.label }}</span>
          <button
            v-for="o in g.options"
            :key="o.value"
            type="button"
            class="fx-chip"
            :class="{ empty: o.count === 0 }"
            :aria-pressed="facets[g.key].includes(o.value)"
            @click="toggle(g.key, o.value)"
          >
            {{ label(g.key, o.value) }}
            <span class="fx-n">{{ o.count.toLocaleString("en-US") }}</span>
          </button>
        </div>
        <button
          v-if="hasStates"
          type="button"
          class="fx-chip fx-idle"
          :aria-pressed="facets.idleNow"
          title="Only nodes that are idle right now"
          @click="toggleIdle"
        >
          Idle now
        </button>
      </div>
      <div class="fx-status" :class="{ reserved: !narrow }">
        <template v-if="active">
          <span v-if="!narrow" class="fx-count" role="status">
            {{ matching.toLocaleString("en-US") }} of {{ total.toLocaleString("en-US") }} nodes
            match
          </span>
          <button type="button" class="fx-link" @click="emit('select-matching')">
            Select matching
          </button>
          <button type="button" class="fx-link" @click="emit('update:facets', NO_FACETS())">
            Clear filters
          </button>
        </template>
      </div>
    </component>
  </div>
</template>

<style scoped>
.fv-facets {
  min-width: 0;
}
.fx-fold {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  min-width: 0;
}
/* The count and the two links sit on a line of their own, which a wide window keeps free: turning
   a filter on fills it and the map does not move down. */
.fx-status {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 14px;
}
.fx-status.reserved {
  min-height: 20px;
}
.fx-body {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 14px;
  min-width: 0;
}
.fx-sum {
  font: var(--t-sm) var(--mono);
  color: var(--text2);
  cursor: pointer;
}
.fx-fold[open] > .fx-sum {
  margin-bottom: 6px;
}
details.fx-fold > .fx-body {
  margin-top: 0;
}
.fx-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}
.fx-label {
  margin-right: 2px;
  font: var(--t-xs) var(--mono);
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text3);
}
.fx-chip {
  height: 24px;
  padding: 0 9px;
  font: var(--t-sm) var(--mono);
  color: var(--text2);
  background: var(--bg1);
  border: 1px solid var(--border);
  border-radius: 12px;
  cursor: pointer;
}
.fx-chip:hover {
  color: var(--text);
  border-color: var(--border2);
}
.fx-chip[aria-pressed="true"] {
  color: var(--text);
  background: var(--bg3);
  border-color: var(--accent);
}
.fx-chip.empty:not([aria-pressed="true"]) {
  opacity: 0.55;
}
.fx-n {
  margin-left: 4px;
  color: var(--text3);
}
.fx-count {
  font: var(--t-sm) var(--mono);
  color: var(--text2);
}
.fx-link {
  padding: 0;
  font: var(--t-sm) var(--mono);
  color: var(--text2);
  text-decoration: underline;
  background: none;
  border: 0;
  cursor: pointer;
}
.fx-link:hover {
  color: var(--text);
}
</style>
