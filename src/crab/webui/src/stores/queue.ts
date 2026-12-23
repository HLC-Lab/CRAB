// The queue of one remote for the fabric view's Jobs mode: the running and pending jobs, polled
// while a view uses them and the tab is visible, and turned into the job model over the fabric's
// index. One request is in flight at a time; a failed poll keeps the last good answer and sets a
// note. The model is big and mutable, so it is held with `markRaw` and views watch `version`.

import { defineStore } from "pinia";
import { computed, markRaw, ref, shallowRef, watch } from "vue";
import { api, ApiError } from "@/api/client";
import type { QueueAnswer } from "@/api/types";
import { buildJobModel, visibilityNote, type Assignments, type JobModel } from "@/lib/jobOverlay";
import { mergeQueue, takenAt, type HeldQueue } from "@/lib/queueDelta";
import { useFabricStore } from "@/stores/fabric";

/** How often the queue is polled while a view uses it. */
export const QUEUE_POLL_MS = 30_000;

function msg(e: unknown): string {
  return e instanceof ApiError
    ? e.message
    : "Something went wrong in the dashboard. Reload the page and try again.";
}

function tabHidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

export const useQueueStore = defineStore("queue", () => {
  const fabric = useFabricStore();
  const remote = ref<string | null>(null);
  const answer = shallowRef<QueueAnswer | null>(null);
  const model = shallowRef<JobModel | null>(null);
  const error = ref<string | null>(null);
  const loading = ref(false);
  // Bumps whenever the model is replaced, for views that watch it.
  const version = ref(0);
  // The cluster's time of the last answer (epoch ms): run times are read against it, and it moves
  // on a poll that changed no job, when the model stays.
  const readAt = ref(0);

  /** Set when the site hides other users' jobs: the rail says so. */
  const banner = computed(() => visibilityNote(answer.value));
  /** Why there is no queue (a local preset, no `squeue`), or null. */
  const unavailable = computed(() =>
    answer.value !== null && answer.value.available === false
      ? (answer.value.note ?? "This cluster has no queue to show.")
      : null,
  );

  // Plain variables, not state: nothing renders from them.
  let pollRemote: string | null = null;
  // Counts starts and stops, so the answer of a poll that was stopped is dropped.
  let serial = 0;
  let inFlight = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  // Whether the poll asks for the live usage of your own running jobs (`usage=true`).
  let usage = false;
  // The colours of the last model, so a job keeps its colour from poll to poll.
  let assignments: Assignments | undefined;
  // The queue by job id, which the next poll may answer with its differences only.
  let held: HeldQueue | null = null;

  function rebuild() {
    const index = fabric.index;
    const fresh = answer.value;
    if (index === null || fresh === null || fresh.available === false) {
      model.value = null;
    } else {
      const built = markRaw(buildJobModel(index, fresh, assignments));
      assignments = built.assignments;
      model.value = built;
    }
    version.value += 1;
  }

  // The index changes when another fabric loads: the same answer maps onto new nodes.
  watch(() => fabric.index, rebuild);

  function clearTimer() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  function scheduleNext() {
    clearTimer();
    if (pollRemote === null || tabHidden()) return;
    timer = setTimeout(() => {
      timer = null;
      void poll();
    }, QUEUE_POLL_MS);
  }

  function ask(name: string, since: string | null) {
    const opts = { ...(usage ? { usage: true } : {}), ...(since === null ? {} : { since }) };
    return Object.keys(opts).length > 0
      ? api.remotes.queue(name, opts)
      : api.remotes.queue(name);
  }

  async function poll() {
    const name = pollRemote;
    if (name === null || inFlight || tabHidden()) return;
    clearTimer();
    inFlight = true;
    loading.value = true;
    const mine = serial;
    try {
      let merged = mergeQueue(held, answer.value, await ask(name, held?.rev ?? null));
      if (mine !== serial) return;
      // A difference that does not fit what is held: read the whole queue.
      merged ??= mergeQueue(null, null, await ask(name, null));
      if (mine !== serial || merged === null) return;
      error.value = null;
      held = merged.held;
      readAt.value = takenAt(merged.answer);
      const kept = answer.value;
      answer.value = markRaw(merged.answer);
      if (merged.changed || model.value === null || kept?.visibility !== merged.answer.visibility) {
        rebuild();
      }
    } catch (e) {
      if (mine !== serial) return;
      error.value = msg(e);
    } finally {
      if (mine === serial) {
        inFlight = false;
        loading.value = false;
        scheduleNext();
      }
    }
  }

  function onVisibility() {
    if (pollRemote === null) return;
    if (tabHidden()) {
      clearTimer();
    } else if (!inFlight) {
      void poll();
    }
  }

  /**
   * Fetch the queue now and then every `QUEUE_POLL_MS`, while the tab is visible. `usage` adds the
   * live CPU, memory and energy of your own running jobs to each answer.
   */
  function start(name: string, opts?: { usage?: boolean }) {
    if (pollRemote === name) return;
    if (pollRemote !== null) stop();
    pollRemote = name;
    usage = opts?.usage === true;
    // The same remote again (the rail was closed and opened) keeps its last answer and colours.
    if (remote.value !== name) {
      remote.value = name;
      answer.value = null;
      assignments = undefined;
      held = null;
      readAt.value = 0;
      error.value = null;
      rebuild();
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }
    void poll();
  }

  /** Turn the usage on or off while polling; a change polls at once, the same value does nothing. */
  function wantUsage(on: boolean) {
    if (usage === on) return;
    usage = on;
    if (pollRemote === null) return;
    // The answer on its way was asked for the old way: drop it and ask again.
    serial += 1;
    inFlight = false;
    clearTimer();
    void poll();
  }

  function stop() {
    if (pollRemote === null) return;
    pollRemote = null;
    serial += 1;
    inFlight = false;
    loading.value = false;
    clearTimer();
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibility);
    }
  }

  /** Read the queue again now, when a view is polling it. */
  function refresh() {
    void poll();
  }

  return {
    remote,
    answer,
    model,
    error,
    loading,
    version,
    readAt,
    banner,
    unavailable,
    start,
    refresh,
    wantUsage,
    stop,
  };
});
