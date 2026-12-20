/**
 * The node detail store: one entry per remote and host, cached, one request in flight per entry,
 * and a refresh that asks again. Mocks the API client (the I/O boundary).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api/client", () => ({
  api: { remotes: { fabricNode: vi.fn() } },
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
import type { NodeDetailAnswer } from "@/api/types";
import { useNodeDetailStore } from "@/stores/nodeDetail";

const LIVE: NodeDetailAnswer = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("./../fixtures/fabric/node-live.json", import.meta.url)),
    "utf8",
  ),
);

const mock = vi.mocked(api.remotes.fabricNode);

/** A promise settled by hand, to hold a request in flight. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  setActivePinia(createPinia());
  mock.mockReset();
});

describe("the node detail store", () => {
  it("loads a node once and serves it from the cache after that", async () => {
    mock.mockResolvedValue(LIVE);
    const store = useNodeDetailStore();
    expect(store.entry("c", "node0001").status).toBe("idle");
    await store.load("c", "node0001");
    await store.load("c", "node0001");
    expect(mock).toHaveBeenCalledTimes(1);
    expect(mock).toHaveBeenCalledWith("c", "node0001");
    const entry = store.entry("c", "node0001");
    expect(entry.status).toBe("ready");
    expect(entry.answer?.host).toBe("node0001");
  });

  it("keeps one entry per remote and host", async () => {
    mock.mockResolvedValue(LIVE);
    const store = useNodeDetailStore();
    await store.load("c", "node0001");
    await store.load("c", "node0002");
    await store.load("d", "node0001");
    expect(mock).toHaveBeenCalledTimes(3);
  });

  it("has one request in flight per host: a second load joins the first", async () => {
    const hold = deferred<NodeDetailAnswer>();
    mock.mockReturnValue(hold.promise);
    const store = useNodeDetailStore();
    const first = store.load("c", "node0001");
    const second = store.load("c", "node0001");
    expect(store.entry("c", "node0001").status).toBe("loading");
    expect(mock).toHaveBeenCalledTimes(1);
    hold.resolve(LIVE);
    await Promise.all([first, second]);
    expect(store.entry("c", "node0001").status).toBe("ready");
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it("refresh asks again, keeps showing the old answer while it waits, then swaps it", async () => {
    mock.mockResolvedValueOnce(LIVE);
    const store = useNodeDetailStore();
    await store.load("c", "node0001");
    const hold = deferred<NodeDetailAnswer>();
    mock.mockReturnValueOnce(hold.promise);
    const pending = store.refresh("c", "node0001");
    const during = store.entry("c", "node0001");
    expect(during.status).toBe("ready");
    expect(during.refreshing).toBe(true);
    expect(during.answer?.state).toBe("mixed");
    hold.resolve({ ...LIVE, state: "idle" });
    await pending;
    const after = store.entry("c", "node0001");
    expect(after.refreshing).toBe(false);
    expect(after.answer?.state).toBe("idle");
    expect(mock).toHaveBeenCalledTimes(2);
  });

  it("a failed load shows the error, and a later load tries again", async () => {
    mock.mockRejectedValueOnce(new ApiError({ code: "x", message: "ssh failed" }, 502));
    const store = useNodeDetailStore();
    await store.load("c", "node0001");
    let entry = store.entry("c", "node0001");
    expect(entry.status).toBe("error");
    expect(entry.error).toBe("ssh failed");
    mock.mockResolvedValueOnce(LIVE);
    await store.load("c", "node0001");
    entry = store.entry("c", "node0001");
    expect(entry.status).toBe("ready");
    expect(entry.error).toBeNull();
  });

  it("a failed refresh keeps the old answer and says why", async () => {
    mock.mockResolvedValueOnce(LIVE);
    const store = useNodeDetailStore();
    await store.load("c", "node0001");
    mock.mockRejectedValueOnce(new ApiError({ code: "x", message: "timed out" }, 504));
    await store.refresh("c", "node0001");
    const entry = store.entry("c", "node0001");
    expect(entry.status).toBe("ready");
    expect(entry.answer).not.toBeNull();
    expect(entry.error).toBe("timed out");
    expect(entry.refreshing).toBe(false);
  });
});
