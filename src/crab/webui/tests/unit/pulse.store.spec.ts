/**
 * The pulse store: the machine's counters of one remote, fetched when the view opens, again every
 * 60 seconds while the tab is visible, and on Refresh (which asks the cluster past its cache). A
 * failed poll keeps the last good answer. Mocks the API client and drives time with fake timers.
 */
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api/client", () => ({
  api: { remotes: { pulse: vi.fn() } },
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
import type { PulseAnswer } from "@/api/types";
import { PULSE_POLL_MS, usePulseStore } from "@/stores/pulse";

const ANSWER: PulseAnswer = {
  schema: 2,
  pulse: { running: 2852, pending: 4819, backfill: { last_cycle_us: 25_000_000 } },
  partitions: [{ name: "acc", nodes: 1120 }],
  reasons: {},
};

class FakeDocument {
  visibilityState: "visible" | "hidden" = "visible";
  private listeners = new Set<() => void>();
  addEventListener(_type: string, fn: () => void) {
    this.listeners.add(fn);
  }
  removeEventListener(_type: string, fn: () => void) {
    this.listeners.delete(fn);
  }
  show(state: "visible" | "hidden") {
    this.visibilityState = state;
    for (const fn of [...this.listeners]) fn();
  }
}

const pulseMock = vi.mocked(api.remotes.pulse);
let doc: FakeDocument;
const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  setActivePinia(createPinia());
  vi.useFakeTimers();
  doc = new FakeDocument();
  vi.stubGlobal("document", doc);
  pulseMock.mockReset();
  pulseMock.mockResolvedValue(ANSWER);
});

afterEach(() => {
  usePulseStore().stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("polling", () => {
  it("asks for nothing until a view starts it", async () => {
    usePulseStore();
    await vi.advanceTimersByTimeAsync(PULSE_POLL_MS * 2);
    expect(pulseMock).not.toHaveBeenCalled();
  });

  it("fetches at once and then every 60 seconds, and stops on stop", async () => {
    const store = usePulseStore();
    store.start("c1");
    await flush();
    expect(PULSE_POLL_MS).toBe(60_000);
    expect(pulseMock).toHaveBeenCalledTimes(1);
    expect(pulseMock).toHaveBeenCalledWith("c1", undefined);
    expect(store.answer).toEqual(ANSWER);
    await vi.advanceTimersByTimeAsync(PULSE_POLL_MS);
    expect(pulseMock).toHaveBeenCalledTimes(2);
    store.stop();
    await vi.advanceTimersByTimeAsync(PULSE_POLL_MS * 3);
    expect(pulseMock).toHaveBeenCalledTimes(2);
  });

  it("pauses while the tab is hidden and reads again when it shows", async () => {
    const store = usePulseStore();
    store.start("c1");
    await flush();
    doc.show("hidden");
    await vi.advanceTimersByTimeAsync(PULSE_POLL_MS * 3);
    expect(pulseMock).toHaveBeenCalledTimes(1);
    doc.show("visible");
    await flush();
    expect(pulseMock).toHaveBeenCalledTimes(2);
  });

  it("starts over on another remote, dropping the old answer", async () => {
    const store = usePulseStore();
    store.start("c1");
    await flush();
    pulseMock.mockResolvedValue({ ...ANSWER, pulse: null });
    store.start("c2");
    expect(store.answer).toBeNull();
    await flush();
    expect(pulseMock).toHaveBeenLastCalledWith("c2", undefined);
    expect(store.answer?.pulse).toBeNull();
  });
});

describe("refresh", () => {
  it("asks the cluster past the cache", async () => {
    const store = usePulseStore();
    store.start("c1");
    await flush();
    await store.refresh();
    expect(pulseMock).toHaveBeenLastCalledWith("c1", { refresh: true });
  });

  it("does nothing when no view is using the store", async () => {
    await usePulseStore().refresh();
    expect(pulseMock).not.toHaveBeenCalled();
  });
});

describe("a failed poll", () => {
  it("keeps the last good answer and says why", async () => {
    const store = usePulseStore();
    store.start("c1");
    await flush();
    pulseMock.mockRejectedValue(new ApiError({ code: "x", message: "ssh timed out" }, 504));
    await vi.advanceTimersByTimeAsync(PULSE_POLL_MS);
    expect(store.answer).toEqual(ANSWER);
    expect(store.error).toBe("ssh timed out");
    pulseMock.mockResolvedValue(ANSWER);
    await vi.advanceTimersByTimeAsync(PULSE_POLL_MS);
    expect(store.error).toBeNull();
  });
});
