<script setup lang="ts">
// The fabric page's one header row: the path down to what you look at, the fabric's size and the
// machine's pulse (muted, cut off before the row wraps), the note about missing facts as an info
// mark, the State | Jobs | Traffic switch, refresh with the time of the data, and the button that
// shows or hides the side panel (the group list, the jobs rail or the traffic panel, by mode). It holds no state: the page owns the mode and the panel, and says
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
    /** The name under the pointer on the map. */
    readout?: string;
    /** The whole machine's pulse: "2,852 running · 4,819 waiting · cycle 25 s"; empty shows nothing. */
    pulse?: string;
    /** The pulse's tooltip: each partition's totals. */
    pulseTitle?: string;
    /** Why the map shows less than usual; empty draws no info mark. */
    notice?: string;
    /** Why the machine counters are missing, under the notice. */
    noticeTitle?: string;
    /** The notice reports a failure, not a property of the site. */
    noticeWarn?: boolean;
  }>(),
  {
    modes: () => [...FABRIC_MODES],
    panelAvailable: true,
    path: () => [],
    readout: "",
    pulse: "",
    pulseTitle: "",
    notice: "",
    noticeTitle: "",
    noticeWarn: false,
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
      <span v-if="readout" class="fv-readout" data-testid="map-readout" aria-hidden="true">
        {{ readout }}
      </span>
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
    <div class="fv-facts">
      <p v-if="summary" class="fv-summary" data-testid="fabric-summary">{{ summary }}</p>
      <!-- The whole machine in one line (running, waiting, the scheduler's cycle); each partition's totals on hover. -->
      <p v-if="pulse" class="fv-pulse" :title="pulseTitle || undefined" data-testid="fabric-pulse">
        {{ pulse }}
      </p>
    </div>
    <span v-if="notice" class="fv-info" :class="{ warn: noticeWarn }">
      <button type="button" class="fv-mark" aria-label="About this map" aria-describedby="fv-note">
        i
      </button>
      <span id="fv-note" class="fv-tip" role="note">
        <span class="fv-notice">{{ notice }}</span>
        <span v-if="noticeTitle" class="fv-why">{{ noticeTitle }}</span>
      </span>
    </span>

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
      <!-- A saved switch tree is the normal case (it rarely changes): the live state's time is what
           matters, and the tree's date stays in the tooltip, not in a warning colour. -->
      <p
        v-if="stateTime"
        class="fv-time"
        :title="savedAt ? `Switch tree saved ${savedAt}; Refresh reads it again` : undefined"
      >
        <span class="fv-sr">State from </span>{{ stateTime }}
      </p>
      <p v-else-if="savedAt" class="fv-time" title="Refresh reads it again">
        <span class="fv-sr">Switch tree saved </span>{{ savedAt }}
      </p>
      <button
        type="button"
        class="fv-btn"
        :disabled="loading"
        title="Read the fabric from the cluster again"
        @click="emit('refresh')"
      >
        <svg class="fv-spin" :class="{ on: loading }" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M13 8a5 5 0 1 1-1.5-3.6M13 2.5v2.7h-2.7" />
        </svg>
        <span class="fv-sr">{{ loading ? "Reading…" : "Refresh" }}</span>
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
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
          <path d="M10 2.5v11" />
        </svg>
        <span class="fv-sr">{{ panelOpen ? "Hide panel" : "Show panel" }}</span>
      </button>
    </div>
  </header>
</template>

<style scoped>
.fv-readout {
  min-width: 0;
  margin-left: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font: var(--t-sm) var(--mono);
  color: var(--text2);
}
.fv-top {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 44px;
  padding: 6px 14px;
  border-bottom: 1px solid var(--border);
  background: var(--bg);
}
.fv-back {
  font-size: var(--fs-small);
  color: var(--text3);
  white-space: nowrap;
}
.fv-back::after {
  content: "›";
  margin-left: 12px;
}
.fv-title {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  margin: 0;
  font-size: var(--fs-title);
  font-weight: 600;
  white-space: nowrap;
  color: var(--text);
}
.fv-sep {
  color: var(--text3);
  font-weight: 400;
}
.fv-remote,
.fv-crumb,
.fv-here,
.fv-up {
  font: var(--fs-body) var(--mono);
  color: var(--text2);
}
.fv-here {
  color: var(--text);
}
.fv-crumb,
.fv-up {
  padding: 0;
  background: none;
  border: 0;
  cursor: pointer;
}
.fv-crumb:hover {
  color: var(--text);
  text-decoration: underline;
}
.fv-up {
  display: none;
}
/* Muted facts take what is left and are cut off, so the row never wraps because of them. */
.fv-facts {
  display: flex;
  flex: 1 1 0;
  gap: 16px;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  font-size: var(--fs-small);
  font-variant-numeric: tabular-nums;
  color: var(--text3);
}
.fv-summary,
.fv-pulse {
  flex: none;
  margin: 0;
}
.fv-pulse {
  cursor: help;
}
.fv-info {
  position: relative;
  flex: none;
}
.fv-mark {
  width: 20px;
  height: 20px;
  font: italic 600 var(--fs-small) / 1 var(--sans);
  color: var(--text2);
  background: none;
  border: 1px solid var(--border2);
  border-radius: 50%;
  cursor: help;
}
.fv-info.warn .fv-mark {
  color: var(--warn);
  border-color: var(--warn);
}
.fv-tip {
  position: absolute;
  top: calc(100% + 8px);
  right: -8px;
  z-index: 20;
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: max-content;
  max-width: min(22rem, 80vw);
  padding: 8px 10px;
  font-size: var(--fs-small);
  color: var(--text);
  background: var(--bg1);
  border: 1px solid var(--border2);
  border-radius: 4px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.25);
}
.fv-why {
  color: var(--text3);
}
/* Read by a screen reader, shown on hover or focus of the mark. */
.fv-info:not(:hover):not(:focus-within) .fv-tip {
  width: 1px;
  height: 1px;
  overflow: hidden;
  padding: 0;
  border: 0;
  clip: rect(0 0 0 0);
}
.fv-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
.fv-right {
  display: flex;
  flex: none;
  align-items: center;
  gap: 6px;
  margin-left: auto;
}
.fv-time {
  margin: 0 -2px 0 10px;
  font: var(--fs-small) var(--mono);
  color: var(--text3);
  white-space: nowrap;
}
.fv-modes {
  display: flex;
  gap: 2px;
  padding: 2px;
  background: var(--bg1);
  border-radius: 6px;
}
.fv-modes button {
  height: 26px;
  padding: 0 12px;
  font: var(--fs-body) var(--sans);
  color: var(--text2);
  background: none;
  border: 0;
  border-radius: 4px;
  cursor: pointer;
}
.fv-modes button:hover {
  color: var(--text);
}
.fv-modes button[aria-pressed="true"] {
  color: var(--text);
  background: var(--bg3);
}
.fv-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  color: var(--text2);
  background: none;
  border: 0;
  border-radius: 4px;
  cursor: pointer;
}
.fv-btn svg {
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.4;
}
.fv-btn:hover:not(:disabled),
.fv-btn[aria-expanded="true"] {
  color: var(--text);
  background: var(--bg2);
}
.fv-btn:disabled {
  cursor: progress;
}
.fv-spin.on {
  animation: fv-spin 1s linear infinite;
}
@keyframes fv-spin {
  to {
    transform: rotate(1turn);
  }
}
@media (prefers-reduced-motion: reduce) {
  .fv-spin.on {
    animation: none;
  }
}
/* The facts give way first: the pulse, then the size of the fabric. */
@media (max-width: 75rem) {
  .fv-pulse {
    display: none;
  }
}
/* No room for them beside the controls: a screen reader still gets the facts. */
@media (max-width: 56rem) {
  .fv-facts {
    position: absolute;
    width: 1px;
    height: 1px;
    clip: rect(0 0 0 0);
  }
}
@media (max-width: 36rem) {
  .fv-back::after {
    content: none;
  }
  .fv-top {
    flex-wrap: wrap;
    gap: 6px 10px;
    padding: 8px 10px;
  }
  .fv-info {
    margin-left: auto;
  }
  /* Zoomed in, the title is the last crumb and a way back out; the rest of the path would wrap. */
  .fv-title.zoomed .fv-far,
  .fv-title.zoomed .fv-fabric,
  .fv-title.zoomed .fv-sep {
    display: none;
  }
  .fv-title.zoomed .fv-up {
    display: inline;
    order: -1;
  }
  .fv-right {
    width: 100%;
    margin-left: 0;
  }
  .fv-time {
    margin-left: 0;
  }
  .fv-modes {
    flex: 1;
  }
  .fv-modes button {
    flex: 1;
  }
}
</style>
