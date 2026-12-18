<script setup lang="ts">
// GLOBAL · Layout: thin wrapper around LayoutEditor bound to the draft's
// global layout.
import { useAuthorStore } from "@/stores/author";
import LayoutEditor from "@/components/LayoutEditor.vue";

const store = useAuthorStore();
const d = store.draft;
</script>

<template>
  <h2 class="pane-title">Layout</h2>
  <LayoutEditor :layout="d.layout" scope="job" />
</template>

<style scoped>
.pane-title {
  font-family: var(--sans);
  font-size: var(--t-lg);
  color: var(--text);
}
</style>
