// The machine's pulse for the fabric page's header: the answer of `/api/remotes/{name}/pulse` (the
// whole machine's running and waiting jobs, the scheduler's cycle, each partition's totals), read
// when the page opens, again every minute while the tab is visible, and on Refresh (which asks the
// cluster past the backend's 60 s cache). One request is in flight at a time; a failed poll keeps
// the last good answer and sets a note.

import { defineStore } from "pinia";
import { markRaw, ref, shallowRef } from "vue";
import { api, ApiError } from "@/api/client";
import type { PulseAnswer } from "@/api/types";

/** How often the pulse is read while the page shows it. */
export const PULSE_POLL_MS = 60_000;

function msg(e: unknown): string {
  return e instanceof ApiError
    ? e.message
    : "Something went wrong in the dashboard. Reload the page and try again.";
}

function tabHidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

export const usePulseStore = defineStore("pulse", () => {
  const remote = ref<string | null>(null);
  const answer = shallowRef<PulseAnswer | null>(null);
  const error = ref<string | null>(null);
  const loading = ref(false);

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
    }, PULSE_POLL_MS);
  }

  async function poll(refresh = false) {
    const name = pollRemote;
    if (name === null || inFlight || tabHidden()) return;
    clearTimer();
    inFlight = true;
    loading.value = true;
    const mine = serial;
    try {
      const fresh = await api.remotes.pulse(name, refresh ? { refresh: true } : undefined);
      if (mine !== serial) return;
      error.value = null;
      answer.value = markRaw(fresh);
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

  /** Read the pulse now and then every `PULSE_POLL_MS`, while the tab is visible. */
  function start(name: string) {
    if (pollRemote === name) return;
    if (pollRemote !== null) stop();
    pollRemote = name;
    if (remote.value !== name) {
      remote.value = name;
      answer.value = null;
      error.value = null;
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }
    void poll();
  }

  /** Read it again now, past the backend's cache (the page's Refresh). */
  async function refresh() {
    if (pollRemote === null) return;
    await poll(true);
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

  return { remote, answer, error, loading, start, refresh, stop };
});
