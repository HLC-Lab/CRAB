<script setup lang="ts">
// What is under the pointer on the fabric map: a node, a leaf switch, a group or a cable. The
// text comes from `describeTarget`; this lays it out and places it. Colour and glyph both mark a
// state. A map that names the target's rectangle (`box`) gets the card beside it, measured; one
// that names a point of its own (`left`, `top`) gets it there.
import { ref, watch } from "vue";
import { placeCard } from "@/lib/fabricCardPlace";
import { STATE_GLYPHS } from "@/lib/fabricDraw";
import { STATE_ORDER } from "@/lib/fabricIndex";
import type { HoverCard } from "@/lib/fabricMapCard";
import type { Box } from "@/lib/fabricSceneHit";

const props = defineProps<{
  card: HoverCard | null;
  box?: Box | null;
  stage?: { w: number; h: number };
  left?: number;
  top?: number;
}>();

const NAMES: string[] = [...STATE_ORDER, "unknown"];
/** A value longer than this does not fit beside its label and goes under it. */
const WIDE_VALUE = 24;

const element = ref<HTMLElement | null>(null);
const placed = ref<{ left: number; top: number } | null>(null);

// After the card is in the page its real size is known.
watch(
  () => [props.card, props.box, props.stage, element.value],
  () => {
    const el = element.value;
    if (props.card === null || el === null || !props.box || !props.stage) return;
    placed.value = placeCard(props.box, { w: el.offsetWidth, h: el.offsetHeight }, props.stage);
  },
  { flush: "post" },
);

function swatchStyle(code: number): Record<string, string> {
  return { background: `var(--fab-${NAMES[code]})` };
}
</script>

<template>
  <Transition name="fc">
    <div
      v-if="card"
      ref="element"
      class="fab-card"
      :style="{ left: `${placed?.left ?? left ?? 0}px`, top: `${placed?.top ?? top ?? 0}px` }"
      data-testid="fabric-card"
    >
      <div class="fc-head">
        <span class="fc-title">{{ card.title }}</span>
        <span v-if="card.titleId" class="fc-id">{{ card.titleId }}</span>
      </div>
      <div v-if="card.subtitle" class="fc-sub">{{ card.subtitle }}</div>
      <div
        v-for="row in card.rows"
        :key="`${row.label}|${row.value}`"
        class="fc-row"
        :class="{ wide: row.value.length > WIDE_VALUE, lone: !row.label }"
      >
        <span v-if="row.label" class="fc-label">
          <i v-if="row.swatch !== undefined" class="fc-sw" :style="swatchStyle(row.swatch)">
            <b aria-hidden="true">{{ STATE_GLYPHS[row.swatch] }}</b>
          </i>
          {{ row.label }}
        </span>
        <span class="fc-value"
          >{{ row.value }}<span v-if="row.muted" class="fc-id">{{ ` ${row.muted}` }}</span></span
        >
      </div>
      <div v-if="card.hosts" class="fc-hosts">{{ card.hosts }}</div>
    </div>
  </Transition>
</template>

<style scoped>
.fab-card {
  position: absolute;
  z-index: 8;
  box-sizing: border-box;
  /* One width, so a change of target does not resize the card sideways. */
  width: min(290px, calc(100% - 12px));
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
.fc-enter-active,
.fc-leave-active {
  transition: opacity 120ms ease;
}
.fc-enter-from,
.fc-leave-to {
  opacity: 0;
}
@media (prefers-reduced-motion: reduce) {
  .fc-enter-active,
  .fc-leave-active {
    transition: none;
  }
}
.fc-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  color: var(--text);
  font-weight: 600;
  white-space: nowrap;
}
.fc-title {
  overflow: hidden;
  text-overflow: ellipsis;
}
.fc-id {
  color: var(--text3);
  font-weight: 400;
}
.fc-sub {
  margin-bottom: 4px;
  color: var(--text3);
}
.fc-row {
  display: grid;
  grid-template-columns: 14ch minmax(0, 1fr);
  column-gap: 10px;
  align-items: baseline;
  color: var(--text2);
}
.fc-label {
  display: flex;
  align-items: center;
  gap: 6px;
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
  color: var(--text);
  overflow-wrap: anywhere;
}
.fc-row.wide .fc-label {
  grid-column: 1 / -1;
}
.fc-row.wide .fc-value {
  grid-column: 1 / -1;
  padding-left: 1ch;
}
/* A row with no label (a line of a part's tooltip) reads from the left. */
.fc-row.lone .fc-value {
  grid-column: 1 / -1;
  padding-left: 0;
}
.fc-hosts {
  margin-top: 5px;
  color: var(--text3);
  word-break: break-all;
}
</style>
