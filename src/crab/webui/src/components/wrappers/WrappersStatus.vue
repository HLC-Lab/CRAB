<script setup lang="ts">
// The one status line on top of the Wrappers page: this laptop's crab-wrappers commit, how it
// compares with GitHub, a Pull (or Clone) button when that makes sense, when GitHub was last
// asked with a Check again link, and the New wrapper button. A pull's progress, result or error
// shows under the line.
import { computed } from "vue";
import type { PullResult, WrapperTarget } from "@/api/types";
import ModifiedFiles from "@/components/wrappers/ModifiedFiles.vue";
import NewWrapperPopover from "@/components/wrappers/NewWrapperPopover.vue";
import ProgressLine from "@/components/ProgressLine.vue";
import { drift, driftLines, relativeTime, shortSha } from "@/lib/wrappers";
import { useProgressStore } from "@/stores/progress";
import { useWrappersStore } from "@/stores/wrappers";

const props = defineProps<{
  target: WrapperTarget;
  /** When the status was last loaded (ms since the epoch), null before the first load. */
  checkedAt: number | null;
  /** The current time in ms; the view ticks it so "5 min ago" stays right. */
  now: number;
}>();
const emit = defineEmits<{ check: [] }>();

const store = useWrappersStore();
const progress = useProgressStore();

const status = computed(() => store.statuses[props.target.id]);
const checking = computed(() => !!store.statusLoading[props.target.id]);
const hasNote = computed(
  () =>
    !!(
      store.pulling[props.target.id] ||
      store.lastPull[props.target.id] ||
      store.pullError[props.target.id]
    ),
);

/** The pull's error: its message, then the reason the cluster or git gave. */
const pullError = computed(() => {
  const e = store.pullError[props.target.id];
  if (!e) return "";
  return e.detail ? `${e.message}\n${e.detail}` : e.message;
});

function pullNote(r: PullResult): string {
  if (r.action === "updated") return `Pulled ${shortSha(r.old)} to ${shortSha(r.new)}`;
  if (r.action === "cloned") return `Cloned at ${shortSha(r.new)}`;
  if (r.action === "up to date") return "Already up to date";
  return r.detail ?? "Nothing to pull";
}
</script>

<template>
  <div class="status" data-testid="wrappers-status">
    <div class="line">
      <template v-if="!status">
        <span v-if="store.statusError[target.id]" class="error" role="alert">{{
          store.statusError[target.id]!.message
        }}</span>
        <span v-else class="muted">Checking…</span>
      </template>

      <template v-else>
        <span class="clone" :title="status.dir ?? ''">
          crab-wrappers
          <code v-if="status.commit" class="sha">{{ shortSha(status.commit) }}</code>
          <span v-if="status.subject">“{{ status.subject }}”</span>
        </span>
        <span
          v-for="text in driftLines(status)"
          :key="text"
          :class="`tone-${drift(status).tone}`"
          >{{ text }}</span
        >
        <button
          v-if="drift(status).canPull"
          class="btn warn-btn"
          :disabled="store.pulling[target.id]"
          @click="store.pull(target.id)"
        >
          {{ store.pulling[target.id] ? "Pulling…" : drift(status).pullLabel }}
        </button>
        <template v-else-if="status.modified.length && status.state === 'behind'">
          <button class="btn" disabled>Pull</button>
          <span class="muted">commit, stash or move the edits first</span>
        </template>
      </template>

      <span class="spacer"></span>
      <span v-if="checkedAt === null" class="muted">Checking GitHub…</span>
      <template v-else>
        <span class="muted">checked {{ relativeTime(now - checkedAt) }}</span>
        <button class="link" :disabled="checking" @click="emit('check')">
          {{ checking ? "Checking…" : "Check again" }}
        </button>
      </template>
      <NewWrapperPopover />
    </div>

    <ModifiedFiles v-if="status" :files="status.modified" />

    <div v-if="hasNote" class="note">
      <template v-if="store.pulling[target.id]">
        <span v-if="!progress.current[target.id]?.stages.length" class="muted"
          >Pulling on {{ target.label }}…</span
        >
        <ProgressLine :cluster="target.id" />
      </template>
      <span v-else-if="pullError" class="error" role="alert">{{ pullError }}</span>
      <span v-else-if="store.lastPull[target.id]" class="muted">{{
        pullNote(store.lastPull[target.id])
      }}</span>
    </div>
  </div>
</template>

<style scoped>
.status {
  padding-bottom: 0.75rem;
  border-bottom: 1px solid var(--border);
  margin-bottom: 1rem;
  color: var(--text2);
}
.line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.4rem 1rem;
}
.spacer {
  flex: 1;
}
.sha {
  font-family: var(--mono);
  color: var(--text);
  margin: 0 0.25rem;
}
.muted {
  color: var(--text3);
}
.tone-ok {
  color: var(--text2);
}
.tone-warn {
  color: var(--warn);
}
.tone-muted {
  color: var(--text3);
}
.error {
  color: var(--danger);
  white-space: pre-line;
}
.note {
  margin-top: 0.4rem;
}
.btn {
  display: inline-block;
  border: 1px solid var(--border);
  background: var(--bg2);
  color: var(--text);
  border-radius: var(--r);
  padding: 0.3rem 0.8rem;
  cursor: pointer;
  font-family: var(--mono);
  font-size: inherit;
  white-space: nowrap;
}
.btn:hover:not(:disabled) {
  border-color: var(--border2);
}
.btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.btn.warn-btn {
  background: var(--warn);
  border-color: var(--warn);
  color: #1a1a1a;
}
.link {
  background: none;
  border: 0;
  padding: 0;
  color: var(--text2);
  text-decoration: underline;
  text-underline-offset: 3px;
  text-decoration-color: var(--border2);
  cursor: pointer;
  font-family: inherit;
  font-size: inherit;
}
.link:hover:not(:disabled) {
  color: var(--text);
}
.link:disabled {
  cursor: default;
}
</style>
