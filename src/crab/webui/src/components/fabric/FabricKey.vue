<script setup lang="ts">
// The map's key: one thin strip under the canvas, never over it. In State mode each node state
// with its glyph, swatch and node count, then the kinds of cable on screen. In Jobs mode the jobs
// rail carries the legend, so the key keeps only the cables; in Traffic mode it says what
// thickness and dashes mean for the source on the map. It says nothing about a missing node
// state: the page's notice does. It is a picture of the same numbers the group list and the hover
// card give as text, so it is hidden from screen readers. Counts cover the nodes the facets let
// through.
import { computed } from "vue";
import { STATE_GLYPHS } from "@/lib/fabricDrawColors";
import type { FabricMode } from "@/lib/fabricFacets";
import { STATE_ORDER } from "@/lib/fabricIndex";
import { stateName } from "@/lib/fabricMapCard";
import type { TrafficSource } from "@/lib/trafficMeasured";

const props = withDefaults(
  defineProps<{
    /** Nodes per state bucket (`BUCKET_COUNT` entries); null when there is no live state. */
    counts: number[] | null;
    /** Cable kinds drawn at the current zoom, from `cableKinds`. */
    kinds: string[];
    mode?: FabricMode;
    /** Traffic mode: where the numbers on the cables come from. */
    source?: TrafficSource;
    /** The preset documents the real network: a node has one line per documented link. */
    physical?: boolean;
  }>(),
  { mode: "state", source: "none", physical: false },
);

const STATE_NAMES: string[] = [...STATE_ORDER, "unknown"];

const KIND_LABEL: Record<string, string> = {
  node: "node cable",
  uplink: "uplink",
  core: "core link",
  mesh: "direct links",
  joint: "joint, not a switch",
  lit: "selected path",
  bundle: "uplink bundle",
  spine: "spine",
  local: "local link",
  global: "global link",
  torus: "links of the node pointed at",
};

/** Whether the strip has anything to say; an empty one is not drawn at all. */
const shown = computed(() => {
  if (props.mode === "traffic") return true;
  if (props.kinds.length > 0) return true;
  return props.mode === "state" && props.counts !== null;
});
</script>

<template>
  <div v-if="shown" class="fabric-key" aria-hidden="true" :data-testid="`fabric-key-${mode}`">
    <template v-if="mode === 'traffic'">
      <span v-if="source !== 'none'" class="fk-load">
        <span class="fk-scale">
          <i
            v-for="n in 6"
            :key="n"
            :style="{ background: `var(--fab-load-${n - 1})`, height: `${n + 1}px` }"
          ></i>
        </span>
        <span>{{
          source === "measured" ? "share of link rate" : "share of the busiest cable"
        }}</span>
      </span>
      <span class="fk-load">
        <s class="fk-dash"></s>
        <span>{{
          source === "none"
            ? "no data on any cable"
            : source === "estimated"
              ? "share not known"
              : "no data"
        }}</span>
      </span>
    </template>
    <template v-else>
      <template v-if="mode === 'state' && counts">
        <span v-for="(n, b) in counts" v-show="n > 0" :key="b" class="fk-state">
          <i class="fk-sw" :style="{ background: `var(--fab-${STATE_NAMES[b]})` }">
            <b>{{ STATE_GLYPHS[b] }}</b>
          </i>
          <span>{{ stateName(b) }}</span>
          <span class="fk-n">{{ n.toLocaleString("en-US") }}</span>
        </span>
      </template>
      <span v-if="kinds.length" class="fk-cables">
        <span v-for="kind in kinds" :key="kind" class="fk-cable">
          <s :class="`k-${kind}`"></s
          >{{ kind === "node" && physical ? "node links" : KIND_LABEL[kind] }}
        </span>
      </span>
    </template>
  </div>
</template>

<style scoped>
.fabric-key {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 3px 16px;
  min-height: 28px;
  padding: 4px 12px;
  background: var(--bg1);
  border-top: 1px solid var(--border);
  font: var(--t-sm) var(--mono);
  color: var(--text2);
  pointer-events: none;
}
.fk-state {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  line-height: 18px;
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
  color: var(--text3);
}
.fk-cables {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 3px 14px;
  margin-left: auto;
  color: var(--text3);
}
.fk-cable {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.fk-load {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  line-height: 18px;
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
.fk-cable s.k-core {
  border-top: 1px solid var(--fab-uplink);
  opacity: 0.55;
}
.fk-cable s.k-lit {
  border-top: 2px solid var(--fab-select);
}
.fk-cable s.k-mesh {
  border-top: 3px double var(--fab-frame-hot);
}
.fk-cable s.k-joint {
  border-top: 1px solid var(--fab-bar-leaf);
}
.fk-cable s.k-spine {
  width: 14px;
  height: 6px;
  background: var(--fab-bar-cell);
  border: 0;
  border-radius: 2px;
}
.fk-cable s.k-bundle {
  height: 6px;
  border-top: 0;
  background: linear-gradient(
      to top right,
      transparent 46%,
      var(--fab-uplink) 46% 58%,
      transparent 58%
    )
    0 0 / 7px 6px repeat-x;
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
  /* A phone's strip is tighter and the cables follow the states on the same line. */
  .fabric-key {
    gap: 1px 12px;
    padding: 3px 8px;
  }
  .fk-cables {
    margin-left: 0;
  }
}
</style>
