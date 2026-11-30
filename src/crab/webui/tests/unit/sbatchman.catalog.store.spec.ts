/**
 * The jobs file preview checks wrapper paths against this laptop's wrapper catalog (what
 * `sbatchman sync` ships, ADR-048). Mocks the API client, the true I/O boundary; the catalog
 * store is the real one.
 */
import { createPinia, setActivePinia } from "pinia";
import { nextTick } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api/client", () => ({
  api: {
    umbrella: { info: vi.fn(), write: vi.fn() },
    local: { benchmarks: vi.fn() },
    sbatchman: { campaigns: {} },
  },
  ApiError: class ApiError extends Error {},
}));

import { api } from "@/api/client";
import type { BenchmarksResult } from "@/api/types";
import { emptyApp } from "@/lib/config";
import { useSbatchmanStore } from "@/stores/sbatchman";

const localMock = vi.mocked(api.local.benchmarks);
const infoMock = vi.mocked(api.umbrella.info);

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await nextTick();
}

function catalogOf(...relpaths: string[]): BenchmarksResult {
  return { wrappers: relpaths.map((relpath) => ({ relpath })) } as unknown as BenchmarksResult;
}

function makeWritable(store: ReturnType<typeof useSbatchmanStore>, path: string): void {
  const g = store.groups[0];
  g.tag = "pilot";
  g.configName = "crab_run";
  g.draft.numnodes = "2";
  const app = emptyApp();
  app.path = path;
  g.draft.experiments[0].apps.push(app);
}

const wrapperIssues = (store: ReturnType<typeof useSbatchmanStore>) =>
  store.issues.filter((i) => i.includes("is not on"));

beforeEach(() => {
  setActivePinia(createPinia());
  localMock.mockReset();
  infoMock.mockReset();
  infoMock.mockResolvedValue({
    ok: true,
    reason: "",
    root: "/home/u/umbrella",
    template: "configs/clusters.yaml",
    configs_ref: "../../.local/configs.yaml",
    benchmarks: ["blink"],
    clusters: [],
    configs_names: [],
  });
});

describe("wrapper check in the jobs file preview", () => {
  it("lists a wrapper path this laptop lacks and blocks Write files", async () => {
    localMock.mockResolvedValue(catalogOf("blink/alltoall/alltoall_b.py"));
    const store = useSbatchmanStore();
    await store.loadUmbrella();
    makeWritable(store, "blink/a2a_b.py");
    await settle();

    const hits = wrapperIssues(store);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toContain("blink/a2a_b.py");
    expect(hits[0]).toContain("this laptop");
    expect(store.canWrite).toBe(false);
  });

  it("lists nothing when this laptop has the wrapper", async () => {
    localMock.mockResolvedValue(catalogOf("blink/alltoall/alltoall_b.py"));
    const store = useSbatchmanStore();
    await store.loadUmbrella();
    makeWritable(store, "blink/alltoall/alltoall_b.py");
    await settle();

    expect(wrapperIssues(store)).toEqual([]);
    expect(store.canWrite).toBe(true);
  });

  it("loads nothing while no group has an app path", async () => {
    const store = useSbatchmanStore();
    await store.loadUmbrella();
    await settle();

    expect(localMock).not.toHaveBeenCalled();
  });

  it("checks nothing when the catalog cannot be loaded", async () => {
    localMock.mockRejectedValue(new Error("boom"));
    const store = useSbatchmanStore();
    await store.loadUmbrella();
    makeWritable(store, "blink/a2a_b.py");
    await settle();

    expect(wrapperIssues(store)).toEqual([]);
  });
});
