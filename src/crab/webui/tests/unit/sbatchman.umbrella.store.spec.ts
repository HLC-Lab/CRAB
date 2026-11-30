/**
 * The jobs file store on the local umbrella clone (ADR-048): the umbrella lookup, the
 * benchmark folder, the derived `configs:` value, the config name suggestions, the path the file
 * will land at and the next step after a write. Mocks the API client, the true I/O boundary.
 */
import { createPinia, setActivePinia } from "pinia";
import { nextTick } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api/client", () => ({
  api: {
    umbrella: { info: vi.fn(), write: vi.fn() },
    local: { benchmarks: vi.fn().mockRejectedValue(new Error("no catalog in this spec")) },
    sbatchman: { campaigns: { create: vi.fn() } },
  },
  ApiError: class ApiError extends Error {},
}));

import { api } from "@/api/client";
import type { JobsFileWritten, UmbrellaInfo } from "@/api/types";
import { emptyApp } from "@/lib/config";
import { useSbatchmanStore } from "@/stores/sbatchman";

const infoMock = vi.mocked(api.umbrella.info);
const writeMock = vi.mocked(api.umbrella.write);

const UMBRELLA: UmbrellaInfo = {
  ok: true,
  reason: "",
  root: "/home/u/umbrella",
  template: "configs/clusters.yaml",
  configs_ref: "../../.local/configs.yaml",
  benchmarks: ["blink", "qe"],
  clusters: [
    { name: "leonardo", configs: ["crab_run_{nodes}", "crab_qe_{nodes}"] },
    { name: "naxos", configs: ["crab_run_{nodes}", "naxos_big"] },
  ],
  configs_names: ["crab_run_{nodes}", "crab_qe_{nodes}", "naxos_big"],
};
const NOT_AN_UMBRELLA: UmbrellaInfo = {
  ok: false,
  reason:
    "This is not an umbrella folder. Start crab web from the umbrella folder after `source env.sh`.",
  root: "",
  template: "",
  configs_ref: "",
  benchmarks: [],
  clusters: [],
  configs_names: [],
};

function makeWritable(store: ReturnType<typeof useSbatchmanStore>): void {
  const g = store.groups[0];
  g.tag = "pilot";
  g.configName = "crab_run";
  g.draft.numnodes = "2";
  const app = emptyApp();
  app.path = "blink/alltoall/alltoall_b.py";
  g.draft.experiments[0].apps.push(app);
}

async function umbrellaStore(info: UmbrellaInfo = UMBRELLA) {
  infoMock.mockResolvedValue(info);
  const store = useSbatchmanStore();
  await store.loadUmbrella();
  return store;
}

beforeEach(() => {
  setActivePinia(createPinia());
  infoMock.mockReset();
  writeMock.mockReset();
  vi.mocked(api.sbatchman.campaigns.create).mockReset();
});

describe("umbrella lookup", () => {
  it("is unknown until asked, and behaves as no umbrella meanwhile", () => {
    const store = useSbatchmanStore();
    expect(store.umbrella).toBeNull();
    expect(store.isUmbrella).toBe(false);
    expect(store.configNames).toEqual([]);
    expect(store.targetPath).toBe("");
  });

  it("keeps the newest answer when two lookups overlap", async () => {
    let resolveOld: (v: UmbrellaInfo) => void = () => {};
    infoMock.mockReturnValueOnce(new Promise((r) => (resolveOld = r)));
    infoMock.mockResolvedValueOnce({ ...UMBRELLA, root: "/new" });
    const store = useSbatchmanStore();
    const first = store.loadUmbrella();
    await store.loadUmbrella();
    resolveOld({ ...UMBRELLA, root: "/old" });
    await first;

    expect(store.umbrella?.root).toBe("/new");
  });

  it("shows the reason outside an umbrella", async () => {
    const store = await umbrellaStore(NOT_AN_UMBRELLA);
    expect(store.isUmbrella).toBe(false);
    expect(store.umbrella?.reason).toContain("source env.sh");
  });
});

describe("config names and the configs: value", () => {
  it("suggests the config names of every cluster block, once", async () => {
    const store = await umbrellaStore();
    expect(store.configNames).toEqual(["crab_run_{nodes}", "crab_qe_{nodes}", "naxos_big"]);
  });

  it("writes the umbrella's filled configs file when the field is empty", async () => {
    const store = await umbrellaStore();
    expect(store.configsRef).toBe("../../.local/configs.yaml");
    expect(store.yaml.startsWith("configs: ../../.local/configs.yaml\n")).toBe(true);
  });

  it("writes the old template's own file in an old umbrella", async () => {
    const store = await umbrellaStore({ ...UMBRELLA, configs_ref: "../../.local/leonardo.yaml" });
    expect(store.configsRef).toBe("../../.local/leonardo.yaml");
  });

  it("prefers what the user typed", async () => {
    const store = await umbrellaStore();
    store.configsFile = " mine.yaml ";
    expect(store.configsRef).toBe("mine.yaml");
    expect(store.yaml.startsWith("configs: mine.yaml\n")).toBe(true);
  });

  it("writes no key outside an umbrella with an empty field, and does not touch the field", async () => {
    const store = await umbrellaStore(NOT_AN_UMBRELLA);
    expect(store.configsRef).toBe("");
    expect(store.yaml).not.toMatch(/^configs:/m);
    expect(store.configNames).toEqual([]);
    expect(store.configsFile).toBe("");
  });
});

describe("benchmark folder", () => {
  it("defaults to the first existing folder without becoming part of the dirty state", async () => {
    const store = await umbrellaStore();
    expect(store.benchmark).toBe("");
    expect(store.effectiveBenchmark).toBe("blink");
    expect(store.isDirty).toBe(false);
  });

  it("takes what the user typed, trimmed", async () => {
    const store = await umbrellaStore();
    store.benchmark = "  qe ";
    expect(store.effectiveBenchmark).toBe("qe");
  });

  it("is none outside an umbrella, whatever was typed", async () => {
    const store = await umbrellaStore(NOT_AN_UMBRELLA);
    store.benchmark = "qe";
    expect(store.effectiveBenchmark).toBe("");
  });

  it("is part of the dirty state once typed", async () => {
    const store = await umbrellaStore();
    store.benchmark = "qe";
    expect(store.isDirty).toBe(true);
  });

  it("blocks Write files with a reason when an umbrella has no folder yet", async () => {
    const store = await umbrellaStore({ ...UMBRELLA, benchmarks: [] });
    makeWritable(store);
    expect(store.writeBlock).toEqual({
      kind: "benchmark",
      message: expect.stringMatching(/folder/i),
    });
    expect(store.canWrite).toBe(false);
    store.benchmark = "new-one";
    expect(store.writeBlock).toBeNull();
  });

  it.each(["..", "a/b", "-x", ".hidden", "a b", "x".repeat(61)])(
    "blocks Write files for the folder name %j",
    async (name) => {
      const store = await umbrellaStore();
      makeWritable(store);
      store.benchmark = name;
      expect(store.writeBlock).toEqual({ kind: "benchmark", message: expect.any(String) });
    },
  );

  it("asks for the umbrella again after a write that made a folder", async () => {
    writeMock.mockResolvedValue({
      path: "/home/u/umbrella/benchmarks/fresh/campaign.yaml",
      relative_path: "benchmarks/fresh/campaign.yaml",
      folder: "fresh",
      file: "campaign.yaml",
      new_folder: true,
    });
    const store = await umbrellaStore();
    makeWritable(store);
    store.benchmark = "fresh";
    infoMock.mockClear();
    infoMock.mockResolvedValue({ ...UMBRELLA, benchmarks: ["blink", "fresh", "qe"] });

    await store.write();
    await vi.waitFor(() => expect(store.umbrella?.benchmarks).toContain("fresh"));

    expect(infoMock).toHaveBeenCalledTimes(1);
  });

  it("does not ask again after a write into an existing folder", async () => {
    writeMock.mockResolvedValue({
      path: "/home/u/umbrella/benchmarks/blink/campaign.yaml",
      relative_path: "benchmarks/blink/campaign.yaml",
      folder: "blink",
      file: "campaign.yaml",
      new_folder: false,
    });
    const store = await umbrellaStore();
    makeWritable(store);
    infoMock.mockClear();

    await store.write();

    expect(infoMock).not.toHaveBeenCalled();
  });
});

describe("target path", () => {
  it("is the umbrella folder, the benchmark folder and the slug of the name", async () => {
    const store = await umbrellaStore();
    store.name = "Pilot A2A!";
    expect(store.targetPath).toBe("/home/u/umbrella/benchmarks/blink/pilot-a2a.yaml");
    store.benchmark = "qe";
    expect(store.targetPath).toBe("/home/u/umbrella/benchmarks/qe/pilot-a2a.yaml");
  });

  it("is empty while the folder name is invalid, and outside an umbrella", async () => {
    const store = await umbrellaStore();
    store.benchmark = "a/b";
    expect(store.targetPath).toBe("");
    const none = await umbrellaStore(NOT_AN_UMBRELLA);
    expect(none.targetPath).toBe("");
  });
});

describe("next step after a write", () => {
  const WRITTEN = (newFolder: boolean, folder = "blink"): JobsFileWritten => ({
    path: `/home/u/umbrella/benchmarks/${folder}/pilot.yaml`,
    relative_path: `benchmarks/${folder}/pilot.yaml`,
    folder,
    file: "pilot.yaml",
    new_folder: newFolder,
  });

  it("says nothing before a write", async () => {
    const store = await umbrellaStore();
    expect(store.nextStepNotice).toBeNull();
  });

  it("existing folder: not launched, sync, then the dry run for that folder and file", async () => {
    writeMock.mockResolvedValue(WRITTEN(false));
    const store = await umbrellaStore();
    makeWritable(store);
    await store.write();

    const text = store.nextStepNotice ?? "";
    expect(text).toMatch(/not launched/i);
    expect(text).toContain("1) On this laptop, in the umbrella folder: `sbatchman sync`");
    expect(text).toContain(
      "2) On the cluster, in the umbrella folder: `cd benchmarks/blink && sbatchman launch -f pilot.yaml --dry-run`",
    );
    expect(text).toContain("without `--dry-run`");
    expect(text).not.toContain("install.sh");
  });

  it("goes away with the write result when the folder field changes", async () => {
    writeMock.mockResolvedValue(WRITTEN(false));
    const store = await umbrellaStore();
    makeWritable(store);
    await store.write();
    store.benchmark = "qe";
    await nextTick();
    // The text named the old folder, so it goes with the write result.
    expect(store.nextStepNotice).toBeNull();
  });

  it("new folder: sync, then install.sh on the cluster, then the dry run", async () => {
    writeMock.mockResolvedValue(WRITTEN(true, "fresh"));
    const store = await umbrellaStore();
    makeWritable(store);
    store.benchmark = "fresh";
    await store.write();

    const text = store.nextStepNotice ?? "";
    expect(text).toMatch(/not launched/i);
    expect(text).toContain("`./install.sh`");
    expect(text).toContain("`cd benchmarks/fresh && sbatchman launch -f pilot.yaml --dry-run`");
    expect(text.indexOf("sbatchman sync")).toBeLessThan(text.indexOf("./install.sh"));
    expect(text.indexOf("./install.sh")).toBeLessThan(text.indexOf("sbatchman launch"));
    expect(text).toContain("3) On the cluster");
  });
});
