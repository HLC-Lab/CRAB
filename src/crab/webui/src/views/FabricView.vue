<script setup lang="ts">
// The fabric page of one remote (/remotes/:name/fabric). The map itself is
// `components/fabric/FabricWorkspace.vue`, which the node picker dialog shows too; this route
// wrapper only reads the remote from the path and keeps the mode (State, Jobs, Traffic) in the
// URL as `?mode=`.
import { computed } from "vue";
import { useRoute, useRouter, type LocationQueryRaw } from "vue-router";
import FabricWorkspace from "@/components/fabric/FabricWorkspace.vue";
import { modeFromQuery, withMode, type FabricMode } from "@/lib/fabricFacets";

const route = useRoute();
const router = useRouter();

const name = computed(() => String(route.params.name ?? ""));
const mode = computed(() => modeFromQuery(route.query.mode));

function setMode(next: FabricMode) {
  void router.replace({ query: withMode(route.query, next) as LocationQueryRaw });
}
</script>

<template>
  <FabricWorkspace :name="name" :mode="mode" variant="page" @update:mode="setMode" />
</template>
