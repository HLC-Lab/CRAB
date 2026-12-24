<script setup lang="ts">
// The result bar: what the selection is (nodes, cells, leaves, GPUs per node), its state mix, and
// the buttons that act on it: copy the hostlist, undo, redo, clear. It floats over the lower edge
// of the map, so it never resizes the canvas, and it shows only when there is a selection or a
// filter to report, or an undone step to redo (so Undo never takes the focused bar away with it);
// otherwise only its status line stays, for a screen reader. All the numbers come
// from `summarizeSelection`; this only lays them out.
import { computed } from "vue";
import { STATE_GLYPHS } from "@/lib/fabricDrawColors";
import { STATE_ORDER } from "@/lib/fabricIndex";
import { stateName } from "@/lib/fabricMapCard";

const props = withDefaults(
  defineProps<{
    /** The bar's text pieces: "10 nodes", "1 cell", "1 leaf", "4 GPUs/node". */
    parts: string[];
    /** Selected nodes per state bucket; null without live state. */
    mix: number[] | null;
    selected: number;
    /** What undo and redo would revert or reapply, or null when there is nothing to do. */
    undoLabel: string | null;
    redoLabel: string | null;
    /** "copied", "failed" or empty: the outcome of the last copy. */
    copyNote: string;
    /** "1,538 of 4,248 nodes match" while a filter is on, else empty; with it, "Select matching". */
    filterNote?: string;
    /** Whether the hostlist can be copied: the node picker has no use for it. */
    canCopy?: boolean;
  }>(),
  { canCopy: true, filterNote: "" },
);
const emit = defineEmits<{
  copy: [];
  undo: [];
  redo: [];
  clear: [];
  "select-matching": [];
}>();

/** How to select: the empty bar says it in its tooltip and to a screen reader, not on screen. */
const HOW = "Click a cell or a leaf, shift-drag a box, or type a hostlist.";

const open = computed(
  () => props.selected > 0 || props.filterNote !== "" || props.redoLabel !== null,
);
const STATE_NAMES: string[] = [...STATE_ORDER, "unknown"];
const chips = computed(() =>
  (props.mix ?? [])
    .map((n, b) => ({ n, b }))
    .filter((c) => c.n > 0)
    .map((c) => ({ ...c, name: stateName(c.b), color: `var(--fab-${STATE_NAMES[c.b]})` })),
);
</script>

<template>
  <footer class="fv-result" :class="{ idle: !open }" aria-label="Selection">
    <p
      class="rb-parts"
      role="status"
      data-testid="fabric-result"
      :aria-describedby="selected === 0 ? 'rb-how' : undefined"
    >
      <template v-if="selected > 0">
        <span v-for="(part, i) in parts" :key="part">
          <span v-if="i > 0" class="rb-dot" aria-hidden="true">·</span>{{ part }}
        </span>
        <span class="rb-sr"> selected</span>
      </template>
      <span v-else class="rb-empty" :title="HOW">Nothing selected</span>
    </p>
    <p v-if="filterNote" class="rb-filter" role="status">{{ filterNote }}</p>
    <span id="rb-how" class="rb-sr">{{ HOW }}</span>

    <ul v-if="selected > 0 && chips.length" class="rb-mix" aria-label="State of the selected nodes">
      <li v-for="c in chips" :key="c.b">
        <i class="rb-sw" :style="{ background: c.color }" aria-hidden="true">
          <b>{{ STATE_GLYPHS[c.b] }}</b>
        </i>
        {{ c.name }} <span class="rb-n">{{ c.n.toLocaleString("en-US") }}</span>
      </li>
    </ul>

    <div v-if="open" class="rb-actions">
      <span v-if="copyNote" class="rb-copied" role="status">{{ copyNote }}</span>
      <button v-if="filterNote" type="button" @click="emit('select-matching')">
        Select matching
      </button>
      <button v-if="canCopy && selected > 0" type="button" class="rb-main" @click="emit('copy')">
        Copy hostlist
      </button>
      <button
        type="button"
        :disabled="undoLabel === null"
        :title="undoLabel ? `Undo: ${undoLabel} (Ctrl-Z)` : 'Nothing to undo'"
        @click="emit('undo')"
      >
        Undo
      </button>
      <button
        type="button"
        :disabled="redoLabel === null"
        :title="redoLabel ? `Redo: ${redoLabel} (Ctrl-Shift-Z)` : 'Nothing to redo'"
        @click="emit('redo')"
      >
        Redo
      </button>
      <button
        v-if="selected > 0"
        type="button"
        title="Clear the selection (Ctrl-Z brings it back)"
        @click="emit('clear')"
      >
        Clear
      </button>
    </div>
  </footer>
</template>

<style scoped>
.fv-result {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 4px 12px;
  max-width: 100%;
  padding: 6px 8px 6px 14px;
  font-size: var(--fs-small);
  font-variant-numeric: tabular-nums;
  color: var(--text);
  background: var(--bg1);
  border: 1px solid var(--border2);
  border-radius: 8px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.3);
  pointer-events: auto;
  animation: rb-in 0.16s ease-out;
}
@keyframes rb-in {
  from {
    opacity: 0;
    transform: translateY(12px);
  }
}
@media (prefers-reduced-motion: reduce) {
  .fv-result {
    animation: none;
  }
}
.fv-result.idle {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  animation: none;
}
.rb-parts {
  margin: 0;
  font-size: var(--fs-body);
}
.rb-dot {
  margin: 0 7px;
  color: var(--text3);
}
.rb-filter {
  margin: 0;
  color: var(--text2);
}
/* Nothing selected while a filter is on: the filter note speaks for the bar. */
.fv-result:not(.idle) .rb-empty {
  color: var(--text3);
}
.rb-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
}
.rb-mix {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 12px;
  margin: 0;
  padding: 0;
  list-style: none;
  color: var(--text2);
}
.rb-mix li {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.rb-sw {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 12px;
  height: 12px;
  border-radius: 2px;
}
.rb-sw b {
  font-size: 9px;
  font-weight: 400;
  line-height: 1;
  color: var(--fab-ink);
}
.rb-n {
  color: var(--text3);
}
.rb-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 2px;
}
.rb-actions button {
  height: 26px;
  padding: 0 8px;
  font-size: var(--fs-small);
  color: var(--text2);
  background: none;
  border: 1px solid transparent;
  border-radius: 4px;
  cursor: pointer;
}
.rb-actions button.rb-main {
  color: var(--text);
  border-color: var(--border2);
}
.rb-actions button:hover:not(:disabled) {
  color: var(--text);
  background: var(--bg3);
}
.rb-actions button:disabled {
  opacity: 0.4;
  cursor: default;
}
.rb-copied {
  padding: 0 6px;
  color: var(--text2);
}
</style>
