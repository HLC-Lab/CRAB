/**
 * The forecast store: one "where would it land?" request at a time for one remote, its answer kept
 * until it is cleared, a refusal kept as an answer, and a failed request as an error.
 */
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api/client", () => ({
  api: { remotes: { forecast: vi.fn() } },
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
import type { ForecastAnswer } from "@/api/types";
import { useForecastStore } from "@/stores/forecast";

const ANSWER: ForecastAnswer = {
  schema: 2,
  start: "2026-12-23T16:16:00+02:00",
  taken_at: "2026-12-21T07:16:00Z",
  nodes: ["a1", "a2"],
  partition: "boost",
};

const forecastMock = vi.mocked(api.remotes.forecast);

beforeEach(() => {
  setActivePinia(createPinia());
  forecastMock.mockReset();
  forecastMock.mockResolvedValue(ANSWER);
});

describe("asking", () => {
  it("sends the query, shows the loading state, keeps the answer", async () => {
    const store = useForecastStore();
    const done = store.run("c1", { nodes: 2, gpus_per_node: 4, time: "10" });
    expect(store.loading).toBe(true);
    await done;
    expect(store.loading).toBe(false);
    expect(forecastMock).toHaveBeenCalledWith("c1", { nodes: 2, gpus_per_node: 4, time: "10" });
    expect(store.answer).toEqual(ANSWER);
    expect(store.error).toBeNull();
  });

  it("runs one request at a time: a second ask while one is out is ignored", async () => {
    const store = useForecastStore();
    let release: (a: ForecastAnswer) => void = () => undefined;
    forecastMock.mockReturnValueOnce(new Promise<ForecastAnswer>((r) => (release = r)));
    const first = store.run("c1", { nodes: 1 });
    await store.run("c1", { nodes: 3 });
    expect(forecastMock).toHaveBeenCalledTimes(1);
    release(ANSWER);
    await first;
    expect(store.answer).toEqual(ANSWER);
  });

  it("keeps Slurm's refusal as an answer", async () => {
    forecastMock.mockResolvedValue({
      schema: 2,
      refused: "Requested node configuration is not available",
    });
    const store = useForecastStore();
    await store.run("c1", { nodes: 900 });
    expect(store.answer?.refused).toBe("Requested node configuration is not available");
    expect(store.error).toBeNull();
  });

  it("says why a request failed and keeps no answer for it", async () => {
    const store = useForecastStore();
    await store.run("c1", { nodes: 1 });
    forecastMock.mockRejectedValue(new ApiError({ code: "x", message: "ssh timed out" }, 504));
    await store.run("c1", { nodes: 1 });
    expect(store.error).toBe("ssh timed out");
    expect(store.answer).toBeNull();
    expect(store.loading).toBe(false);
  });
});

describe("clearing", () => {
  it("drops the answer and the error", async () => {
    const store = useForecastStore();
    await store.run("c1", { nodes: 1 });
    store.clear();
    expect(store.answer).toBeNull();
    expect(store.error).toBeNull();
  });

  it("drops the answer of another remote when asked about this one", async () => {
    const store = useForecastStore();
    await store.run("c1", { nodes: 1 });
    expect(store.remote).toBe("c1");
    store.forget("c2");
    expect(store.answer).toBeNull();
  });

  it("keeps the answer when the remote is the same", async () => {
    const store = useForecastStore();
    await store.run("c1", { nodes: 1 });
    store.forget("c1");
    expect(store.answer).toEqual(ANSWER);
  });
});
