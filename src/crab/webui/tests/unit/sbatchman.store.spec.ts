/**
 * The jobs file store: the shared `configs:` value, the run files options, the validation gate on
 * Save and the shared-variable copy. Opening and saving files in the umbrella clone are covered
 * by sbatchman.open.store.spec.ts. Mocks the API client, the true I/O boundary.
 */
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api/client", () => ({
  api: {
    umbrella: { info: vi.fn(), write: vi.fn(), jobsFiles: vi.fn(), readJobsFile: vi.fn() },
    local: { benchmarks: vi.fn().mockRejectedValue(new Error("no catalog in this spec")) },
  },
  ApiError: class ApiError extends Error {
    detail?: string;
    status: number;
    constructor(message: string, status = 500) {
      super(message);
      this.status = status;
    }
  },
}));

import { api } from "@/api/client";
import { emptyApp } from "@/lib/config";
import { variableRows } from "@/lib/sbatchman";
import { useSbatchmanStore } from "@/stores/sbatchman";

const writeMock = vi.mocked(api.umbrella.write);
const infoMock = vi.mocked(api.umbrella.info);

beforeEach(() => {
  setActivePinia(createPinia());
  writeMock.mockReset();
});

describe("sbatchman store: configs file", () => {
  it("is empty by default and the YAML has no configs key", () => {
    const store = useSbatchmanStore();
    expect(store.configsFile).toBe("");
    expect(store.yaml).not.toMatch(/^configs:/m);
  });

  it("reaches the YAML as the first key", () => {
    const store = useSbatchmanStore();
    store.configsFile = "../../.local/configs.x.yaml";
    expect(store.yaml.startsWith("configs: ../../.local/configs.x.yaml\n")).toBe(true);
  });

  it("marks the jobs file dirty and is cleared by New", () => {
    const store = useSbatchmanStore();
    expect(store.isDirty).toBe(false);
    store.configsFile = "cfg.yaml";
    expect(store.isDirty).toBe(true);
    store.newCampaign();
    expect(store.configsFile).toBe("");
    expect(store.isDirty).toBe(false);
  });
});

describe("sbatchman store: write is gated on validation", () => {
  function makeValid(store: ReturnType<typeof useSbatchmanStore>): void {
    const g = store.groups[0];
    g.tag = "run";
    g.configName = "cpu";
    g.draft.numnodes = "2";
    const app = emptyApp();
    app.path = "blink/a2a_b.py";
    g.draft.experiments[0].apps.push(app);
  }

  it("a fresh campaign reports issues and write() refuses without calling the API", async () => {
    const store = useSbatchmanStore();

    expect(store.issues.length).toBeGreaterThan(0);
    const ok = await store.write();

    expect(ok).toBe(false);
    expect(writeMock).not.toHaveBeenCalled();
    expect(store.error).toMatch(/issue/);
  });

  it("a valid campaign writes", async () => {
    writeMock.mockResolvedValueOnce({
      path: "/umbrella/benchmarks/blink/run.yaml",
      relative_path: "benchmarks/blink/run.yaml",
      folder: "blink",
      file: "run.yaml",
      new_folder: false,
    });
    infoMock.mockResolvedValue({
      ok: true,
      reason: "",
      root: "/umbrella",
      template: "configs/clusters.yaml",
      configs_ref: "../../.local/configs.yaml",
      benchmarks: ["blink"],
      clusters: [],
      configs_names: [],
    });
    const store = useSbatchmanStore();
    await store.loadUmbrella();
    makeValid(store);

    expect(store.issues).toEqual([]);
    expect(await store.write()).toBe(true);
    expect(writeMock).toHaveBeenCalledOnce();
  });
});

describe("sbatchman store: run files options", () => {
  it("are on by default and the YAML names neither option", () => {
    const store = useSbatchmanStore();
    expect(store.keepRunFiles).toBe(true);
    expect(store.saveAppOutput).toBe(true);
    expect(store.yaml).not.toMatch(/retain_files|save_app_output/);
  });

  it("reach the YAML when unchecked", () => {
    const store = useSbatchmanStore();
    store.keepRunFiles = false;
    expect(store.yaml).toMatch(/"retain_files": false/);
    expect(store.yaml).not.toMatch(/save_app_output/);
    store.keepRunFiles = true;
    store.saveAppOutput = false;
    expect(store.yaml).toMatch(/"save_app_output": false/);
    expect(store.yaml).not.toMatch(/retain_files/);
  });
});

describe("sbatchman store: replaceForGroup", () => {
  it("copies the shared row into the selected group and leaves the shared list alone", () => {
    const store = useSbatchmanStore();
    store.variables.push({ name: "nodes", values: ["4", "8"] });
    store.replaceForGroup("nodes");
    expect(store.groups[0].variables).toEqual([{ name: "nodes", values: ["4", "8"] }]);
    expect(store.variables).toEqual([{ name: "nodes", values: ["4", "8"] }]);
    // The copy is its own row: editing it never reaches the shared one.
    store.groups[0].variables[0].values.push("16");
    expect(store.variables[0].values).toEqual(["4", "8"]);
  });

  it("goes to the selected group only", () => {
    const store = useSbatchmanStore();
    store.variables.push({ name: "nodes", values: ["4"] });
    store.addGroup();
    store.replaceForGroup("nodes");
    expect(store.groups[0].variables).toEqual([]);
    expect(store.groups[1].variables).toEqual([{ name: "nodes", values: ["4"] }]);
  });

  it("does nothing when the group already has the name, or no shared row has it", () => {
    const store = useSbatchmanStore();
    store.variables.push({ name: "nodes", values: ["4"] });
    store.groups[0].variables.push({ name: " nodes ", values: ["2"] });
    store.replaceForGroup("nodes");
    store.replaceForGroup("missing");
    expect(store.groups[0].variables).toEqual([{ name: " nodes ", values: ["2"] }]);
  });

  it("brings the shared row back when the group's copy is removed", () => {
    const store = useSbatchmanStore();
    store.variables.push({ name: "nodes", values: ["4"] });
    store.groups[0].tag = "run_{nodes}";
    store.replaceForGroup("nodes");
    store.groups[0].variables.splice(0, 1);
    const row = variableRows(store.campaign, store.campaign.groups[0]).shared[0];
    expect(row.state).toBe("used");
  });
});
