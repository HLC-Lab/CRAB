<script setup lang="ts">
// The fabric page's top bar: where you are (remote and the fabric's size), how fresh the data is,
// the State | Jobs | Traffic switch and the button that shows or hides the side panel (the group
// list, the jobs rail or the traffic panel, by mode). The button says what it does, not the mode
// name the switch already says. It holds no state: the page owns the mode and the panel, and says
// which modes and whether the panel apply to this fabric.
import { RouterLink } from "vue-router";
import { FABRIC_MODES, type FabricMode } from "@/lib/fabricFacets";
import type { ZoomCrumb } from "@/lib/fabricZoomPath";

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
    /** The groups the map is zoomed into, outermost first; empty in the fit view. */
    path?: ZoomCrumb[];
    /** The whole machine's pulse: "2,852 running · 4,819 waiting · cycle 25 s"; empty shows nothing. */
    pulse?: string;
    /** The pulse's tooltip: each partition's totals. */
    pulseTitle?: string;
  }>(),
  {
    modes: () => [...FABRIC_MODES],
    panelAvailable: true,
    path: () => [],
    pulse: "",
    pulseTitle: "",
  },
);
const emit = defineEmits<{
  /** Zoom the map back out to a group of the path; null is the whole map. */
  "zoom-to": [group: number | null];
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
    <h1 class="fv-title" :class="{ zoomed: path.length > 0 }">
      <span class="fv-fabric">Fabric</span>
      <span class="fv-sep" aria-hidden="true">/</span>
      <!-- Zoomed into a group the remote and the groups above it are buttons that zoom back out. -->
      <button
        v-if="path.length > 0"
        type="button"
        class="fv-crumb fv-far"
        title="Zoom out to the whole map"
        @click="emit('zoom-to', null)"
      >
        {{ remote }}
      </button>
      <span v-else class="fv-remote">{{ remote }}</span>
      <template v-for="(crumb, i) in path" :key="crumb.group">
        <span class="fv-sep" aria-hidden="true">/</span>
        <span v-if="i === path.length - 1" class="fv-here" aria-current="location">
          {{ crumb.label }}
        </span>
        <button
          v-else
          type="button"
          class="fv-crumb fv-far"
          :title="`Zoom out to ${crumb.label}`"
          @click="emit('zoom-to', crumb.group)"
        >
          {{ crumb.label }}
        </button>
      </template>
      <!-- On a phone only the last crumb is shown, with a way back out one level. -->
      <button
        v-if="path.length > 0"
        type="button"
        class="fv-up"
        aria-label="Zoom out one level"
        @click="emit('zoom-to', path.length > 1 ? path[path.length - 2].group : null)"
      >
        &larr;
      </button>
    </h1>
    <p v-if="summary" class="fv-summary" data-testid="fabric-summary">{{ summary }}</p>
    <!-- The whole machine in one line (running, waiting, the scheduler's cycle); each partition's totals on hover. -->
    <p v-if="pulse" class="fv-pulse" :title="pulseTitle || undefined" data-testid="fabric-pulse">
      {{ pulse }}
    </p>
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
.fv-crumb {
  padding: 0;
  font: var(--t-md) var(--mono);
  color: var(--text2);
  background: none;
  border: 0;
  cursor: pointer;
}
.fv-crumb:hover {
  color: var(--text);
  text-decoration: underline;
}
.fv-here {
  font: var(--t-md) var(--mono);
  color: var(--text);
}
.fv-up {
  display: none;
  padding: 0;
  font: var(--t-md) var(--mono);
  color: var(--text2);
  background: none;
  border: 0;
  cursor: pointer;
}
.fv-summary,
.fv-pulse,
.fv-time {
  margin: 0;
  font: var(--t-sm) var(--mono);
  color: var(--text2);
}
.fv-pulse {
  color: var(--text2);
  cursor: help;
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
  /* Zoomed in, the title is the last crumb and a way back out; the rest of the path would wrap. */
  .fv-title.zoomed .fv-far,
  .fv-title.zoomed .fv-fabric {
    display: none;
  }
  .fv-title.zoomed .fv-up {
    display: inline;
    order: -1;
  }
  .fv-title.zoomed .fv-sep {
    display: none;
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
