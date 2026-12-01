<script setup lang="ts">
// A sentence with commands between backticks: the odd parts render as code, and each one that is a
// runnable command gets a copy icon right after it (a path or a lone flag does not). The code
// element must stay the CopyButton's previous sibling: the button selects it when the clipboard
// is blocked.
import { computed } from "vue";
import CopyButton from "@/components/CopyButton.vue";
import { isCopyableCommand } from "@/lib/clipboard";

const props = defineProps<{
  /** Plain text with commands between backticks. */
  text: string;
}>();

const parts = computed(() =>
  props.text.split("`").map((part, i) => ({ text: part, code: i % 2 === 1 })),
);
</script>

<template>
  <span class="command-text"
    ><template v-for="(part, i) in parts" :key="i"
      ><template v-if="part.code"
        ><code>{{ part.text }}</code
        ><CopyButton v-if="isCopyableCommand(part.text)" :text="part.text" /></template
      ><template v-else>{{ part.text }}</template></template
    ></span
  >
</template>

<style scoped>
code {
  font-family: var(--mono);
  color: var(--text);
  background: var(--bg2);
  border-radius: var(--r);
  padding: 0.05rem 0.45rem;
  overflow-wrap: anywhere;
}
</style>
