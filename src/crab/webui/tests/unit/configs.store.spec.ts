/**
 * The Configs tab's store: loading the template, drafts per cluster, what Save sends, the next
 * steps after it, and the jobs store's reload. Mocks the API client, the true I/O boundary.
 */
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";

const loadUmbrella = vi.fn();

vi.mock("@/stores/sbatchman", () => ({ useSbatchmanStore: () => ({ loadUmbrella }) }));
vi.mock("@/api/client", () => {
  class ApiError extends Error {
    code: string;
    status: number;
    detail?: string;
    constructor(env: { code: string; message: string; detail?: string }, status: number) {
      super(env.message);
      this.code = env.code;
      this.detail = env.detail;
      this.status = status;
    }
  }
  return {
    api: { configs: { get: vi.fn(), save: vi.fn(), addCluster: vi.fn() } },
    ApiError,
  };
});

import { api, ApiError } from "@/api/client";
import type { ConfigEntry, ConfigsInfo } from "@/api/types";
import { useConfigsStore } from "@/stores/configs";

const getMock = vi.mocked(api.configs.get);
const saveMock = vi.mocked(api.configs.save);
const addMock = vi.mocked(api.configs.addCluster);

function entry(index: number, name: string, over: Partial<ConfigEntry> = {}): ConfigEntry {
  return {
    index,
    name,
    nodes: "{nodes}",
    gpus: null,
    time: null,
    exclusive: null,
    modules: ["gcc/12.2.0"],
    env: [],
    partition: null,
    qos: null,
    locked: [],
    other_keys: [],
    ...over,
  };
}

function info(over: Partial<ConfigsInfo> = {}): ConfigsInfo {
  return {
    exists: true,
    path: "configs/clusters.yaml",
    revision: "r1",
    variables_nodes: [1, 2],
    clusters: [
      {
        name: "alpha",
        scheduler: "slurm",
        defaults: [{ key: "account", value: "<YOUR_ACCOUNT>", token: true }],
        configs: [entry(0, "crab_run_{nodes}"), entry(1, "crab_qe_{nodes}", { gpus: "4" })],
      },
      { name: "beta", scheduler: "slurm", defaults: [], configs: [entry(0, "beta_run")] },
    ],
    allowed_keys: { slurm: ["name", "nodes", "gpus", "time", "exclusive", "modules", "env"] },
    notice: "",
    problems: [],
    error: "",
    ...over,
  };
}

async function loaded(over: Partial<ConfigsInfo> = {}) {
  getMock.mockResolvedValue(info(over));
  const store = useConfigsStore();
  await store.load();
  return store;
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
});

describe("loading", () => {
  it("fills one draft list per cluster and the node counts", async () => {
    const store = await loaded();
    expect(Object.keys(store.drafts)).toEqual(["alpha", "beta"]);
    expect(store.drafts.alpha.map((f) => f.name)).toEqual(["crab_run_{nodes}", "crab_qe_{nodes}"]);
    expect(store.drafts.alpha[1].gpus).toBe("4");
    expect(store.nodesText).toBe("1, 2");
    expect(store.dirty).toBe(false);
    expect(store.canSave).toBe(false);
  });

  it("keeps the reason when the template cannot be read", async () => {
    getMock.mockRejectedValue(
      new ApiError({ code: "input_error", message: "Not an umbrella." }, 422),
    );
    const store = useConfigsStore();
    await store.load();
    expect(store.loadError).toBe("Not an umbrella.");
    expect(store.info).toBeNull();
  });

  it("reads a missing template as an empty list", async () => {
    const store = await loaded({
      exists: false,
      revision: "",
      variables_nodes: null,
      clusters: [],
    });
    expect(store.drafts).toEqual({});
    expect(store.canSave).toBe(false);
  });
});

describe("editing", () => {
  it("an edit makes the cluster dirty and Save available", async () => {
    const store = await loaded();
    store.drafts.alpha[1].gpus = "8";
    expect(store.dirtyClusters).toEqual(["alpha"]);
    expect(store.canSave).toBe(true);
  });

  it("a problem blocks Save and is counted once per config", async () => {
    const store = await loaded();
    store.drafts.alpha[1].time = "soon";
    store.drafts.alpha[1].gpus = "-1";
    expect(store.problemCount).toBe(1);
    expect(store.canSave).toBe(false);
  });

  it("Discard puts the file's values back, an added config included", async () => {
    const store = await loaded();
    store.drafts.alpha[0].name = "renamed";
    store.addConfig("alpha");
    store.nodesText = "1, 2, 4";
    expect(store.dirty).toBe(true);
    store.discard();
    expect(store.drafts.alpha.map((f) => f.name)).toEqual(["crab_run_{nodes}", "crab_qe_{nodes}"]);
    expect(store.nodesText).toBe("1, 2");
    expect(store.dirty).toBe(false);
  });

  it("node counts that do not parse are a problem; a file without any needs none", async () => {
    const store = await loaded();
    store.nodesText = "1, x";
    expect(store.nodesProblem).toContain('"x"');
    expect(store.canSave).toBe(false);
    store.nodesText = "";
    expect(store.nodesProblem).toContain("at least one");

    const bare = await loaded({ variables_nodes: null });
    expect(bare.nodesProblem).toBe("");
    expect(bare.hasNodesVariable).toBe(false);
    bare.drafts.alpha[0].name = "x_{nodes}";
    expect(bare.problemCount).toBe(3); // every config that uses {nodes} (two in alpha, one in beta)
    bare.nodesText = "1, 2";
    expect(bare.hasNodesVariable).toBe(true);
    expect(bare.problemCount).toBe(0);
  });
});

describe("Save", () => {
  it("sends the revision and only the dirty clusters, new configs without an index", async () => {
    const store = await loaded();
    store.drafts.alpha[1].gpus = "8";
    const added = store.addConfig("alpha");
    store.drafts.alpha[added].name = "crab_big";
    store.drafts.alpha[added].modules = "gcc/12.2.0\nopenmpi/4.1.6";
    const fresh = info({ revision: "r2" });
    saveMock.mockResolvedValue(fresh);

    expect(await store.save()).toBe(true);

    const body = saveMock.mock.calls[0][0];
    expect(body.revision).toBe("r1");
    expect(body.variables_nodes).toBeNull();
    expect(body.clusters.map((c) => c.name)).toEqual(["alpha"]);
    const sent = body.clusters[0].configs;
    expect(sent.map((c) => [c.index, c.name])).toEqual([
      [0, "crab_run_{nodes}"],
      [1, "crab_qe_{nodes}"],
      [null, "crab_big"],
    ]);
    expect(sent[1].gpus).toBe("8");
    expect(sent[2].modules).toEqual(["gcc/12.2.0", "openmpi/4.1.6"]);
    expect(sent[2].gpus).toBeNull();
  });

  it("takes the fresh state, names the next steps and reloads the jobs store's umbrella", async () => {
    const store = await loaded();
    store.drafts.alpha[1].gpus = "8";
    saveMock.mockResolvedValue(info({ revision: "r2" }));
    await store.save();
    expect(store.info?.revision).toBe("r2");
    expect(store.dirty).toBe(false);
    expect(store.lastSaved).toBe("configs/clusters.yaml");
    expect(store.nextSteps).toHaveLength(2);
    expect(store.nextSteps[0]).toContain("sbatchman sync");
    expect(store.nextSteps[1]).toContain("./install.sh");
    expect(loadUmbrella).toHaveBeenCalledTimes(1);
    store.dismissNextSteps();
    expect(store.nextSteps).toEqual([]);
  });

  it("sends changed node counts, and removing a config sends the shorter list", async () => {
    const store = await loaded();
    store.nodesText = "1, 2, 4";
    store.removeConfig("alpha", 1);
    saveMock.mockResolvedValue(info({ revision: "r2" }));
    await store.save();
    const body = saveMock.mock.calls[0][0];
    expect(body.variables_nodes).toEqual([1, 2, 4]);
    expect(body.clusters[0].configs.map((c) => c.index)).toEqual([0]);
  });

  it("a refused save keeps the drafts and shows the reason", async () => {
    const store = await loaded();
    store.drafts.alpha[1].gpus = "8";
    saveMock.mockRejectedValue(
      new ApiError({ code: "conflict", message: "The configs file changed on disk." }, 409),
    );
    expect(await store.save()).toBe(false);
    expect(store.saveError).toBe("The configs file changed on disk.");
    expect(store.drafts.alpha[1].gpus).toBe("8");
    expect(loadUmbrella).not.toHaveBeenCalled();
  });

  it("does nothing while it cannot save", async () => {
    const store = await loaded();
    expect(await store.save()).toBe(false);
    expect(saveMock).not.toHaveBeenCalled();
  });
});

describe("adding a cluster", () => {
  it("takes the new state, selects the block and names the steps", async () => {
    const store = await loaded();
    addMock.mockResolvedValue({
      site_env: "site/gamma.env",
      configs: info({
        revision: "r3",
        clusters: [
          ...info().clusters,
          { name: "gamma", scheduler: "slurm", defaults: [], configs: [] },
        ],
      }),
    });
    expect(await store.addCluster(" gamma ", "gpu_prod", "normal")).toBe(true);
    expect(addMock).toHaveBeenCalledWith("gamma", "gpu_prod", "normal");
    expect(store.selected).toBe("gamma");
    expect(Object.keys(store.drafts)).toEqual(["alpha", "beta", "gamma"]);
    expect(store.nextSteps.join("\n")).toContain("site/gamma.env");
    expect(store.nextSteps.join("\n")).toContain("./install.sh --cluster gamma");
    expect(loadUmbrella).toHaveBeenCalledTimes(1);
  });

  it("is refused while there are unsaved edits, so they are not thrown away", async () => {
    const store = await loaded();
    store.drafts.alpha[1].gpus = "8";
    expect(await store.addCluster("gamma", "p", "q")).toBe(false);
    expect(addMock).not.toHaveBeenCalled();
    expect(store.drafts.alpha[1].gpus).toBe("8");
  });

  it("shows the backend's reason when the block or the site file exists", async () => {
    const store = await loaded();
    addMock.mockRejectedValue(
      new ApiError({ code: "conflict", message: "site/gamma.env already exists." }, 409),
    );
    expect(await store.addCluster("gamma", "p", "q")).toBe(false);
    expect(store.saveError).toBe("site/gamma.env already exists.");
    expect(store.saving).toBe(false);
  });
});
