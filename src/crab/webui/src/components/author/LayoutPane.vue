<script setup lang="ts">
// GLOBAL · Layout: thin wrapper around LayoutEditor bound to the draft's global layout. It also
// owns the node picker dialog: "Choose on cluster" on a group opens the connected cluster's
// fabric map, and the author's pick is written into that group through the author store.
import { ref } from "vue";
import { useAuthorStore } from "@/stores/author";
import { useFabricStore } from "@/stores/fabric";
import LayoutEditor from "@/components/LayoutEditor.vue";
import NodePickerDialog from "@/components/author/NodePickerDialog.vue";
import { hostsList } from "@/lib/config";
import type { Form } from "@/lib/layoutFromSelection";

const props = defineProps<{
  /** The connected cluster the author targets; empty when none is connected. */
  sourceCluster: string;
}>();

const store = useAuthorStore();
const fabric = useFabricStore();
const d = store.draft;

const picking = ref<{ index: number; remote: string } | null>(null);
const applyError = ref("");

function choose(index: number) {
  if (!props.sourceCluster) return;
  applyError.value = "";
  picking.value = { index, remote: props.sourceCluster };
}

function close() {
  picking.value = null;
  applyError.value = "";
}

function apply(pick: { nodes: string[]; form: Form }) {
  const target = picking.value;
  const index = fabric.index;
  if (target === null || index === null) return;
  try {
    store.applyGroupPick(index, target.remote, target.index, pick.nodes, pick.form);
  } catch (e) {
    applyError.value = e instanceof Error ? e.message : "This pick cannot be written.";
    return;
  }
  close();
}
</script>

<template>
  <h2 class="pane-title">Layout</h2>
  <LayoutEditor
    :layout="d.layout"
    scope="job"
    choosable
    :can-choose="Boolean(sourceCluster)"
    :notes-of="store.pickNotes"
    @choose="choose"
  />
  <NodePickerDialog
    v-if="picking"
    :remote="picking.remote"
    :group-name="d.layout.groups[picking.index]?.name.trim() ?? ''"
    :group-index="picking.index"
    :initial-hosts="hostsList(d.layout.groups[picking.index]?.hosts ?? '')"
    :apply-error="applyError"
    @update:apply-error="applyError = $event"
    @apply="apply"
    @close="close"
  />
</template>

<style scoped>
.pane-title {
  font-family: var(--sans);
  font-size: var(--t-lg);
  color: var(--text);
}
</style>
