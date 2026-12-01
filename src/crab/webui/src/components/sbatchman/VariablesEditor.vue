<script setup lang="ts">
// A name + comma-separated-values row editor for SbatchMan sweep variables.
// Mutates the passed array in place (same pattern as AllocationEditor's
// `alloc` prop). Values are kept as plain strings — composeCampaignYaml
// already emits a numeric-looking string as a bare YAML number, so no
// string/number split is needed here.
import { computed } from "vue";
import type { SbatchmanVar } from "@/lib/sbatchman";
import { rowKey } from "@/lib/rowKey";

const props = defineProps<{
  variables: SbatchmanVar[];
  /** A small label per row, same order as `variables`; empty or missing shows none. */
  notes?: string[];
  /** A tooltip per row, same order as `variables`. */
  titles?: string[];
  /** Remove shows on row hover and keyboard focus only (always on touch screens). */
  hoverActions?: boolean;
}>();
const vars = computed(() => props.variables);

function valuesText(v: SbatchmanVar): string {
  return v.values.join(", ");
}
function setValues(v: SbatchmanVar, text: string): void {
  v.values = text
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}
// The name is trimmed when the field is left, not on every keystroke, so typing stays smooth.
function setName(v: SbatchmanVar, input: HTMLInputElement): void {
  v.name = input.value.trim();
  input.value = v.name;
}
function addVar() {
  vars.value.push({ name: "", values: [] });
}
function removeVar(i: number) {
  vars.value.splice(i, 1);
}
</script>

<template>
  <div class="vars">
    <div
      v-for="(v, i) in variables"
      :key="rowKey(v)"
      class="var-row"
      :class="{ quiet: hoverActions }"
      :title="titles?.[i] || undefined"
    >
      <input
        class="name"
        :value="v.name"
        placeholder="name"
        @input="v.name = ($event.target as HTMLInputElement).value"
        @change="setName(v, $event.target as HTMLInputElement)"
      />
      <input
        class="values"
        :value="valuesText(v)"
        placeholder="values, comma separated"
        @change="setValues(v, ($event.target as HTMLInputElement).value)"
      />
      <span class="tail">
        <span v-if="notes?.[i]" class="note">{{ notes[i] }}</span>
        <button type="button" class="icon-btn danger" title="Remove variable" @click="removeVar(i)">
          ×
        </button>
      </span>
    </div>
    <button type="button" class="btn" @click="addVar">+ Add variable</button>
  </div>
</template>

<style scoped>
.vars {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}
.var-row {
  display: grid;
  grid-template-columns: 9rem minmax(0, 1fr) var(--vars-tail, auto);
  align-items: center;
  gap: 0.4rem;
}
.tail {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 0.4rem;
  min-width: 0;
}
.var-row.quiet .icon-btn {
  opacity: 0;
}
.var-row.quiet:hover .icon-btn,
.var-row.quiet:focus-within .icon-btn {
  opacity: 1;
}
@media (hover: none) {
  .var-row.quiet .icon-btn {
    opacity: 1;
  }
}
input {
  background: var(--bg2);
  border: 1px solid var(--border);
  color: var(--text);
  border-radius: var(--r);
  padding: 0.35rem 0.5rem;
  font-family: var(--mono);
  font-size: var(--t-md);
}
input:focus {
  outline: none;
  border-color: var(--accent);
}
.name,
.values {
  min-width: 0;
  width: 100%;
  box-sizing: border-box;
}
.note {
  color: var(--text3);
  font-size: var(--t-xs);
  white-space: nowrap;
}
.btn {
  align-self: flex-start;
  background: var(--bg2);
  border: 1px solid var(--border);
  color: var(--text);
  border-radius: var(--r);
  padding: 0.35rem 0.8rem;
  cursor: pointer;
  font-family: var(--sans);
}
.btn:hover {
  border-color: var(--accent);
}
.icon-btn {
  background: transparent;
  border: 1px solid transparent;
  color: var(--text3);
  border-radius: var(--r);
  padding: 0.2rem 0.5rem;
  cursor: pointer;
  font-family: var(--sans);
  line-height: 1;
}
.icon-btn.danger:hover {
  color: var(--danger);
  border-color: var(--danger);
}
</style>
