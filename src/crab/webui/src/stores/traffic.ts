// The measured traffic of one remote for the fabric view's Traffic mode: the answer of `crab traffic`
// (NIC rates of the user's own jobs, admin link loads), polled while the mode is open and the tab is
// visible. A measurement runs `srun` steps on the cluster and can take a minute, so one request is
// in flight at a time and the next one is scheduled only once the last has finished. A failed poll
// keeps the last good answer and sets a note.

import { defineStore } from "pinia";
import { ref, markRaw, shallowRef } from "vue";
import { api, ApiError } from "@/api/client";
import type { TrafficAnswer } from "@/api/types";

/** How long after one measurement finished the next one starts. */
export const TRAFFIC_POLL_MS = 20_000;

function msg(e: unknown): string {
  return e instanceof ApiError
    ? e.message
    : "Something went wrong in the dashboard. Reload the page and try again.";
}

function tabHidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

export const useTrafficStore = defineStore("traffic", () => {
  const remote = ref<string | null>(null);
  const answer = shallowRef<TrafficAnswer | null>(null);
  const error = ref<string | null>(null);
  const loading = ref(false);
  // Bumps whenever the answer is replaced, for views that watch it.
  const version = ref(0);

  // Plain variables, not state: nothing renders from them.
  let pollRemote: string | null = null;
  // Counts starts and stops, so the answer of a poll that was stopped is dropped.
  let serial = 0;
  let inFlight = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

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
    }, TRAFFIC_POLL_MS);
  }

  async function poll() {
    const name = pollRemote;
    if (name === null || inFlight || tabHidden()) return;
    clearTimer();
    inFlight = true;
    loading.value = true;
    const mine = serial;
    try {
      const fresh = await api.remotes.traffic(name);
      if (mine !== serial) return;
      error.value = null;
      answer.value = markRaw(fresh);
      version.value += 1;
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

  /** Measure now and then again `TRAFFIC_POLL_MS` after each answer, while the tab is visible. */
  function start(name: string) {
    if (pollRemote === name) return;
    if (pollRemote !== null) stop();
    pollRemote = name;
    // The same remote again (the mode was left and re-entered) keeps its last answer.
    if (remote.value !== name) {
      remote.value = name;
      answer.value = null;
      error.value = null;
      version.value += 1;
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }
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

  return { remote, answer, error, loading, version, start, stop };
});
