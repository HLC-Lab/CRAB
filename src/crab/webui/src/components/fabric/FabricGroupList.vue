<script setup lang="ts">
// The keyboard and screen reader twin of the fabric map: the groups as a tree with their node
// counts. Arrow keys move and open, Space toggles a group's selection, Enter zooms the map to
// it. It never changes the selection itself: it asks the map (toggle, zoom), so both stay in step.
import { computed, nextTick, ref } from "vue";
import {
  BUCKET_COUNT,
  STATE_ORDER,
  UNKNOWN_BUCKET,
  type AppliedStates,
  type FabricIndex,
} from "@/lib/fabricIndex";
import { groupListKey, groupRows } from "@/lib/fabricMapCard";
import type { GroupState, NodeSelection } from "@/lib/selection";

const props = defineProps<{
  index: FabricIndex;
  states: AppliedStates | null;
  selection: NodeSelection | null;
  /** Bumps whenever the selection or the states change; the bitset itself is not reactive. */
  version: number;
  /** The states cover only some nodes: the rest are unknown, so the rows count those, not idle. */
  partial?: boolean;
}>();
const emit = defineEmits<{ toggle: [group: number]; zoom: [group: number] }>();

const expanded = ref(new Set<number>(props.index.roots));
const focused = ref(0);
const items = ref<HTMLElement[]>([]);

const rows = computed(() => groupRows(props.index, expanded.value));

function stateOf(group: number): GroupState {
  // `version` is read so the row re-renders when the selection changes.
  void props.version;
  return props.selection ? props.selection.groupState(props.index.groups[group].ranges) : "none";
}

function countText(group: number): string {
  void props.version;
  const nodes = `${props.index.groups[group].count} nodes`;
  if (props.states === null) return nodes;
  if (props.partial) {
    return `${nodes}, ${props.states.counts[group * BUCKET_COUNT + UNKNOWN_BUCKET]} unknown`;
  }
  const idle = props.states.counts[group * BUCKET_COUNT + STATE_ORDER.indexOf("idle")];
  return `${nodes}, ${idle} idle`;
}

function moveTo(row: number) {
  focused.value = row;
  void nextTick(() => items.value[row]?.focus());
}

function onKey(event: KeyboardEvent, row: number) {
  const action = groupListKey(rows.value, row, event.key);
  if (Object.keys(action).length === 0) return;
  event.preventDefault();
  if (action.focus !== undefined) moveTo(action.focus);
  if (action.expand !== undefined) {
    expanded.value = new Set(expanded.value).add(action.expand);
  }
  if (action.collapse !== undefined) {
    const next = new Set(expanded.value);
    next.delete(action.collapse);
    expanded.value = next;
  }
  if (action.toggle !== undefined) emit("toggle", action.toggle);
  if (action.zoom !== undefined) emit("zoom", action.zoom);
}

function setItem(el: unknown, row: number) {
  if (el instanceof HTMLElement) items.value[row] = el;
}
</script>

<template>
  <div class="fab-list" role="tree" aria-label="Groups" aria-multiselectable="true">
    <div
      v-for="(row, i) in rows"
      :key="row.group"
      :ref="(el) => setItem(el, i)"
      class="fl-row"
      :class="{ on: stateOf(row.group) === 'all', part: stateOf(row.group) === 'partial' }"
      role="treeitem"
      :aria-level="row.depth + 1"
      :aria-expanded="row.expandable ? row.expanded : undefined"
      :aria-selected="stateOf(row.group) === 'all'"
      :tabindex="i === focused ? 0 : -1"
      :style="{ paddingLeft: `${8 + row.depth * 14}px` }"
      @keydown="onKey($event, i)"
      @focus="focused = i"
      @click="emit('toggle', row.group)"
      @dblclick="emit('zoom', row.group)"
    >
      <span class="fl-caret" aria-hidden="true">{{
        row.expandable ? (row.expanded ? "▾" : "▸") : ""
      }}</span>
      <span class="fl-mark" aria-hidden="true">{{
        stateOf(row.group) === "all" ? "■" : stateOf(row.group) === "partial" ? "▣" : "□"
      }}</span>
      <span class="fl-name">{{ index.groups[row.group].id }}</span>
      <span class="fl-count">{{ countText(row.group) }}</span>
      <span class="fl-sr">
        {{
          stateOf(row.group) === "all"
            ? "selected"
            : stateOf(row.group) === "partial"
              ? "partly selected"
              : "not selected"
        }}
      </span>
    </div>
    <div v-if="rows.length === 0" class="fl-empty">This fabric has no groups.</div>
  </div>
</template>

<style scoped>
.fab-list {
  max-height: 100%;
  overflow-y: auto;
  background: var(--bg1);
  border: 1px solid var(--border);
  border-radius: 4px;
  font-family: var(--mono);
  font-size: var(--t-sm);
  line-height: 20px;
}
.fl-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 22px;
  padding-right: 10px;
  color: var(--text2);
  white-space: nowrap;
  cursor: pointer;
}
.fl-row:hover {
  background: var(--bg2);
}
.fl-row:focus-visible {
  outline: 2px solid var(--fab-select);
  outline-offset: -2px;
}
.fl-row.on {
  color: var(--text);
}
.fl-caret {
  width: 10px;
  color: var(--text3);
}
.fl-mark {
  color: var(--text3);
}
.fl-row.on .fl-mark,
.fl-row.part .fl-mark {
  color: var(--fab-select);
}
.fl-count {
  margin-left: auto;
  padding-left: 12px;
  color: var(--text3);
}
.fl-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
}
.fl-empty {
  padding: 8px;
  color: var(--text3);
}
</style>
