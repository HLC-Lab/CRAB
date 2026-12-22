<script setup lang="ts">
// The facet row: partition, GPU type and feature chips and an "Idle now" switch. They dim the
// nodes that do not match and recount the key; they never add map levels. A chip is a toggle: the
// values chosen inside one facet add up (any of them), the facets together narrow (all of them).
// A facet with a single value on this cluster would filter nothing, so it is left out. The count of
// matching nodes and "Select matching" are in the result bar over the map, so turning a facet on
// adds one link ("Clear filters") to this row and the map does not move. Where the chips do not fit
// one line (75rem or less) they fold into one "Filters" disclosure that opens over the map.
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
}>();

const NARROW = "(max-width: 75rem)";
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
      <summary v-if="narrow" class="fx-sum" :class="{ on: active }">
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
        <button
          v-if="active"
          type="button"
          class="fx-link"
          @click="emit('update:facets', NO_FACETS())"
        >
          Clear filters
        </button>
      </div>
    </component>
  </div>
</template>

<style scoped>
.fv-facets {
  min-width: 0;
}
.fx-fold {
  position: relative;
  min-width: 0;
}
.fx-body {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 16px;
  min-width: 0;
}
.fx-sum {
  height: 28px;
  padding: 0 10px;
  font-size: var(--fs-body);
  line-height: 26px;
  color: var(--text2);
  border: 1px solid var(--border);
  border-radius: 4px;
  cursor: pointer;
}
.fx-sum.on {
  color: var(--text);
  background: var(--sel-bg);
  border-color: var(--accent);
}
/* The folded chips open over the map, which keeps its place and size. */
details.fx-fold > .fx-body {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  z-index: 20;
  flex-direction: column;
  align-items: flex-start;
  width: max-content;
  max-width: calc(100vw - 24px);
  padding: 10px 12px;
  background: var(--bg1);
  border: 1px solid var(--border2);
  border-radius: 6px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.3);
}
details.fx-fold:not([open]) > .fx-body {
  display: none;
}
.fx-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}
.fx-label {
  margin-right: 2px;
  font-size: var(--fs-small);
  color: var(--text3);
}
.fx-chip {
  height: 26px;
  padding: 0 9px;
  font: var(--fs-small) var(--mono);
  font-variant-numeric: tabular-nums;
  color: var(--text2);
  background: none;
  border: 1px solid var(--border);
  border-radius: 4px;
  cursor: pointer;
}
.fx-chip:hover {
  color: var(--text);
  border-color: var(--border2);
}
.fx-chip[aria-pressed="true"] {
  color: var(--text);
  background: var(--sel-bg);
  border-color: var(--accent);
  box-shadow: inset 0 0 0 1px var(--accent);
}
.fx-chip.empty:not([aria-pressed="true"]) {
  opacity: 0.55;
}
.fx-idle {
  font-family: var(--sans);
}
.fx-n {
  margin-left: 4px;
  color: var(--text3);
}
.fx-link {
  padding: 0;
  font-size: var(--fs-small);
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
