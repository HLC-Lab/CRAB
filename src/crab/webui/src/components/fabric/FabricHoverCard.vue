<script setup lang="ts">
// What is under the pointer on the fabric map: a node, a leaf switch, a group or a cable. The
// text comes from `describeTarget`; this only lays it out. Colour and glyph both mark a state.
import { STATE_GLYPHS } from "@/lib/fabricDraw";
import { STATE_ORDER } from "@/lib/fabricIndex";
import type { HoverCard } from "@/lib/fabricMapCard";

defineProps<{ card: HoverCard; left: number; top: number }>();

const NAMES: string[] = [...STATE_ORDER, "unknown"];

function swatchStyle(code: number): Record<string, string> {
  return { background: `var(--fab-${NAMES[code]})` };
}
</script>

<template>
  <div class="fab-card" :style="{ left: `${left}px`, top: `${top}px` }" data-testid="fabric-card">
    <div class="fc-head">
      <span class="fc-title">{{ card.title }}</span>
      <span v-if="card.titleId" class="fc-id">{{ card.titleId }}</span>
      <span v-if="card.subtitle" class="fc-sub">{{ card.subtitle }}</span>
    </div>
    <div v-for="row in card.rows" :key="`${row.label}|${row.value}`" class="fc-row">
      <i v-if="row.swatch !== undefined" class="fc-sw" :style="swatchStyle(row.swatch)">
        <b aria-hidden="true">{{ STATE_GLYPHS[row.swatch] }}</b>
      </i>
      <span v-if="row.label" class="fc-label">{{ row.label }}</span>
      <span class="fc-value" :class="{ lone: !row.label }"
        >{{ row.value }}<span v-if="row.muted" class="fc-id">{{ ` ${row.muted}` }}</span></span
      >
    </div>
    <div v-if="card.hosts" class="fc-hosts">{{ card.hosts }}</div>
  </div>
</template>

<style scoped>
.fab-card {
  position: absolute;
  z-index: 8;
  max-width: 300px;
  padding: 9px 11px;
  background: var(--bg1);
  border: 1px solid var(--border2);
  border-radius: 4px;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35);
  pointer-events: none;
  font-family: var(--mono);
  font-size: var(--t-sm);
  line-height: 1.5;
}
.fc-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  color: var(--text);
  font-weight: 600;
}
.fc-id {
  color: var(--text3);
  font-weight: 400;
}
.fc-sub {
  color: var(--text3);
  font-weight: 400;
}
.fc-row {
  display: flex;
  align-items: center;
  gap: 7px;
  color: var(--text2);
}
.fc-sw {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 12px;
  height: 12px;
  border-radius: 2px;
}
.fc-sw b {
  font-size: 9px;
  font-weight: 400;
  line-height: 1;
  color: var(--fab-ink);
}
.fc-value {
  margin-left: auto;
  padding-left: 14px;
  color: var(--text);
}
/* A row with no label (a line of a part's tooltip) reads from the left. */
.fc-value.lone {
  margin-left: 0;
  padding-left: 0;
}
.fc-hosts {
  margin-top: 5px;
  color: var(--text3);
  word-break: break-all;
}
</style>
