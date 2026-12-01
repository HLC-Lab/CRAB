<script setup lang="ts">
// A small icon-only button that copies one piece of text (a command) to the clipboard. For about
// two seconds it shows a check and says "Copied". If the clipboard is blocked it selects the
// element just before it (the command's <code>) so the user can press Ctrl+C, and says
// "Select and copy" instead.
import { onBeforeUnmount, ref } from "vue";
import { copyText } from "@/lib/clipboard";

const props = defineProps<{
  /** Exactly what is copied. */
  text: string;
}>();

const FEEDBACK_MS = 2000;
const state = ref<"idle" | "copied" | "select">("idle");
let timer: ReturnType<typeof setTimeout> | undefined;

function selectText(el: Element | null): void {
  const sel = window.getSelection();
  if (!el || !sel) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  sel.removeAllRanges();
  sel.addRange(range);
}

async function copy(event: MouseEvent): Promise<void> {
  // Read before the await: currentTarget is cleared once the handler yields.
  const before = (event.currentTarget as HTMLElement).previousElementSibling;
  const ok = await copyText(props.text);
  if (!ok) selectText(before);
  state.value = ok ? "copied" : "select";
  clearTimeout(timer);
  timer = setTimeout(() => (state.value = "idle"), FEEDBACK_MS);
}
onBeforeUnmount(() => clearTimeout(timer));
</script>

<template>
  <button
    type="button"
    class="copy-btn"
    :class="{ done: state === 'copied' }"
    aria-label="Copy command"
    @click="copy"
  >
    <svg v-if="state === 'copied'" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
    <svg v-else viewBox="0 0 24 24" aria-hidden="true">
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15V6a2 2 0 0 1 2-2h8" />
    </svg>
    <span class="copy-msg" aria-live="polite">{{
      state === "copied" ? "Copied" : state === "select" ? "Select and copy" : ""
    }}</span>
  </button>
</template>

<style scoped>
.copy-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  vertical-align: middle;
  min-width: 1.75rem;
  height: 1.75rem;
  padding: 0 0.3rem;
  justify-content: center;
  background: none;
  border: 1px solid transparent;
  border-radius: var(--r);
  color: var(--text3, var(--text2));
  cursor: pointer;
  font-family: var(--sans);
  font-size: var(--t-xs);
}
.copy-btn:hover,
.copy-btn:focus-visible {
  color: var(--text);
  border-color: var(--border);
}
.copy-btn.done {
  color: var(--ok, var(--text));
}
.copy-btn svg {
  width: 15px;
  height: 15px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.75;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.copy-msg:empty {
  display: none;
}
</style>
