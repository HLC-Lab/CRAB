<script setup lang="ts">
import { computed, onMounted, watch } from "vue";
import { RouterLink, RouterView } from "vue-router";
import { useAppStore } from "@/stores/app";
import { useConfigsStore } from "@/stores/configs";
import { useSbatchmanStore } from "@/stores/sbatchman";
import { useUmbrellaSyncStore } from "@/stores/umbrellaSync";
import StatusBar from "@/components/StatusBar.vue";
import SyncButton from "@/components/SyncButton.vue";

const app = useAppStore();
const sync = useUmbrellaSyncStore();
const sbatchman = useSbatchmanStore();
const configs = useConfigsStore();

// The sync status is read once at start and again after each save (a jobs file, the configs, a
// new cluster), so the buttons follow what is in the umbrella and in SbatchMan's config. A save
// also drops the last sync result: it no longer describes what is in the umbrella.
function afterSave(): void {
  sync.clearResult();
  void sync.loadStatus();
}
watch(
  () => sbatchman.lastWrite,
  (written) => {
    if (written) afterSave();
  },
);
watch(
  () => configs.saving,
  (now, was) => {
    if (was && !now && !configs.saveError) afterSave();
  },
);

const nav = computed(() => [
  { to: "/wrappers", label: "Wrappers" },
  // The SbatchMan mode is always on on this branch (ADR-026): the backend
  // injects the meta tag and Author/Jobs/Results are unhooked here.
  ...(app.sbatchman
    ? [
        { to: "/sbatchman", label: "SbatchMan" },
        { to: "/configs", label: "Configs" },
      ]
    : []),
]);

onMounted(() => {
  app.checkHealth();
  if (app.sbatchman) void sync.loadStatus();
});
</script>

<template>
  <div class="shell">
    <header class="topbar">
      <span class="brand">CRAB</span>
      <nav class="nav">
        <RouterLink
          v-for="item in nav"
          :key="item.to"
          :to="item.to"
          class="navlink"
          active-class="active"
          >{{ item.label }}</RouterLink
        >
      </nav>
      <div class="top-right">
        <SyncButton v-if="app.sbatchman" variant="bar" />
        <button
          class="theme"
          title="Toggle theme"
          aria-label="Dark mode"
          :aria-pressed="app.theme === 'dark'"
          @click="app.toggleTheme()"
        >
          {{ app.theme === "dark" ? "☀" : "☾" }}
        </button>
      </div>
    </header>

    <main class="content">
      <RouterView />
    </main>

    <StatusBar />
  </div>
</template>

<style scoped>
.shell {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
}
.topbar {
  display: flex;
  align-items: center;
  gap: 1.5rem;
  padding: 0 1rem;
  height: 48px;
  background: var(--header-bg);
  border-bottom: 1px solid var(--border);
  position: sticky;
  top: 0;
  z-index: 100;
  backdrop-filter: blur(6px);
}
.brand {
  font-family: var(--sans);
  font-weight: 800;
  letter-spacing: 0.08em;
  color: var(--accent);
}
.nav {
  display: flex;
  gap: 0.25rem;
}
.navlink {
  padding: 0.35rem 0.75rem;
  border-radius: var(--r);
  color: var(--text2);
}
.navlink:hover {
  color: var(--text);
  background: var(--sel-bg);
  text-decoration: none;
}
.navlink.active {
  color: var(--text);
  background: var(--sel-bg);
  box-shadow: inset 0 -2px 0 var(--accent);
}
.top-right {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 0.75rem;
}
.theme {
  background: none;
  border: 1px solid var(--border);
  color: var(--text2);
  border-radius: var(--r);
  cursor: pointer;
  width: 30px;
  height: 30px;
}
.theme:hover {
  border-color: var(--accent);
  color: var(--text);
}
.content {
  flex: 1;
  overflow-x: auto;
}
</style>
