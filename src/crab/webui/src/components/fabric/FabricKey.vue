<script setup lang="ts">
// The map's key: in State mode each node state with its glyph, swatch and node count, then the kinds
// of cable on screen. In Jobs mode the jobs rail carries the legend, so the key keeps only the
// cables; in Traffic mode it says what thickness and dashes mean for the source on the map. It is
// a picture of the same numbers the group list and the hover card give as text, so it is hidden
// from screen readers. Counts cover the nodes the facets let through.
import { STATE_GLYPHS } from "@/lib/fabricDraw";
import type { FabricMode } from "@/lib/fabricFacets";
import { STATE_ORDER } from "@/lib/fabricIndex";
import { stateName } from "@/lib/fabricMapCard";
import type { TrafficSource } from "@/lib/trafficMeasured";

withDefaults(
  defineProps<{
    /** Nodes per state bucket (`BUCKET_COUNT` entries); null when there is no live state. */
    counts: number[] | null;
    /** Cable kinds drawn at the current zoom, from `cableKinds`. */
    kinds: string[];
    mode?: FabricMode;
    /** Traffic mode: where the numbers on the cables come from. */
    source?: TrafficSource;
  }>(),
  { mode: "state", source: "none" },
);

const STATE_NAMES: string[] = [...STATE_ORDER, "unknown"];

const KIND_LABEL: Record<string, string> = {
  node: "node cable",
  uplink: "switch uplink",
  local: "local link",
  global: "global link",
  torus: "torus link",
};
</script>

<template>
  <div
    v-if="mode === 'traffic'"
    class="fabric-key"
    aria-hidden="true"
    data-testid="fabric-key-traffic"
  >
    <div v-if="source !== 'none'" class="fk-load">
      <span class="fk-scale">
        <i
          v-for="n in 6"
          :key="n"
          :style="{ background: `var(--fab-load-${n - 1})`, height: `${n + 1}px` }"
        ></i>
      </span>
      <span>{{ source === "measured" ? "share of link rate" : "share of the busiest cable" }}</span>
    </div>
    <div class="fk-load">
      <s class="fk-dash"></s>
      <span>{{ source === "none" ? "no data on any cable" : "no data" }}</span>
    </div>
  </div>
  <div
    v-else-if="mode === 'jobs' && !kinds.length"
    class="fabric-key fk-empty"
    aria-hidden="true"
  ></div>
  <div v-else class="fabric-key" aria-hidden="true" :data-testid="`fabric-key-${mode}`">
    <template v-if="mode === 'state'">
      <template v-if="counts">
        <div v-for="(n, b) in counts" v-show="n > 0" :key="b" class="fk-state">
          <i class="fk-sw" :style="{ background: `var(--fab-${STATE_NAMES[b]})` }">
            <b>{{ STATE_GLYPHS[b] }}</b>
          </i>
          <span>{{ stateName(b) }}</span>
          <span class="fk-n">{{ n.toLocaleString("en-US") }}</span>
        </div>
      </template>
      <div v-else class="fk-note">No live node state</div>
    </template>
    <div v-if="kinds.length" class="fk-cables" :class="{ bare: mode !== 'state' }">
      <span v-for="kind in kinds" :key="kind" class="fk-cable">
        <s :class="`k-${kind}`"></s>{{ KIND_LABEL[kind] }}
      </span>
    </div>
  </div>
</template>

<style scoped>
.fabric-key {
  position: absolute;
  left: 12px;
  bottom: 12px;
  padding: 8px 10px;
  background: var(--bg1);
  border: 1px solid var(--border);
  border-radius: 4px;
  font: var(--t-sm) var(--mono);
  color: var(--text2);
  pointer-events: none;
}
.fk-state {
  display: grid;
  grid-template-columns: 12px 78px auto;
  align-items: center;
  gap: 0 8px;
  line-height: 19px;
}
.fk-sw {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 12px;
  height: 12px;
  border-radius: 2px;
}
.fk-sw b {
  font-size: 9px;
  font-weight: 400;
  line-height: 1;
  color: var(--fab-ink);
}
.fk-n {
  text-align: right;
  color: var(--text3);
}
.fk-note {
  color: var(--text3);
}
.fk-cables {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  margin-top: 7px;
  padding-top: 7px;
  border-top: 1px solid var(--border);
  color: var(--text3);
}
.fk-cable {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.fk-cables.bare {
  margin-top: 0;
  padding-top: 0;
  border-top: 0;
}
.fk-empty {
  display: none;
}
.fk-load {
  display: flex;
  align-items: center;
  gap: 8px;
  line-height: 19px;
}
.fk-scale {
  display: inline-flex;
  align-items: flex-end;
  gap: 1px;
}
.fk-scale i {
  display: block;
  width: 13px;
}
.fk-dash {
  display: block;
  width: 31px;
  height: 0;
  border-top: 1px dashed var(--fab-cable);
}
.fk-cable s {
  display: block;
  width: 22px;
  height: 0;
  border-top: 1px solid var(--fab-cable);
}
.fk-cable s.k-uplink {
  border-top: 3px solid var(--fab-uplink);
}
.fk-cable s.k-local {
  border-top: 1px solid var(--fab-local);
}
.fk-cable s.k-global {
  border-top: 2px solid var(--fab-global);
}
.fk-cable s.k-torus {
  border-top: 1px solid var(--fab-torus);
}
@media (max-width: 36rem) {
  /* A phone's map is small: the key becomes a short strip instead of a block. */
  .fabric-key {
    right: 8px;
    bottom: 8px;
    left: 8px;
    display: flex;
    flex-wrap: wrap;
    gap: 1px 12px;
    padding: 5px 8px;
  }
  .fk-state {
    display: inline-grid;
    grid-template-columns: 12px auto auto;
    gap: 0 5px;
    line-height: 17px;
  }
  .fk-cables {
    width: 100%;
    margin-top: 3px;
    padding-top: 3px;
  }
}
</style>
