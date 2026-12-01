<script setup lang="ts">
// Body of the Variables section for one group: ONE list. The shared variables (edited in the Jobs
// file settings) come first as dashed read-only rows marked "shared", each with a button that
// copies it into the group's own list; the group's own editable rows follow. Row actions show on
// hover and keyboard focus (always on touch screens). Whether a variable is used in this group is
// a tooltip on its row, not a word in it.
import {
  VARIABLES_COPY as COPY,
  type OwnVarRow,
  type SbatchmanVar,
  type SharedVarRow,
} from "@/lib/sbatchman";
import VariablesEditor from "@/components/sbatchman/VariablesEditor.vue";

const props = defineProps<{
  /** The group's own list, edited in place. */
  groupVariables: SbatchmanVar[];
  shared: SharedVarRow[];
  /** One entry per `groupVariables` row, same order. */
  own: OwnVarRow[];
}>();
defineEmits<{ replace: [name: string] }>();

const LIST_LABEL = "Variables in this group";
const SHARED_MARK = "shared";

function sharedMark(row: SharedVarRow): string {
  return row.state === "replaced" ? COPY.replacedHere : SHARED_MARK;
}
function sharedTitle(row: SharedVarRow): string | undefined {
  if (row.state === "used") return COPY.used;
  if (row.state === "unused") return COPY.unused;
  return undefined;
}
function ownNotes(): string[] {
  return props.groupVariables.map((_, i) => (props.own[i]?.replaces ? COPY.replacesShared : ""));
}
function ownTitles(): string[] {
  return props.groupVariables.map((_, i) => {
    const row = props.own[i];
    return row ? (row.state === "used" ? COPY.used : COPY.unused) : "";
  });
}
</script>

<template>
  <div class="list" role="group" :aria-label="LIST_LABEL">
    <div
      v-for="(row, i) in shared"
      :key="i"
      class="shared-row"
      :class="row.state"
      :title="sharedTitle(row)"
    >
      <span class="name">{{ row.name }}</span>
      <span class="values">{{ row.values.join(", ") }}</span>
      <span class="tail">
        <span class="mark">{{ sharedMark(row) }}</span>
        <span v-if="row.state !== 'replaced'" class="acts">
          <button type="button" class="btn" @click="$emit('replace', row.name)">
            {{ COPY.replaceButton }}
          </button>
        </span>
      </span>
    </div>
    <VariablesEditor
      :variables="groupVariables"
      :notes="ownNotes()"
      :titles="ownTitles()"
      hover-actions
    />
  </div>
</template>

<style scoped>
.list {
  /* The trailing column holds the "shared" mark and the replace button: the same width on shared
     and own rows keeps every values field the same length. */
  --vars-tail: 15rem;
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}
.shared-row {
  display: grid;
  grid-template-columns: 9rem minmax(0, 1fr) var(--vars-tail);
  align-items: center;
  gap: 0.4rem;
  font-family: var(--mono);
  font-size: var(--t-md);
}
.name,
.values {
  min-width: 0;
  box-sizing: border-box;
  border: 1px dashed var(--border2);
  border-radius: var(--r);
  padding: 0.35rem 0.5rem;
  color: var(--text2);
  overflow-wrap: anywhere;
}
.tail {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 0.5rem;
  min-width: 0;
}
.mark {
  font-family: var(--sans);
  font-size: var(--t-xs);
  color: var(--text3);
  white-space: nowrap;
}
.acts {
  opacity: 0;
}
.shared-row:hover .acts,
.shared-row:focus-within .acts {
  opacity: 1;
}
@media (hover: none) {
  .acts {
    opacity: 1;
  }
}
.shared-row.replaced .name,
.shared-row.replaced .values {
  color: var(--text3);
  text-decoration: line-through;
}
.btn {
  background: var(--bg2);
  border: 1px solid var(--border);
  color: var(--text);
  border-radius: var(--r);
  padding: 0.2rem 0.6rem;
  cursor: pointer;
  font-family: var(--sans);
  font-size: var(--t-sm);
  white-space: nowrap;
}
.btn:hover {
  border-color: var(--accent);
}
</style>
