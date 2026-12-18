/**
 * The fabric store: loading a remote's fabric, the index and selection built from it, and the
 * node-state poll that runs only while a view uses it and the tab is visible.
 * Mocks the API client (the I/O boundary), fake timers drive the poll, and a tiny fake
 * `document` stands in for the tab's visibility (the unit environment has no DOM).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api/client", () => ({
  api: { remotes: { fabric: vi.fn(), fabricState: vi.fn() } },
  ApiError: class ApiError extends Error {
    code: string;
    detail?: string;
    status: number;
    constructor(env: { code: string; message: string; detail?: string }, status: number) {
      super(env.message);
      this.code = env.code;
      this.detail = env.detail;
      this.status = status;
    }
  },
}));

import { api, ApiError } from "@/api/client";
import type { FabricAnswer, FabricStateAnswer } from "@/api/types";
import { BUCKET_COUNT, STATE_ORDER } from "@/lib/fabricIndex";
import { POLL_INTERVAL_MS, useFabricStore } from "@/stores/fabric";

function fixture(name: string): FabricAnswer {
  const url = new URL(`./../fixtures/fabric/${name}`, import.meta.url);
  const raw = JSON.parse(readFileSync(fileURLToPath(url), "utf8"));
  return { ...raw, cached_at: "2026-01-01T00:00:00Z", from_cache: false };
}

const LAB = fixture("lab4.json");
const CELLS = fixture("cells23.json");

function withHash(answer: FabricAnswer, hash: string): FabricAnswer {
  return { ...answer, fabric: { ...answer.fabric!, hash } };
}

function stateAnswer(states: Record<string, string>): FabricStateAnswer {
  return { schema: 2, fabric_version: 1, states, taken_at: "2026-01-01T00:00:30Z" };
}

class FakeDocument {
  visibilityState: "visible" | "hidden" = "visible";
  private listeners = new Map<string, Set<() => void>>();
  addEventListener(type: string, fn: () => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: () => void) {
    this.listeners.get(type)?.delete(fn);
  }
  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
  show(state: "visible" | "hidden") {
    this.visibilityState = state;
    for (const fn of [...(this.listeners.get("visibilitychange") ?? [])]) fn();
  }
}

const fabricMock = vi.mocked(api.remotes.fabric);
const stateMock = vi.mocked(api.remotes.fabricState);
let doc: FakeDocument;

async function flush() {
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.useFakeTimers();
  doc = new FakeDocument();
  vi.stubGlobal("document", doc);
  fabricMock.mockReset();
  stateMock.mockReset();
  fabricMock.mockResolvedValue(LAB);
  stateMock.mockResolvedValue(stateAnswer({ idle: "lab[01-02]", down: "lab03" }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("load", () => {
  it("sets the fabric, the index and a selection of the right size", async () => {
    const store = useFabricStore();
    await store.load("c1");
    expect(fabricMock).toHaveBeenCalledWith("c1", { refresh: false });
    expect(store.remote).toBe("c1");
    expect(store.status).toBe("ready");
    expect(store.error).toBeNull();
    expect(store.answer?.fabric?.hash).toBe(LAB.fabric!.hash);
    expect(store.index?.hosts).toEqual(["lab01", "lab02", "lab03", "lab04"]);
    expect(store.selection?.size).toBe(4);
    expect(store.selection?.count()).toBe(0);
  });

  it("builds the index of a real cluster fabric", async () => {
    fabricMock.mockResolvedValue(CELLS);
    const store = useFabricStore();
    await store.load("c1");
    expect(store.index?.hosts).toHaveLength(4248);
    expect(store.selection?.size).toBe(4248);
  });

  it("exposes the note, where the copy came from and when", async () => {
    fabricMock.mockResolvedValue({
      ...LAB,
      note: "Showing the copy saved on 2026-01-01.",
      from_cache: true,
    });
    const store = useFabricStore();
    await store.load("c1");
    expect(store.note).toBe("Showing the copy saved on 2026-01-01.");
    expect(store.fromCache).toBe(true);
    expect(store.cachedAt).toBe("2026-01-01T00:00:00Z");
  });

  it("passes the refresh flag to the client", async () => {
    const store = useFabricStore();
    await store.load("c1", { refresh: true });
    expect(fabricMock).toHaveBeenCalledWith("c1", { refresh: true });
  });

  it("is loading while the request runs", async () => {
    let resolve!: (answer: FabricAnswer) => void;
    fabricMock.mockReturnValue(new Promise((r) => (resolve = r)));
    const store = useFabricStore();
    const loading = store.load("c1");
    expect(store.status).toBe("loading");
    resolve(LAB);
    await loading;
    expect(store.status).toBe("ready");
  });

  it("keeps the index and the selection when the hash is unchanged", async () => {
    const store = useFabricStore();
    await store.load("c1");
    const index = store.index;
    const selection = store.selection!;
    selection.add([1, 2]);
    store.selectionChanged();
    fabricMock.mockResolvedValue({ ...LAB, cached_at: "2026-01-02T00:00:00Z", from_cache: false });
    await store.load("c1", { refresh: true });
    expect(store.index).toBe(index);
    expect(store.selection).toBe(selection);
    expect(store.selection?.indices()).toEqual([1, 2]);
    expect(store.cachedAt).toBe("2026-01-02T00:00:00Z");
  });

  it("rebuilds the index and resets the selection when the hash changes", async () => {
    const store = useFabricStore();
    await store.load("c1");
    const index = store.index;
    const selection = store.selection!;
    selection.add([1, 2]);
    fabricMock.mockResolvedValue(withHash(LAB, "other-hash"));
    await store.load("c1", { refresh: true });
    expect(store.index).not.toBe(index);
    expect(store.index?.hash).toBe("other-hash");
    expect(store.selection).not.toBe(selection);
    expect(store.selection?.count()).toBe(0);
  });

  it("drops everything of the old remote when another remote loads", async () => {
    const store = useFabricStore();
    await store.load("c1");
    store.selection!.add([0]);
    fabricMock.mockResolvedValue(CELLS);
    await store.load("c2");
    expect(store.remote).toBe("c2");
    expect(store.index?.hosts).toHaveLength(4248);
    expect(store.selection?.count()).toBe(0);
  });

  it("ignores a late answer for a remote that is no longer the current one", async () => {
    let resolveSlow!: (answer: FabricAnswer) => void;
    fabricMock.mockReturnValueOnce(new Promise((r) => (resolveSlow = r)));
    const store = useFabricStore();
    const slow = store.load("c1");
    fabricMock.mockResolvedValueOnce(CELLS);
    await store.load("c2");
    resolveSlow(LAB);
    await slow;
    expect(store.remote).toBe("c2");
    expect(store.index?.hosts).toHaveLength(4248);
  });

  it("bumps the version when the index changes, not when the hash is unchanged", async () => {
    const store = useFabricStore();
    const v0 = store.version;
    await store.load("c1");
    const v1 = store.version;
    expect(v1).toBeGreaterThan(v0);
    await store.load("c1");
    expect(store.version).toBe(v1);
    store.selectionChanged();
    expect(store.version).toBe(v1 + 1);
  });

  it("takes available false without a fabric as an unavailable note, not an error", async () => {
    fabricMock.mockResolvedValue({
      schema: 2,
      fabric: null,
      available: false,
      note: "This cluster has no node fabric.",
      cached_at: "",
      from_cache: false,
    });
    const store = useFabricStore();
    await store.load("c1");
    expect(store.status).toBe("unavailable");
    expect(store.note).toBe("This cluster has no node fabric.");
    expect(store.error).toBeNull();
    expect(store.index).toBeNull();
    expect(store.selection).toBeNull();
  });

  it("turns an ApiError into the error state with its message", async () => {
    fabricMock.mockRejectedValue(
      new ApiError({ code: "not_connected", message: "Connect the cluster first." }, 409),
    );
    const store = useFabricStore();
    await store.load("c1");
    expect(store.status).toBe("error");
    expect(store.error).toBe("Connect the cluster first.");
    expect(store.index).toBeNull();
  });

  it("turns any other failure into a plain message", async () => {
    fabricMock.mockRejectedValue(new TypeError("boom"));
    const store = useFabricStore();
    await store.load("c1");
    expect(store.status).toBe("error");
    expect(store.error).toMatch(/Reload the page/);
  });
});

describe("polling the node states", () => {
  it("fetches at once, then every 45 s, and stops on stopPolling", async () => {
    expect(POLL_INTERVAL_MS).toBe(45_000);
    const store = useFabricStore();
    await store.load("c1");
    store.startPolling("c1");
    await flush();
    expect(stateMock).toHaveBeenCalledTimes(1);
    expect(stateMock).toHaveBeenCalledWith("c1");
    await vi.advanceTimersByTimeAsync(44_999);
    expect(stateMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(stateMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(45_000);
    expect(stateMock).toHaveBeenCalledTimes(3);
    store.stopPolling();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(stateMock).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("applies the states to the index and keeps them raw", async () => {
    const store = useFabricStore();
    await store.load("c1");
    store.startPolling("c1");
    await flush();
    const idle = STATE_ORDER.indexOf("idle");
    const down = STATE_ORDER.indexOf("down");
    expect(Array.from(store.states!.codes)).toEqual([idle, idle, down, 8]);
    expect(store.states!.counts[0 * BUCKET_COUNT + idle]).toBe(2);
    expect(store.stateTakenAt).toBe("2026-01-01T00:00:30Z");
    expect(store.stateError).toBeNull();
    store.stopPolling();
  });

  it("bumps the version when states arrive", async () => {
    const store = useFabricStore();
    await store.load("c1");
    const before = store.version;
    store.startPolling("c1");
    await flush();
    expect(store.version).toBeGreaterThan(before);
    store.stopPolling();
  });

  it("applies states that arrive before the fabric has loaded", async () => {
    const store = useFabricStore();
    store.startPolling("c1");
    await flush();
    expect(store.states).toBeNull();
    await store.load("c1");
    expect(store.states).not.toBeNull();
    expect(store.states!.codes).toHaveLength(4);
    store.stopPolling();
  });

  it("keeps the last states and the poll going after a failed fetch", async () => {
    const store = useFabricStore();
    await store.load("c1");
    store.startPolling("c1");
    await flush();
    stateMock.mockRejectedValueOnce(
      new ApiError({ code: "ssh_failed", message: "The cluster did not answer." }, 502),
    );
    await vi.advanceTimersByTimeAsync(45_000);
    expect(store.stateError).toBe("The cluster did not answer.");
    expect(store.states).not.toBeNull();
    expect(store.status).toBe("ready");
    await vi.advanceTimersByTimeAsync(45_000);
    expect(stateMock).toHaveBeenCalledTimes(3);
    expect(store.stateError).toBeNull();
    store.stopPolling();
  });

  it("shows an unavailable state answer as a note and applies nothing", async () => {
    stateMock.mockResolvedValue({
      schema: 2,
      fabric_version: 1,
      states: {},
      available: false,
      note: "A local preset has no node state.",
      taken_at: "2026-01-01T00:00:00Z",
    });
    const store = useFabricStore();
    await store.load("c1");
    store.startPolling("c1");
    await flush();
    expect(store.stateNote).toBe("A local preset has no node state.");
    expect(store.states).toBeNull();
    store.stopPolling();
  });

  it("pauses while the tab is hidden and resumes when it is visible", async () => {
    const store = useFabricStore();
    await store.load("c1");
    store.startPolling("c1");
    await flush();
    expect(stateMock).toHaveBeenCalledTimes(1);
    doc.show("hidden");
    await vi.advanceTimersByTimeAsync(300_000);
    expect(stateMock).toHaveBeenCalledTimes(1);
    doc.show("visible");
    await flush();
    expect(stateMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(45_000);
    expect(stateMock).toHaveBeenCalledTimes(3);
    store.stopPolling();
  });

  it("does not fetch at once when it starts on a hidden tab, and does when it shows", async () => {
    doc.visibilityState = "hidden";
    const store = useFabricStore();
    await store.load("c1");
    store.startPolling("c1");
    await vi.advanceTimersByTimeAsync(100_000);
    expect(stateMock).not.toHaveBeenCalled();
    doc.show("visible");
    await flush();
    expect(stateMock).toHaveBeenCalledTimes(1);
    store.stopPolling();
  });

  it("adds the visibility listener on start and removes it on stop", async () => {
    const store = useFabricStore();
    await store.load("c1");
    expect(doc.listenerCount("visibilitychange")).toBe(0);
    store.startPolling("c1");
    expect(doc.listenerCount("visibilitychange")).toBe(1);
    store.startPolling("c1");
    expect(doc.listenerCount("visibilitychange")).toBe(1);
    store.stopPolling();
    expect(doc.listenerCount("visibilitychange")).toBe(0);
  });

  it("never starts a poll while one is in flight", async () => {
    let resolve!: (answer: FabricStateAnswer) => void;
    stateMock.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const store = useFabricStore();
    await store.load("c1");
    store.startPolling("c1");
    await flush();
    expect(stateMock).toHaveBeenCalledTimes(1);
    store.startPolling("c1");
    doc.show("hidden");
    doc.show("visible");
    await vi.advanceTimersByTimeAsync(200_000);
    expect(stateMock).toHaveBeenCalledTimes(1);
    resolve(stateAnswer({ idle: "lab[01-04]" }));
    await flush();
    await vi.advanceTimersByTimeAsync(45_000);
    expect(stateMock).toHaveBeenCalledTimes(2);
    store.stopPolling();
  });

  it("stops the old remote's poll when another remote starts", async () => {
    const store = useFabricStore();
    await store.load("c1");
    store.startPolling("c1");
    await flush();
    store.startPolling("c2");
    await flush();
    expect(stateMock.mock.calls.map((c) => c[0])).toEqual(["c1", "c2"]);
    await vi.advanceTimersByTimeAsync(45_000);
    expect(stateMock.mock.calls.map((c) => c[0])).toEqual(["c1", "c2", "c2"]);
    store.stopPolling();
  });

  it("drops the answer of a poll that was stopped while in flight", async () => {
    let resolve!: (answer: FabricStateAnswer) => void;
    stateMock.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const store = useFabricStore();
    await store.load("c1");
    store.startPolling("c1");
    await flush();
    store.stopPolling();
    resolve(stateAnswer({ idle: "lab[01-04]" }));
    await flush();
    expect(store.states).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("drops the states when the fabric of the remote changes", async () => {
    const store = useFabricStore();
    await store.load("c1");
    store.startPolling("c1");
    await flush();
    expect(store.states).not.toBeNull();
    store.stopPolling();
    fabricMock.mockResolvedValue(withHash(LAB, "newer"));
    await store.load("c1", { refresh: true });
    expect(store.states).toBeNull();
    expect(store.stateTakenAt).toBeNull();
  });
});
