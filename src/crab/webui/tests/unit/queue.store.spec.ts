/**
 * The queue store: the cluster's running and pending jobs, polled while the fabric view uses
 * them and the tab is visible, and turned into the job model over the fabric's index. Mocks the
 * API client, drives the poll with fake timers, and stands in a tiny fake `document` for the tab's
 * visibility (the unit environment has no DOM), as the fabric store's spec does.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api/client", () => ({
  api: { remotes: { fabric: vi.fn(), fabricState: vi.fn(), queue: vi.fn() } },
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
const queueMock = vi.mocked(api.remotes.queue);
let doc: FakeDocument;

async function flush() {
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(async () => {
  setActivePinia(createPinia());
  vi.useFakeTimers();
  doc = new FakeDocument();
  vi.stubGlobal("document", doc);
  fabricMock.mockReset();
  queueMock.mockReset();
  fabricMock.mockResolvedValue(CELLS);
  queueMock.mockResolvedValue(QUEUE);
  await useFabricStore().load("c1");
});

afterEach(() => {
  useQueueStore().stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("polling", () => {
  it("asks for nothing until a view starts it", async () => {
    const store = useQueueStore();
    await vi.advanceTimersByTimeAsync(QUEUE_POLL_MS * 3);
    expect(queueMock).not.toHaveBeenCalled();
    expect(store.model).toBeNull();
  });

  it("fetches at once on start and then every 30 seconds, and stops on stop", async () => {
    const store = useQueueStore();
    store.start("c1");
    await flush();
    expect(queueMock).toHaveBeenCalledTimes(1);
    expect(queueMock).toHaveBeenCalledWith("c1");
    expect(QUEUE_POLL_MS).toBe(30_000);
    await vi.advanceTimersByTimeAsync(QUEUE_POLL_MS);
    expect(queueMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(QUEUE_POLL_MS);
    expect(queueMock).toHaveBeenCalledTimes(3);
    store.stop();
    await vi.advanceTimersByTimeAsync(QUEUE_POLL_MS * 3);
    expect(queueMock).toHaveBeenCalledTimes(3);
  });

  it("keeps one request in flight: a second start does not ask again", async () => {
    let release: (a: QueueAnswer) => void = () => {};
    queueMock.mockReturnValue(new Promise<QueueAnswer>((r) => (release = r)));
    const store = useQueueStore();
    store.start("c1");
    store.start("c1");
    await vi.advanceTimersByTimeAsync(QUEUE_POLL_MS * 2);
    expect(queueMock).toHaveBeenCalledTimes(1);
    release(QUEUE);
    await flush();
    expect(store.model).not.toBeNull();
  });

  it("pauses while the tab is hidden and asks again when it shows", async () => {
    const store = useQueueStore();
    store.start("c1");
    await flush();
    doc.show("hidden");
    await vi.advanceTimersByTimeAsync(QUEUE_POLL_MS * 4);
    expect(queueMock).toHaveBeenCalledTimes(1);
    doc.show("visible");
    await flush();
    expect(queueMock).toHaveBeenCalledTimes(2);
  });

  it("adds the visibility listener on start and removes it on stop", () => {
    const store = useQueueStore();
    expect(doc.listenerCount("visibilitychange")).toBe(0);
    store.start("c1");
    expect(doc.listenerCount("visibilitychange")).toBe(1);
    store.stop();
    expect(doc.listenerCount("visibilitychange")).toBe(0);
  });

  it("drops the answer of a poll that was stopped", async () => {
    let release: (a: QueueAnswer) => void = () => {};
    queueMock.mockReturnValue(new Promise<QueueAnswer>((r) => (release = r)));
    const store = useQueueStore();
    store.start("c1");
    store.stop();
    release(QUEUE);
    await flush();
    expect(store.model).toBeNull();
  });
});

describe("the answer", () => {
  it("builds the job model over the fabric's index", async () => {
    const store = useQueueStore();
    store.start("c1");
    await flush();
    expect(store.model?.running).toHaveLength(264);
    expect(store.model?.pending).toHaveLength(44);
    expect(store.error).toBeNull();
    expect(store.banner).toBeNull();
  });

  it("keeps the last good answer when a poll fails, and says so", async () => {
    const store = useQueueStore();
    store.start("c1");
    await flush();
    queueMock.mockRejectedValue(
      new ApiError({ code: "ssh_failed", message: "The cluster did not answer." }, 502),
    );
    await vi.advanceTimersByTimeAsync(QUEUE_POLL_MS);
    expect(store.error).toBe("The cluster did not answer.");
    expect(store.model?.running).toHaveLength(264);
    // The poll goes on, and the next good answer clears the note.
    queueMock.mockResolvedValue(QUEUE);
    await vi.advanceTimersByTimeAsync(QUEUE_POLL_MS);
    expect(store.error).toBeNull();
  });

  it("says 'This cluster shows only your jobs' when the site hides other users' jobs", async () => {
    queueMock.mockResolvedValue({ ...QUEUE, visibility: "own" });
    const store = useQueueStore();
    store.start("c1");
    await flush();
    expect(store.banner).toBe("This cluster shows only your jobs");
  });

  it("explains a cluster that has no queue", async () => {
    queueMock.mockResolvedValue({
      schema: 2,
      available: false,
      note: "squeue is not installed here",
      skipped: 0,
    });
    const store = useQueueStore();
    store.start("c1");
    await flush();
    expect(store.model).toBeNull();
    expect(store.unavailable).toBe("squeue is not installed here");
  });

  it("keeps a job's colour from one poll to the next", async () => {
    const store = useQueueStore();
    store.start("c1");
    await flush();
    const first = new Map(store.model!.running.map((r) => [r.job.id, r.color]));
    queueMock.mockResolvedValue({
      ...QUEUE,
      running: [...(QUEUE.running ?? [])].reverse().slice(3),
    });
    await vi.advanceTimersByTimeAsync(QUEUE_POLL_MS);
    for (const r of store.model!.running) {
      if (first.get(r.job.id) !== 13) expect(r.color).toBe(first.get(r.job.id));
    }
  });

  it("starts empty again for another remote", async () => {
    const store = useQueueStore();
    store.start("c1");
    await flush();
    expect(store.model).not.toBeNull();
    store.start("c2");
    expect(store.model).toBeNull();
    await flush();
    expect(queueMock).toHaveBeenLastCalledWith("c2");
  });
});
