<script setup lang="ts">
// The fabric page's top bar: where you are (remote and the fabric's size), how fresh the data is,
// the State | Jobs | Traffic switch and the button that shows or hides the side panel (the group
// list, the jobs rail or the traffic panel, by mode). The button says what it does, not the mode
// name the switch already says. It holds no state: the page owns the mode and the panel, and says
// which modes and whether the panel apply to this fabric.
import { RouterLink } from "vue-router";
import { FABRIC_MODES, type FabricMode } from "@/lib/fabricFacets";

withDefaults(
  defineProps<{
    remote: string;
    /** "4,248 nodes · 23 cells · 396 leaves"; empty while there is no fabric. */
    summary: string;
    /** When the node states were taken, as text ("14:32"), or empty. */
    stateTime: string;
    /** Set when the fabric is a saved copy: when it was saved. */
    savedAt: string;
    mode: FabricMode;
    panelOpen: boolean;
    loading: boolean;
    hasFabric: boolean;
    /** The modes this fabric has: a local preset has no queue and no traffic to show. */
    modes?: FabricMode[];
    /** Whether the side panel has anything to show in this mode (a flat fabric has no groups). */
    panelAvailable?: boolean;
  }>(),
  { modes: () => [...FABRIC_MODES], panelAvailable: true },
);
const emit = defineEmits<{
  "update:mode": [mode: FabricMode];
  "toggle-panel": [];
  refresh: [];
}>();

const LABELS: Record<FabricMode, string> = { state: "State", jobs: "Jobs", traffic: "Traffic" };
/** What the panel button opens, by mode: its tooltip (the button itself says show or hide). */
const PANEL_TITLES: Record<FabricMode, string> = {
  state: "the group list",
  jobs: "the jobs rail",
  traffic: "the traffic panel",
};
</script>

<template>
  <header class="fv-top">
    <RouterLink to="/remotes" class="fv-back" title="Back to the remotes">Remotes</RouterLink>
    <h1 class="fv-title">
      <span class="fv-fabric">Fabric</span>
      <span class="fv-sep" aria-hidden="true">/</span>
      <span class="fv-remote">{{ remote }}</span>
    </h1>
    <p v-if="summary" class="fv-summary" data-testid="fabric-summary">{{ summary }}</p>
    <!-- A saved switch tree is the normal case (it rarely changes): the live state's time is what
         matters, and the tree's date stays in the tooltip, not in a warning colour. -->
    <p
      v-if="stateTime"
      class="fv-time"
      :title="savedAt ? `Switch tree saved ${savedAt}; Refresh reads it again` : undefined"
    >
      State from {{ stateTime }}
    </p>
    <p v-else-if="savedAt" class="fv-time" title="Refresh reads it again">
      Switch tree saved {{ savedAt }}
    </p>

    <div class="fv-right">
      <div v-if="hasFabric && modes.length > 1" class="fv-modes" role="group" aria-label="Map mode">
        <button
          v-for="m in modes"
          :key="m"
          type="button"
          :aria-pressed="mode === m"
          @click="emit('update:mode', m)"
        >
          {{ LABELS[m] }}
        </button>
      </div>
      <button
        type="button"
        class="fv-btn"
        :disabled="loading"
        title="Read the fabric from the cluster again"
        @click="emit('refresh')"
      >
        {{ loading ? "Reading…" : "↻ Refresh" }}
      </button>
      <button
        v-if="hasFabric && panelAvailable"
        type="button"
        class="fv-btn"
        :aria-expanded="panelOpen"
        :title="`${panelOpen ? 'Hide' : 'Show'} ${PANEL_TITLES[mode]}`"
        aria-controls="fabric-panel"
        @click="emit('toggle-panel')"
      >
        {{ panelOpen ? "Hide panel" : "Show panel" }}
      </button>
    </div>
  </header>
</template>

<style scoped>
.fv-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 16px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--border);
  background: var(--bg);
}
.fv-back {
  font: var(--t-sm) var(--mono);
  color: var(--text3);
}
.fv-title {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin: 0;
  font-family: var(--sans);
  font-size: var(--t-lg);
  font-weight: 700;
  color: var(--text);
}
.fv-sep {
  color: var(--text3);
  font-weight: 400;
}
.fv-remote {
  font: var(--t-md) var(--mono);
  color: var(--text2);
}
.fv-summary,
.fv-time {
  margin: 0;
  font: var(--t-sm) var(--mono);
  color: var(--text2);
}
.fv-time {
  color: var(--text3);
}
.fv-right {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}
.fv-modes {
  display: flex;
  border: 1px solid var(--border);
  border-radius: 4px;
  overflow: hidden;
}
.fv-modes button {
  height: 28px;
  padding: 0 14px;
  font: var(--t-sm) var(--mono);
  color: var(--text2);
  background: var(--bg1);
  border: 0;
  border-right: 1px solid var(--border);
  cursor: pointer;
}
.fv-modes button:last-child {
  border-right: 0;
}
.fv-modes button:hover {
  color: var(--text);
}
.fv-modes button[aria-pressed="true"] {
  color: var(--text);
  background: var(--bg3);
  box-shadow: inset 0 -2px 0 var(--accent);
}
.fv-btn {
  height: 28px;
  padding: 0 12px;
  font: var(--t-sm) var(--mono);
  color: var(--text2);
  background: var(--bg1);
  border: 1px solid var(--border);
  border-radius: 4px;
  cursor: pointer;
}
.fv-btn:hover:not(:disabled),
.fv-btn[aria-expanded="true"] {
  color: var(--text);
  background: var(--bg2);
}
.fv-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
@media (max-width: 36rem) {
  .fv-top {
    padding: 8px 10px;
  }
  .fv-right {
    flex-wrap: wrap;
    width: 100%;
    margin-left: 0;
  }
  .fv-modes {
    flex: 1 0 100%;
  }
  .fv-modes button {
    flex: 1;
  }
}
</style>
