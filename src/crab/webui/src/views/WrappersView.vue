<script setup lang="ts">
// Wrappers page (this laptop only, ADR-048): one status line on top (the crab-wrappers clone and
// GitHub, Check again, New wrapper), one warning row when the open jobs file uses a wrapper that
// is not registered, and the library (tree and summary). The route query's `wrapper` is the
// library's pick, so links can open one: ?wrapper=<relpath>.
import { computed, onMounted, onUnmounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import WrappersAttention from "@/components/wrappers/WrappersAttention.vue";
import WrappersLibrary from "@/components/wrappers/WrappersLibrary.vue";
import WrappersStatus from "@/components/wrappers/WrappersStatus.vue";
import { wrapperTargets } from "@/lib/wrappers";
import { useSbatchmanStore } from "@/stores/sbatchman";
import { useWrappersStore } from "@/stores/wrappers";

const route = useRoute();
const router = useRouter();
const store = useWrappersStore();
const jobsFile = useSbatchmanStore();

// This line works on this laptop only: no cluster targets, so the page has the one target.
const target = wrapperTargets([])[0];

const wrapper = computed(() =>
  typeof route.query.wrapper === "string" ? route.query.wrapper : "",
);
function openWrapper(relpath: string) {
  router.replace({ query: relpath ? { wrapper: relpath } : {} });
}

const ready = ref(false);
const checkedAt = ref<number | null>(null);
const now = ref(Date.now());
let ticker: ReturnType<typeof setInterval> | undefined;

async function checkAgain() {
  await store.loadStatus(target.id);
  checkedAt.value = Date.now();
  now.value = Date.now();
}

onMounted(async () => {
  ticker = setInterval(() => (now.value = Date.now()), 30_000);
  ready.value = true;
  await Promise.all([store.loadStatus(target.id), store.loadList(target.id)]);
  checkedAt.value = Date.now();
  now.value = Date.now();
});
onUnmounted(() => clearInterval(ticker));
</script>

<template>
  <section class="wrappers">
    <h1 class="sr-only">Wrappers</h1>
    <template v-if="ready">
      <WrappersStatus :target="target" :checked-at="checkedAt" :now="now" @check="checkAgain" />
      <WrappersAttention
        :target="target"
        :wrappers="store.lists[target.id]?.wrappers"
        :used-wrappers="jobsFile.usedWrappers"
      />
      <WrappersLibrary :target="target" :wrapper="wrapper" @select="openWrapper" />
    </template>
  </section>
</template>

<style scoped>
.wrappers {
  padding: 1.25rem 1.5rem 4rem;
  max-width: 78rem;
  margin: 0 auto;
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
</style>
