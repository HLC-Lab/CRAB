/**
 * The traffic store: the measured traffic of a remote, polled while the Traffic mode is open and the
 * tab is visible, one request at a time. Mocks the API client, drives the poll with fake timers and
 * stands in a tiny fake `document` for the tab's visibility, as the queue store's spec does.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api/client", () => ({
  api: { remotes: { traffic: vi.fn() } },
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
import type { TrafficAnswer } from "@/api/types";
import { TRAFFIC_POLL_MS, useTrafficStore } from "@/stores/traffic";

const ANSWER = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("./../fixtures/fabric/cells23.traffic.json", import.meta.url)),
    "utf8",
  ),
) as TrafficAnswer;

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

const trafficMock = vi.mocked(api.remotes.traffic);
let doc: FakeDocument;

async function flush() {
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.useFakeTimers();
  doc = new FakeDocument();
  vi.stubGlobal("document", doc);
  trafficMock.mockReset();
  trafficMock.mockResolvedValue(ANSWER);
});

afterEach(() => {
  useTrafficStore().stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("polling", () => {
  it("asks for nothing until the Traffic mode starts it", async () => {
    const store = useTrafficStore();
    await vi.advanceTimersByTimeAsync(TRAFFIC_POLL_MS * 3);
    expect(trafficMock).not.toHaveBeenCalled();
    expect(store.answer).toBeNull();
  });

  it("measures at once on start and then every 20 seconds, and stops on stop", async () => {
    const store = useTrafficStore();
    store.start("c1");
    await flush();
    expect(trafficMock).toHaveBeenCalledTimes(1);
    expect(trafficMock).toHaveBeenCalledWith("c1");
    expect(TRAFFIC_POLL_MS).toBe(20_000);
    await vi.advanceTimersByTimeAsync(TRAFFIC_POLL_MS);
    expect(trafficMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(TRAFFIC_POLL_MS);
    expect(trafficMock).toHaveBeenCalledTimes(3);
    store.stop();
    await vi.advanceTimersByTimeAsync(TRAFFIC_POLL_MS * 3);
    expect(trafficMock).toHaveBeenCalledTimes(3);
  });

  it("keeps one request in flight and counts the 20 s from when the answer arrives", async () => {
    let release: (a: TrafficAnswer) => void = () => {};
    trafficMock.mockReturnValue(new Promise<TrafficAnswer>((r) => (release = r)));
    const store = useTrafficStore();
    store.start("c1");
    store.start("c1");
    // A slow measurement (a minute) is not asked again meanwhile.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(trafficMock).toHaveBeenCalledTimes(1);
    expect(store.loading).toBe(true);
    trafficMock.mockResolvedValue(ANSWER);
    release(ANSWER);
    await flush();
    expect(store.answer).not.toBeNull();
    expect(store.loading).toBe(false);
    await vi.advanceTimersByTimeAsync(TRAFFIC_POLL_MS - 1);
    expect(trafficMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(trafficMock).toHaveBeenCalledTimes(2);
  });

  it("pauses while the tab is hidden and measures again when it shows", async () => {
    const store = useTrafficStore();
    store.start("c1");
    await flush();
    doc.show("hidden");
    await vi.advanceTimersByTimeAsync(TRAFFIC_POLL_MS * 4);
    expect(trafficMock).toHaveBeenCalledTimes(1);
    doc.show("visible");
    await flush();
    expect(trafficMock).toHaveBeenCalledTimes(2);
  });

  it("does not start a measurement at all in a hidden tab", async () => {
    doc.visibilityState = "hidden";
    const store = useTrafficStore();
    store.start("c1");
    await vi.advanceTimersByTimeAsync(TRAFFIC_POLL_MS * 2);
    expect(trafficMock).not.toHaveBeenCalled();
  });

  it("adds the visibility listener on start and removes it on stop", () => {
    const store = useTrafficStore();
    expect(doc.listenerCount("visibilitychange")).toBe(0);
    store.start("c1");
    expect(doc.listenerCount("visibilitychange")).toBe(1);
    store.stop();
    expect(doc.listenerCount("visibilitychange")).toBe(0);
  });

  it("drops the answer of a poll that was stopped", async () => {
    let release: (a: TrafficAnswer) => void = () => {};
    trafficMock.mockReturnValue(new Promise<TrafficAnswer>((r) => (release = r)));
    const store = useTrafficStore();
    store.start("c1");
    store.stop();
    release(ANSWER);
    await flush();
    expect(store.answer).toBeNull();
    expect(store.loading).toBe(false);
  });
});

describe("the answer", () => {
  it("holds the payload and bumps the version", async () => {
    const store = useTrafficStore();
    const before = store.version;
    store.start("c1");
    await flush();
    expect(store.answer?.measured).toBe(true);
    expect(Object.keys(store.answer?.hosts ?? {})).toHaveLength(12);
    expect(store.version).toBeGreaterThan(before);
    expect(store.error).toBeNull();
  });

  it("keeps the last good answer when a measurement fails, and says so", async () => {
    const store = useTrafficStore();
    store.start("c1");
    await flush();
    trafficMock.mockRejectedValue(
      new ApiError({ code: "ssh_failed", message: "The cluster did not answer." }, 502),
    );
    await vi.advanceTimersByTimeAsync(TRAFFIC_POLL_MS);
    expect(store.error).toBe("The cluster did not answer.");
    expect(store.answer?.measured).toBe(true);
    trafficMock.mockResolvedValue(ANSWER);
    await vi.advanceTimersByTimeAsync(TRAFFIC_POLL_MS);
    expect(store.error).toBeNull();
  });

  it("keeps its answer when the mode is left and entered again for the same remote", async () => {
    const store = useTrafficStore();
    store.start("c1");
    await flush();
    store.stop();
    store.start("c1");
    expect(store.answer).not.toBeNull();
  });

  it("starts empty again for another remote", async () => {
    const store = useTrafficStore();
    store.start("c1");
    await flush();
    expect(store.answer).not.toBeNull();
    store.start("c2");
    expect(store.answer).toBeNull();
    await flush();
    expect(trafficMock).toHaveBeenLastCalledWith("c2");
  });
});
