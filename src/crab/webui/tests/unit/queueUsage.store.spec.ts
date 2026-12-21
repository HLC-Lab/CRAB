/**
 * The queue store's usage switch: the poll asks for `usage=true` (the live CPU, memory and energy of
 * your own running jobs) only while a view wants it, and turning it on or off polls at once. The
 * plain poll stays exactly as it was (no second argument).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api/client", () => ({
  api: { remotes: { fabric: vi.fn(), fabricState: vi.fn(), queue: vi.fn() } },
  ApiError: class ApiError extends Error {},
}));

import { api } from "@/api/client";
import type { FabricAnswer, QueueAnswer } from "@/api/types";
import { QUEUE_POLL_MS, useQueueStore } from "@/stores/queue";
import { useFabricStore } from "@/stores/fabric";

function fixture<T>(name: string): T {
  const url = new URL(`./../fixtures/fabric/${name}`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), "utf8")) as T;
}

const CELLS: FabricAnswer = {
  ...fixture<FabricAnswer>("cells23.json"),
  cached_at: "2026-01-01T00:00:00Z",
  from_cache: false,
};
const QUEUE = fixture<QueueAnswer>("cells23.queue.json");

const queueMock = vi.mocked(api.remotes.queue);
const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(async () => {
  setActivePinia(createPinia());
  vi.useFakeTimers();
  vi.stubGlobal("document", {
    visibilityState: "visible",
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
  vi.mocked(api.remotes.fabric).mockResolvedValue(CELLS);
  queueMock.mockReset();
  queueMock.mockResolvedValue(QUEUE);
  await useFabricStore().load("c1");
});

afterEach(() => {
  useQueueStore().stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("usage", () => {
  it("is not asked for by default", async () => {
    const store = useQueueStore();
    store.start("c1");
    await flush();
    expect(queueMock).toHaveBeenCalledWith("c1");
  });

  it("is asked for when a view starts the queue with it, every poll", async () => {
    const store = useQueueStore();
    store.start("c1", { usage: true });
    await flush();
    expect(queueMock).toHaveBeenLastCalledWith("c1", { usage: true });
    await vi.advanceTimersByTimeAsync(QUEUE_POLL_MS);
    expect(queueMock).toHaveBeenCalledTimes(2);
    expect(queueMock).toHaveBeenLastCalledWith("c1", { usage: true });
  });

  it("polls at once when the switch turns on or off, and not when it does not change", async () => {
    const store = useQueueStore();
    store.start("c1");
    await flush();
    expect(queueMock).toHaveBeenCalledTimes(1);
    store.wantUsage(false);
    await flush();
    expect(queueMock).toHaveBeenCalledTimes(1);
    store.wantUsage(true);
    await flush();
    expect(queueMock).toHaveBeenCalledTimes(2);
    expect(queueMock).toHaveBeenLastCalledWith("c1", { usage: true });
    store.wantUsage(false);
    await flush();
    expect(queueMock).toHaveBeenCalledTimes(3);
    expect(queueMock).toHaveBeenLastCalledWith("c1");
  });

  it("starts a new run with the switch it is given", async () => {
    const store = useQueueStore();
    store.start("c1", { usage: true });
    await flush();
    store.stop();
    store.start("c1");
    await flush();
    // A start without the option takes the switch as it is given: off.
    expect(queueMock).toHaveBeenLastCalledWith("c1");
  });
});
