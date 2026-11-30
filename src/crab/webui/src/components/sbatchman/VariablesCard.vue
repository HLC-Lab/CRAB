<script setup lang="ts">
// Body of the Variables card for one group: the shared variables read-only (they are edited in
// the Jobs file settings), each with its state in this group and a button that copies it into the
// group's own list, then the group's own editable list.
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

const SHARED_STATE: Record<SharedVarRow["state"], string> = {
  used: COPY.used,
  unused: COPY.unused,
  replaced: COPY.replacedHere,
};

function ownNote(row: OwnVarRow | undefined): string {
  if (!row) return "";
  const notes: string[] = [];
  if (row.replaces) notes.push(COPY.replacesShared);
  if (row.state === "unused") notes.push(COPY.unused);
  return notes.join(" · ");
}
function notes(): string[] {
  return props.groupVariables.map((_, i) => ownNote(props.own[i]));
}
</script>

<template>
  <div v-if="shared.length" class="scope" role="group" :aria-label="COPY.sharedGroupLabel">
    <div class="scope-head">
      <span class="pill">{{ COPY.sharedTitle }}</span>
      <span class="hint">{{ COPY.sharedHint }}</span>
    </div>
    <div v-for="(row, i) in shared" :key="i" class="shared-row" :class="row.state">
      <span class="name">{{ row.name }}</span>
      <span class="values">{{ row.values.join(", ") }}</span>
      <span class="state">{{ SHARED_STATE[row.state] }}</span>
      <button
        v-if="row.state !== 'replaced'"
        type="button"
        class="btn"
        @click="$emit('replace', row.name)"
      >
        {{ COPY.replaceButton }}
      </button>
    </div>
  </div>
  <div class="scope" role="group" :aria-label="COPY.ownGroupLabel">
    <div class="scope-head">
      <span class="pill grp">{{ COPY.ownTitle }}</span>
    </div>
    <VariablesEditor :variables="groupVariables" :notes="notes()" />
  </div>
</template>

<style scoped>
.scope {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}
.scope + .scope {
  border-top: 1px dashed var(--border);
  padding-top: 0.9rem;
}
.scope-head {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.pill {
  font-family: var(--sans);
  font-size: var(--t-xs);
  border: 1px solid var(--border2);
  color: var(--text2);
  border-radius: 999px;
  padding: 0.05rem 0.55rem;
  white-space: nowrap;
}
.pill.grp {
  border-color: var(--accent);
  color: var(--accent);
}
.hint {
  color: var(--text3);
  font-size: var(--t-sm);
}
.shared-row {
  display: grid;
  grid-template-columns: 9rem 1fr auto 11rem;
  align-items: center;
  gap: 0.4rem;
  font-family: var(--mono);
  font-size: var(--t-md);
}
.shared-row .name {
  color: var(--text);
}
.shared-row .values {
  min-width: 0;
  color: var(--text2);
}
.shared-row .state {
  font-family: var(--sans);
  font-size: var(--t-xs);
  color: var(--text3);
  white-space: nowrap;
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
.shared-row .btn {
  justify-self: end;
}
.btn:hover {
  border-color: var(--accent);
}
</style>
