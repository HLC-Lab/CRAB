<script setup lang="ts">
// "Sync now": runs `sbatchman sync` through the backend (POST /api/umbrella/sync, up to five
// minutes) and says what happened. It appears three times (top bar, Saved block, Configs "Saved"
// line); all three read one store, so they share the running state and the result. Two looks:
//   inline: a small button, the reason when it cannot run, then the result line and an Output
//           toggle on the same row (it spreads its parts into the row it sits in);
//   bar:    the top bar's icon + label button, the result in a short popover under it that opens
//           for a run started from this button.
// Disabled with the backend's reason: the whole text is the tooltip, the inline look also shows
// its first sentence.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { firstSentence } from "@/lib/sbatchman";
import { cleanSyncOutput } from "@/lib/umbrellaSync";
import { useUmbrellaSyncStore } from "@/stores/umbrellaSync";

const props = withDefaults(defineProps<{ variant?: "inline" | "bar" }>(), { variant: "inline" });

const store = useUmbrellaSyncStore();
const button = computed(() => store.button);
const summary = computed(() => store.summary);
// The raw tail is mostly rules and names the login host: show it cleaned (screenshots get shared).
const output = computed(() =>
  cleanSyncOutput(store.result?.output_tail ?? [], store.result?.blocks ?? []),
);

// The reason is shown as text only once the status is known: not while it is still loading.
const showWhy = computed(
  () =>
    button.value.disabled &&
    !store.running &&
    button.value.reason !== "" &&
    (store.status !== null || store.statusError !== ""),
);

const outputOpen = ref(false);
const outputEl = ref<HTMLElement | null>(null);
// The line that matters (`✓ <alias> done`) is the last one: open the panel scrolled to its end.
watch(outputOpen, (open) => {
  if (!open) return;
  void nextTick(() => {
    if (outputEl.value) outputEl.value.scrollTop = outputEl.value.scrollHeight;
  });
});
// A new run starts with the output closed.
watch(
  () => store.running,
  (now) => {
    if (now) outputOpen.value = false;
  },
);

// Bar look: the popover opens when a run started here finishes; it closes with Escape, a click
// elsewhere, or its Close button.
const root = ref<HTMLElement | null>(null);
const popOpen = ref(false);
let startedHere = false;
function start(): void {
  startedHere = props.variant === "bar";
  popOpen.value = false;
  void store.run();
}
watch(
  () => store.running,
  (now) => {
    if (!now && startedHere) {
      startedHere = false;
      popOpen.value = summary.value !== null;
    }
  },
);
function onDocClick(e: MouseEvent): void {
  if (popOpen.value && root.value && !root.value.contains(e.target as Node)) popOpen.value = false;
}
function onKey(e: KeyboardEvent): void {
  if (e.key === "Escape") popOpen.value = false;
}
onMounted(() => {
  document.addEventListener("click", onDocClick);
  document.addEventListener("keydown", onKey);
});
onBeforeUnmount(() => {
  document.removeEventListener("click", onDocClick);
  document.removeEventListener("keydown", onKey);
});

const barTitle = computed(() => button.value.reason || "Push the umbrella to the clusters");
</script>

<template>
  <div
    ref="root"
    class="sync"
    :class="props.variant"
    :title="props.variant === 'bar' ? barTitle : undefined"
  >
    <button
      type="button"
      class="btn"
      :class="{ sm: props.variant === 'inline' }"
      :disabled="button.disabled"
      :title="props.variant === 'inline' && button.reason ? button.reason : undefined"
      :aria-busy="store.running"
      @click="start"
    >
      <svg v-if="store.running" class="spin" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M21 12a9 9 0 1 1-6.2-8.55" />
      </svg>
      <svg v-else-if="props.variant === 'bar'" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M20 11a8 8 0 0 0-14-4.5L4 9" />
        <path d="M4 4v5h5" />
        <path d="M4 13a8 8 0 0 0 14 4.5L20 15" />
        <path d="M20 20v-5h-5" />
      </svg>
      {{ button.label }}
    </button>

    <template v-if="props.variant === 'inline'">
      <span v-if="showWhy" class="why" :title="button.reason">{{
        firstSentence(button.reason)
      }}</span>
      <span
        v-if="summary"
        class="result"
        :class="summary.ok ? 'ok' : 'bad'"
        role="status"
        aria-live="polite"
        >{{ summary.text }}</span
      >
      <button
        v-if="output.length"
        type="button"
        class="link"
        :aria-expanded="outputOpen"
        @click="outputOpen = !outputOpen"
      >
        Output
      </button>
      <pre v-if="outputOpen && output.length" ref="outputEl" class="output">{{
        output.join("\n")
      }}</pre>
    </template>

    <div v-else-if="popOpen && summary" class="pop" role="status">
      <p class="result" :class="summary.ok ? 'ok' : 'bad'">{{ summary.text }}</p>
      <div class="pop-actions">
        <button
          v-if="output.length"
          type="button"
          class="link"
          :aria-expanded="outputOpen"
          @click="outputOpen = !outputOpen"
        >
          Output
        </button>
        <button type="button" class="link" @click="popOpen = false">Close</button>
      </div>
      <pre v-if="outputOpen && output.length" ref="outputEl" class="output">{{
        output.join("\n")
      }}</pre>
    </div>
  </div>
</template>

<style scoped>
/* Inline: no box of its own, the button, text and output become items of the row it sits in. The
   row is a wrapping flex line, and the output takes a full row of it. */
.sync.inline {
  display: contents;
}
.sync.bar {
  position: relative;
  display: inline-block;
}
.btn {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  background: var(--bg2);
  border: 1px solid var(--border);
  color: var(--text);
  border-radius: var(--r);
  padding: 0.3rem 0.8rem;
  font-family: var(--sans);
  font-size: var(--t-md);
  white-space: nowrap;
  cursor: pointer;
}
.btn.sm {
  padding: 0.15rem 0.6rem;
  font-size: var(--t-sm);
}
.btn:hover:not(:disabled) {
  border-color: var(--accent);
}
.btn:disabled {
  opacity: 0.45;
  cursor: default;
}
.btn svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.75;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.spin {
  animation: sync-spin 0.9s linear infinite;
}
@keyframes sync-spin {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .spin {
    animation: none;
  }
}
.why {
  color: var(--text3);
  font-size: var(--t-sm);
  overflow-wrap: anywhere;
}
.result {
  font-size: var(--t-sm);
  overflow-wrap: anywhere;
}
.result.ok {
  color: var(--ok);
}
.result.bad {
  color: var(--danger);
}
.link {
  background: none;
  border: none;
  padding: 0;
  color: var(--text2);
  font-family: var(--sans);
  font-size: var(--t-sm);
  text-decoration: underline;
  cursor: pointer;
}
.link:hover {
  color: var(--text);
}
.output {
  flex-basis: 100%;
  max-height: 12rem;
  overflow: auto;
  margin: 0.2rem 0 0;
  padding: 0.5rem 0.7rem;
  background: var(--bg2);
  border: 1px solid var(--border);
  border-radius: var(--r);
  color: var(--text2);
  font-family: var(--mono);
  font-size: var(--t-sm);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
/* Hangs under the top bar button, small: the result and, on request, the output. */
.pop {
  position: absolute;
  top: calc(100% + 0.5rem);
  right: 0;
  z-index: 110;
  width: min(26rem, 90vw);
  padding: 0.6rem 0.8rem;
  background: var(--bg1);
  border: 1px solid var(--border2);
  border-radius: var(--r2);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}
.pop .result {
  margin: 0;
}
.pop-actions {
  display: flex;
  gap: 0.9rem;
}
.pop .output {
  margin: 0;
}
</style>
