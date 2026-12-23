// The fabric of one remote: the static switch tree (loaded through the backend, cached there),
// an index over it, the polled node states, and one node selection. The index, the state arrays
// and the selection are big and mutable, so they are held with `markRaw` and never made
// deep-reactive; views watch `version`, which bumps whenever one of them changes.

import { defineStore } from "pinia";
import { markRaw, ref, shallowRef } from "vue";
import { api, ApiError } from "@/api/client";
import type { FabricAnswer, FabricStateAnswer } from "@/api/types";
import {
  applyStates,
  buildFabricIndex,
  type AppliedStates,
  type FabricIndex,
} from "@/lib/fabricIndex";
import { NodeSelection } from "@/lib/selection";

/** How often the node states are polled while a view uses them. */
export const POLL_INTERVAL_MS = 45_000;

export type FabricStatus = "idle" | "loading" | "ready" | "unavailable" | "error";

function msg(e: unknown): string {
  return e instanceof ApiError
    ? e.message
    : "Something went wrong in the dashboard. Reload the page and try again.";
}

function tabHidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

export const useFabricStore = defineStore("fabric", () => {
  const remote = ref<string | null>(null);
  const status = ref<FabricStatus>("idle");
  const error = ref<string | null>(null);
  // The backend's note: why there is no fabric, or that this is a saved copy.
  const note = ref<string | null>(null);
  const fromCache = ref(false);
  const cachedAt = ref<string | null>(null);
  const stateTakenAt = ref<string | null>(null);
  const stateNote = ref<string | null>(null);
  const stateError = ref<string | null>(null);
  // "hidden" when the site hides node details from users (Slurm PrivateData=nodes); else null.
  const nodeFacts = ref<string | null>(null);
  // True when only some nodes have a state: the others are unknown, not idle.
  const statePartial = ref(false);
  // Bumps when the index, the states or the selection change.
  const version = ref(0);

  const answer = shallowRef<FabricAnswer | null>(null);
  const index = shallowRef<FabricIndex | null>(null);
  const selection = shallowRef<NodeSelection | null>(null);
  const states = shallowRef<AppliedStates | null>(null);

  function bump() {
    version.value += 1;
  }

  /** Call after changing `selection`: the bitset is not reactive, `version` is. */
  function selectionChanged() {
    bump();
  }

  // Plain variables, not state: nothing renders from them.
  // Counts calls to `load`, so an answer that arrives after a newer call is dropped.
  let loadSerial = 0;
  // A state answer that arrived before the index of its remote existed.
  let pending: { remote: string; answer: FabricStateAnswer } | null = null;
  let pollRemote: string | null = null;
  // Counts starts and stops, so the answer of a poll that was stopped is dropped.
  let pollSerial = 0;
  let inFlight = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  // Loading the static fabric

  function clearData() {
    answer.value = null;
    index.value = null;
    selection.value = null;
    states.value = null;
    note.value = null;
    fromCache.value = false;
    cachedAt.value = null;
    stateTakenAt.value = null;
    stateNote.value = null;
    stateError.value = null;
    nodeFacts.value = null;
    statePartial.value = false;
    bump();
  }

  function applyAnswer(fresh: FabricAnswer) {
    const fabric = fresh.fabric;
    // The same fabric read again keeps the held answer: a new object would rebuild the map.
    const same =
      answer.value !== null &&
      fabric != null &&
      JSON.stringify(answer.value.fabric) === JSON.stringify(fabric);
    note.value = fresh.note ?? null;
    fromCache.value = fresh.from_cache;
    cachedAt.value = fresh.cached_at || null;
    nodeFacts.value = fresh.node_facts ?? null;
    if (fabric == null) {
      answer.value = null;
      index.value = null;
      selection.value = null;
      states.value = null;
      stateTakenAt.value = null;
      statePartial.value = false;
      status.value = "unavailable";
      bump();
      return;
    }
    if (!same) answer.value = markRaw(fresh);
    status.value = "ready";
    if (index.value !== null && index.value.hash === fabric.hash) return;
    const built = markRaw(buildFabricIndex(fabric));
    index.value = built;
    selection.value = markRaw(new NodeSelection(built.hosts.length));
    states.value = null;
    stateTakenAt.value = null;
    if (pending !== null && pending.remote === remote.value) {
      const waiting = pending.answer;
      pending = null;
      applyStateAnswer(waiting);
    }
    bump();
  }

  async function load(name: string, opts?: { refresh?: boolean }) {
    loadSerial += 1;
    const serial = loadSerial;
    if (remote.value !== name) {
      if (pollRemote !== null && pollRemote !== name) stopPolling();
      remote.value = name;
      clearData();
    }
    status.value = "loading";
    error.value = null;
    try {
      const fresh = await api.remotes.fabric(name, { refresh: opts?.refresh === true });
      if (serial !== loadSerial) return;
      applyAnswer(fresh);
    } catch (e) {
      if (serial !== loadSerial) return;
      status.value = "error";
      error.value = msg(e);
      answer.value = null;
      index.value = null;
      selection.value = null;
      states.value = null;
      bump();
    }
  }

  // Polling the node states

  function applyStateAnswer(fresh: FabricStateAnswer) {
    stateNote.value = fresh.note ?? null;
    stateTakenAt.value = fresh.taken_at ?? null;
    if (fresh.available === false || index.value === null) {
      states.value = null;
      statePartial.value = false;
    } else {
      statePartial.value = fresh.partial === true;
      states.value = markRaw(applyStates(index.value, fresh.states ?? {}));
    }
    bump();
  }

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
    }, POLL_INTERVAL_MS);
  }

  async function poll() {
    const name = pollRemote;
    if (name === null || inFlight || tabHidden()) return;
    clearTimer();
    inFlight = true;
    const serial = pollSerial;
    try {
      const fresh = await api.remotes.fabricState(name);
      if (serial !== pollSerial) return;
      stateError.value = null;
      if (index.value !== null && remote.value === name) {
        applyStateAnswer(fresh);
      } else {
        pending = { remote: name, answer: fresh };
      }
    } catch (e) {
      if (serial !== pollSerial) return;
      stateError.value = msg(e);
    } finally {
      if (serial === pollSerial) {
        inFlight = false;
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

  /** Fetch the states now and then every `POLL_INTERVAL_MS`, while the tab is visible. */
  function startPolling(name: string) {
    if (pollRemote === name) return;
    if (pollRemote !== null) stopPolling();
    pollRemote = name;
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }
    void poll();
  }

  function stopPolling() {
    if (pollRemote === null) return;
    pollRemote = null;
    pollSerial += 1;
    inFlight = false;
    pending = null;
    clearTimer();
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibility);
    }
  }

  return {
    remote,
    status,
    error,
    note,
    fromCache,
    cachedAt,
    stateTakenAt,
    stateNote,
    stateError,
    nodeFacts,
    statePartial,
    version,
    answer,
    index,
    selection,
    states,
    load,
    selectionChanged,
    startPolling,
    stopPolling,
  };
});
