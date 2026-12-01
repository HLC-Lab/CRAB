<script setup lang="ts">
// The library: one target's wrappers as a folder tree on the left (with the Registered only box
// above it), the selected wrapper's summary on the right. The selection is the route's `wrapper`,
// so a link can open one.
import { computed, watch } from "vue";
import type { WrapperTarget, WrappersError } from "@/api/types";
import ProgressLine from "@/components/ProgressLine.vue";
import { filterRegistered, firstWrapper, librarySections } from "@/lib/wrapperTree";
import { useWrappersStore } from "@/stores/wrappers";
import WrapperSummary from "./WrapperSummary.vue";
import WrapperTree from "./WrapperTree.vue";

const props = defineProps<{
  target: WrapperTarget;
  /** The route's wrapper (a relpath), "" for none: the first one is shown then. */
  wrapper: string;
}>();
const emit = defineEmits<{ select: [relpath: string] }>();

const store = useWrappersStore();
const list = computed(() => store.lists[props.target.id]);
const error = computed(() => store.listError[props.target.id]);

watch(
  () => props.target.id,
  (id) => {
    if (!store.lists[id] && !store.listLoading[id]) void store.loadList(id);
  },
  { immediate: true },
);

const sections = computed(() => (list.value ? librarySections(list.value) : []));
// With Registered only on, the page opens on a wrapper that is registered, not on the first one.
const current = computed(
  () =>
    props.wrapper ||
    firstWrapper(
      store.registeredOnly ? filterRegistered(sections.value, "") : sections.value,
      store.registeredOnly,
    ),
);
const entry = computed(() => list.value?.wrappers.find((w) => w.relpath === current.value));
const local = computed(() => !!entry.value && entry.value.folder === list.value?.search_path[0]);

function errorText(e: WrappersError): string {
  if (e.code === "crab_outdated") {
    return `Update crab on ${props.target.label} (crab update) to see this.`;
  }
  return e.message;
}
</script>

<template>
  <p v-if="error && !list" class="error" role="alert">{{ errorText(error) }}</p>
  <template v-else-if="!list">
    <p class="quiet">Loading wrappers from {{ target.label }}…</p>
    <ProgressLine :cluster="target.id" />
  </template>
  <p v-else-if="!list.wrappers.length" class="quiet">
    No wrappers found on {{ target.label }}. Clone or pull them from the status line above.
  </p>
  <div v-else class="lib">
    <div class="side" data-testid="tree-column">
      <label class="registered" title="Hide wrappers with no registered binary on this target">
        <input
          type="checkbox"
          :checked="store.registeredOnly"
          @change="store.setRegisteredOnly(($event.target as HTMLInputElement).checked)"
        />
        Registered only
      </label>
      <WrapperTree
        :key="target.id"
        :sections="sections"
        :current="current"
        :registered-only="store.registeredOnly"
        @select="emit('select', $event)"
      />
    </div>
    <WrapperSummary
      v-if="current"
      :target="target"
      :relpath="current"
      :local="local"
      :entry="entry"
    />
  </div>
</template>

<style scoped>
.lib {
  display: grid;
  grid-template-columns: 17rem minmax(0, 1fr);
  gap: 2.5rem;
}
.side {
  min-width: 0;
}
.registered {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  margin-bottom: 0.6rem;
  color: var(--text2);
  cursor: pointer;
}
.quiet {
  color: var(--text3);
}
.error {
  color: var(--danger);
  white-space: pre-line;
}
@media (max-width: 760px) {
  .lib {
    grid-template-columns: 1fr;
  }
}
</style>
