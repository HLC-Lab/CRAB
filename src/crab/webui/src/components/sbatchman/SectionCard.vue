<script setup lang="ts">
// One plain section of the SbatchMan page: a heading with an optional muted aside on the right
// (e.g. "8 jobs"), the content, and a hairline under it (none under the last section). `headless`
// leaves the heading out (the first section is self-evident); the title still names the region.
defineProps<{
  title: string;
  aside?: string;
  headless?: boolean;
}>();
</script>

<template>
  <section class="sec" :aria-label="title">
    <h2 v-if="!headless">
      {{ title }}
      <span v-if="aside" class="aside">{{ aside }}</span>
    </h2>
    <div class="body">
      <slot />
    </div>
  </section>
</template>

<style scoped>
.sec {
  min-width: 0;
  padding: 0 0 1.4rem;
  margin-bottom: 1.4rem;
  border-bottom: 1px solid var(--border);
}
.sec:last-child {
  margin-bottom: 0;
  border-bottom: none;
}
h2 {
  display: flex;
  align-items: baseline;
  gap: 0.8rem;
  margin: 0 0 0.7rem;
  font-family: var(--sans);
  font-size: var(--t-lg);
  font-weight: 700;
  color: var(--text);
}
.aside {
  margin-left: auto;
  font-family: var(--mono);
  font-size: var(--t-sm);
  font-weight: 400;
  color: var(--text3);
}
.body {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}
</style>
