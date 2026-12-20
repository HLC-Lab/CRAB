<script setup lang="ts">
// The keyboard and screen reader twin of the fabric map: the groups as a tree with their node
// counts. Arrow keys move and open, Space toggles a group's selection, Enter zooms the map to
// it; a click on a row toggles it and a click on its caret opens or closes it. It never changes the selection itself: it asks the map (toggle, zoom), so both stay in step.
import { countOf } from "@/lib/plural";
import { computed, nextTick, ref } from "vue";
import {
  BUCKET_COUNT,
  STATE_ORDER,
  UNKNOWN_BUCKET,
  type AppliedStates,
  type FabricIndex,
} from "@/lib/fabricIndex";
import { groupTitle } from "@/lib/fabricNames";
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
  /** The fabric's layout hint: on a dragonfly the cells are called groups. */
  hint?: string | null;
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

function nameOf(group: number): string {
  return groupTitle(props.index, group, props.hint);
}

/** The row's tooltip: the raw switch id and the size of the group. */
function titleOf(group: number): string {
  const g = props.index.groups[group];
  return `${g.id} · ${countOf(g.count, "node")}`;
}

/**
 * The one figure at the right of a row: how many nodes are idle. Without a state answer it is the
 * size of the group. On a site that hides node details only some nodes have a state, so the row
 * says how many do, and nothing at all when none does.
 */
function figure(group: number): string {
  void props.version;
  const g = props.index.groups[group];
  if (props.states === null) return countOf(g.count, "node");
  const counts = props.states.counts;
  if (props.partial) {
    const known = g.count - counts[group * BUCKET_COUNT + UNKNOWN_BUCKET];
    return known > 0 ? `${known.toLocaleString("en-US")} known` : "";
  }
  const idle = counts[group * BUCKET_COUNT + STATE_ORDER.indexOf("idle")];
  return `${idle.toLocaleString("en-US")} idle`;
}

/** The second click of a double click is not another toggle: the row would flip back. */
function onRowClick(event: MouseEvent, group: number) {
  if (event.detail > 1) return;
  emit("toggle", group);
}

function toggleOpen(row: { group: number; expandable: boolean; expanded: boolean }) {
  if (!row.expandable) return;
  const next = new Set(expanded.value);
  if (row.expanded) next.delete(row.group);
  else next.add(row.group);
  expanded.value = next;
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
      :title="titleOf(row.group)"
      :style="{ paddingLeft: `${8 + row.depth * 14}px` }"
      @keydown="onKey($event, i)"
      @focus="focused = i"
      @click="onRowClick($event, row.group)"
    >
      <span class="fl-caret" aria-hidden="true" @click.stop="toggleOpen(row)">{{
        row.expandable ? (row.expanded ? "▾" : "▸") : ""
      }}</span>
      <span class="fl-mark" aria-hidden="true">{{
        stateOf(row.group) === "all" ? "■" : stateOf(row.group) === "partial" ? "▣" : "□"
      }}</span>
      <span class="fl-name">{{ nameOf(row.group) }}</span>
      <span class="fl-count">{{ figure(row.group) }}</span>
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
  user-select: none;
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
.fl-caret:hover {
  color: var(--text);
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
