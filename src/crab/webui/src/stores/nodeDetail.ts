// Node detail for the fabric view's node drawer: one entry per remote and host, cached for the
// life of the page, one request in flight per entry. A node's answer is slow (it may read a
// probe over SSH) and does not change while you look at it, so it is fetched once and the
// "Refresh" button asks again.

import { defineStore } from "pinia";
import { reactive } from "vue";
import { api, ApiError } from "@/api/client";
import type { NodeDetailAnswer } from "@/api/types";

export type NodeDetailStatus = "idle" | "loading" | "ready" | "error";

export interface NodeDetailEntry {
  status: NodeDetailStatus;
  answer: NodeDetailAnswer | null;
  /** The last failure; kept next to an old answer when a refresh fails. */
  error: string | null;
  /** A refresh is running while the old answer stays on screen. */
  refreshing: boolean;
}

function msg(e: unknown): string {
  return e instanceof ApiError
    ? e.message
    : "Something went wrong in the dashboard. Reload the page and try again.";
}

function keyOf(remote: string, host: string): string {
  return `${remote}\u0000${host}`;
}

const IDLE: NodeDetailEntry = Object.freeze({
  status: "idle",
  answer: null,
  error: null,
  refreshing: false,
}) as NodeDetailEntry;

export const useNodeDetailStore = defineStore("nodeDetail", () => {
  const entries = reactive<Record<string, NodeDetailEntry>>({});
  // Plain map, not state: nothing renders from it.
  const inFlight = new Map<string, Promise<void>>();

  /** The entry of a node; an idle one when it was never loaded. */
  function entry(remote: string, host: string): NodeDetailEntry {
    return entries[keyOf(remote, host)] ?? IDLE;
  }

  async function fetchInto(remote: string, host: string, refresh: boolean): Promise<void> {
    const key = keyOf(remote, host);
    const existing = entries[key];
    if (existing === undefined) {
      entries[key] = { status: "loading", answer: null, error: null, refreshing: false };
    } else if (refresh) {
      existing.refreshing = true;
    } else {
      existing.status = "loading";
    }
    try {
      const answer = await api.remotes.fabricNode(remote, host);
      const e = entries[key];
      e.answer = answer;
      e.status = "ready";
      e.error = null;
      e.refreshing = false;
    } catch (err) {
      const e = entries[key];
      e.error = msg(err);
      e.refreshing = false;
      e.status = e.answer !== null ? "ready" : "error";
    }
  }

  function start(remote: string, host: string, refresh: boolean): Promise<void> {
    const key = keyOf(remote, host);
    const running = inFlight.get(key);
    if (running !== undefined) return running;
    const p = fetchInto(remote, host, refresh).finally(() => inFlight.delete(key));
    inFlight.set(key, p);
    return p;
  }

  /** Load a node unless it is cached or already on its way. */
  function load(remote: string, host: string): Promise<void> {
    const cur = entries[keyOf(remote, host)];
    if (cur !== undefined && cur.status === "ready") return Promise.resolve();
    return start(remote, host, false);
  }

  /** Ask the backend again, keeping the old answer on screen until the new one arrives. */
  function refresh(remote: string, host: string): Promise<void> {
    return start(remote, host, true);
  }

  // `entries` is returned so pinia can hydrate it (the server-rendered view test seeds it).
  return { entries, entry, load, refresh };
});
