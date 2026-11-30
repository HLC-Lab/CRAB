/**
 * Campaign library actions on the sbatchman store: load/open/save
 * (create + update)/duplicate/remove/isDirty. Mocks the API client, the true
 * I/O boundary, mirroring results.store.spec.ts's pattern. Write/YAML-preview
 * behavior is covered by lib/sbatchman.spec.ts and is untouched here.
 */
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONFIG_SCHEMA_VERSION } from "@/lib/config";

vi.mock("@/api/client", () => ({
  api: {
    umbrella: { info: vi.fn(), write: vi.fn() },
    local: { benchmarks: vi.fn().mockRejectedValue(new Error("no catalog in this spec")) },
    sbatchman: {
      campaigns: {
        list: vi.fn(),
        get: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        duplicate: vi.fn(),
        remove: vi.fn(),
      },
    },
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

import { ApiError, api } from "@/api/client";
import type { CampaignEntry } from "@/api/types";
import { emptyApp, emptyDraft, emptyExperiment } from "@/lib/config";
import { variableRows } from "@/lib/sbatchman";
import { type CampaignSpec, type GroupState, useSbatchmanStore } from "@/stores/sbatchman";

const listMock = vi.mocked(api.sbatchman.campaigns.list);
const getMock = vi.mocked(api.sbatchman.campaigns.get);
const createMock = vi.mocked(api.sbatchman.campaigns.create);
const updateMock = vi.mocked(api.sbatchman.campaigns.update);
const duplicateMock = vi.mocked(api.sbatchman.campaigns.duplicate);
const removeMock = vi.mocked(api.sbatchman.campaigns.remove);
const writeMock = vi.mocked(api.umbrella.write);
const infoMock = vi.mocked(api.umbrella.info);

function group(tag: string): GroupState {
  const draft = emptyDraft();
  draft.experiments.push(emptyExperiment("run"));
  return { tag, configName: "", variables: [], draft };
}

function entry(overrides: Partial<CampaignEntry> = {}): CampaignEntry {
  const spec: CampaignSpec = {
    variables: [{ name: "nodes", values: ["4", "8"] }],
    groups: [group("baseline-{nodes}")],
  };
  return {
    id: "a2a-baseline",
    name: "a2a baseline",
    updated_at: "2026-09-07T00:00:00+00:00",
    spec: spec as unknown as Record<string, unknown>,
    ...overrides,
  };
}

beforeEach(() => {
  setActivePinia(createPinia());
  listMock.mockReset();
  getMock.mockReset();
  createMock.mockReset();
  updateMock.mockReset();
  duplicateMock.mockReset();
  removeMock.mockReset();
  writeMock.mockReset();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("sbatchman store: campaign library", () => {
  it("loadLibrary populates library from the API", async () => {
    listMock.mockResolvedValueOnce([entry()]);
    const store = useSbatchmanStore();

    await store.loadLibrary();

    expect(store.library).toEqual([entry()]);
  });

  it("open loads a saved campaign into the editor and clears entryId's dirtiness", async () => {
    getMock.mockResolvedValueOnce(entry());
    const store = useSbatchmanStore();

    await store.open("a2a-baseline");

    expect(store.entryId).toBe("a2a-baseline");
    expect(store.name).toBe("a2a baseline");
    expect(store.variables).toEqual([{ name: "nodes", values: ["4", "8"] }]);
    expect(store.groups).toHaveLength(1);
    expect(store.groups[0].tag).toBe("baseline-{nodes}");
    expect(store.isDirty).toBe(false);
  });

  it("save creates a new entry when entryId is null", async () => {
    createMock.mockResolvedValueOnce(entry({ id: "new-id", name: "My Campaign" }));
    const store = useSbatchmanStore();
    store.name = "My Campaign";
    listMock.mockResolvedValueOnce([entry({ id: "new-id", name: "My Campaign" })]);

    const ok = await store.save();

    expect(ok).toBe(true);
    expect(createMock).toHaveBeenCalledWith("My Campaign", expect.any(Object));
    expect(updateMock).not.toHaveBeenCalled();
    expect(store.entryId).toBe("new-id");
    expect(store.isDirty).toBe(false);
    expect(store.notice).toContain("Saved");
  });

  it("save says so when the library stored the campaign under another name", async () => {
    createMock.mockResolvedValueOnce(entry({ id: "my-campaign-2", name: "My Campaign-2" }));
    const store = useSbatchmanStore();
    store.name = "My Campaign";
    listMock.mockResolvedValueOnce([entry({ id: "my-campaign-2", name: "My Campaign-2" })]);

    await store.save();

    expect(store.notice).toBe('Saved as "My Campaign-2" because the name "My Campaign" was taken.');
  });

  it("a renamed save moves the editor to the final name, clean, and a later save sends it", async () => {
    createMock.mockResolvedValueOnce(entry({ id: "my-campaign-2", name: "My Campaign-2" }));
    const store = useSbatchmanStore();
    store.name = "My Campaign";
    listMock.mockResolvedValueOnce([entry({ id: "my-campaign-2", name: "My Campaign-2" })]);

    await store.save();

    expect(store.name).toBe("My Campaign-2");
    expect(store.entryId).toBe("my-campaign-2");
    expect(store.isDirty).toBe(false);

    updateMock.mockResolvedValueOnce(entry({ id: "my-campaign-2", name: "My Campaign-2" }));
    listMock.mockResolvedValueOnce([]);
    await store.save();
    expect(updateMock).toHaveBeenCalledWith("my-campaign-2", "My Campaign-2", expect.any(Object));
  });

  it("save keeps the plain message when the name is kept", async () => {
    createMock.mockResolvedValueOnce(entry({ id: "new-id", name: "My Campaign" }));
    const store = useSbatchmanStore();
    store.name = "My Campaign";
    listMock.mockResolvedValueOnce([]);

    await store.save();

    expect(store.notice).toBe('Saved "My Campaign".');
  });

  it("save updates the existing entry once one is open", async () => {
    getMock.mockResolvedValueOnce(entry());
    const store = useSbatchmanStore();
    await store.open("a2a-baseline");

    updateMock.mockResolvedValueOnce(entry());
    listMock.mockResolvedValueOnce([entry()]);
    await store.save();

    expect(updateMock).toHaveBeenCalledWith("a2a-baseline", "a2a baseline", expect.any(Object));
    expect(createMock).not.toHaveBeenCalled();
  });

  it("save refuses an unnamed campaign", async () => {
    const store = useSbatchmanStore();
    store.name = "   ";

    const ok = await store.save();

    expect(ok).toBe(false);
    expect(store.error).toMatch(/name/i);
    expect(createMock).not.toHaveBeenCalled();
  });

  it("duplicateCampaign duplicates then opens the copy", async () => {
    duplicateMock.mockResolvedValueOnce(entry({ id: "a2a-baseline-2", name: "a2a baseline copy" }));
    listMock.mockResolvedValueOnce([entry(), entry({ id: "a2a-baseline-2" })]);
    getMock.mockResolvedValueOnce(entry({ id: "a2a-baseline-2", name: "a2a baseline copy" }));
    const store = useSbatchmanStore();

    await store.duplicateCampaign("a2a-baseline");

    expect(store.entryId).toBe("a2a-baseline-2");
    expect(store.notice).toContain("Duplicated");
  });

  it("removeCampaign resets to a new campaign if the open one was removed", async () => {
    getMock.mockResolvedValueOnce(entry());
    const store = useSbatchmanStore();
    await store.open("a2a-baseline");

    removeMock.mockResolvedValueOnce(undefined);
    listMock.mockResolvedValueOnce([]);
    await store.removeCampaign("a2a-baseline");

    expect(store.entryId).toBeNull();
    expect(store.name).toBe("campaign");
  });

  it("isDirty flips true after an edit and false again after a matching save", async () => {
    getMock.mockResolvedValueOnce(entry());
    const store = useSbatchmanStore();
    await store.open("a2a-baseline");
    expect(store.isDirty).toBe(false);

    store.variables.push({ name: "extra", values: ["1"] });
    expect(store.isDirty).toBe(true);

    updateMock.mockResolvedValueOnce(entry());
    listMock.mockResolvedValueOnce([]);
    await store.save();
    expect(store.isDirty).toBe(false);
  });

  it("isDirty flips true after a rename alone, even with the spec untouched", async () => {
    // Regression: the name lives outside `spec`, so the dirty-check must not
    // only diff `spec` — a rename with nothing else changed is still unsaved.
    getMock.mockResolvedValueOnce(entry());
    const store = useSbatchmanStore();
    await store.open("a2a-baseline");
    expect(store.isDirty).toBe(false);

    store.name = "a2a baseline (renamed)";
    expect(store.isDirty).toBe(true);
  });

  it("surfaces the backend error message on a failed save", async () => {
    createMock.mockRejectedValueOnce(new ApiError("Disk full.", 500));
    const store = useSbatchmanStore();
    store.name = "Whatever";

    const ok = await store.save();

    expect(ok).toBe(false);
    expect(store.error).toBe("Disk full.");
  });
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

  it("is part of the saved spec and marks the campaign dirty", async () => {
    createMock.mockResolvedValueOnce(entry({ id: "new-id", name: "c" }));
    listMock.mockResolvedValueOnce([]);
    const store = useSbatchmanStore();
    store.name = "c";
    store.configsFile = "cfg.yaml";
    expect(store.isDirty).toBe(true);
    await store.save();
    expect(createMock).toHaveBeenCalledWith(
      "c",
      expect.objectContaining({ configsFile: "cfg.yaml" }),
    );
    expect(store.isDirty).toBe(false);
  });

  it("survives opening a saved campaign and is cleared by New", async () => {
    getMock.mockResolvedValueOnce(
      entry({
        spec: {
          version: 1,
          variables: [],
          groups: [],
          configsFile: "saved.yaml",
        } as unknown as Record<string, unknown>,
      }),
    );
    const store = useSbatchmanStore();
    await store.open("a2a-baseline");
    expect(store.configsFile).toBe("saved.yaml");
    expect(store.isDirty).toBe(false);
    store.newCampaign();
    expect(store.configsFile).toBe("");
  });

  it("keeps the benchmark folder through save and open, empty for older campaigns", async () => {
    createMock.mockResolvedValueOnce(entry({ id: "new-id", name: "c" }));
    listMock.mockResolvedValueOnce([]);
    const store = useSbatchmanStore();
    store.name = "c";
    store.benchmark = "blink";
    await store.save();
    expect(createMock).toHaveBeenCalledWith("c", expect.objectContaining({ benchmark: "blink" }));

    getMock.mockResolvedValueOnce(
      entry({
        spec: { version: 1, variables: [], groups: [], benchmark: "qe" } as unknown as Record<
          string,
          unknown
        >,
      }),
    );
    await store.open("a2a-baseline");
    expect(store.benchmark).toBe("qe");
    expect(store.isDirty).toBe(false);

    getMock.mockResolvedValueOnce(entry());
    await store.open("a2a-baseline");
    expect(store.benchmark).toBe("");
  });

  it("is empty for a saved campaign that predates the field", async () => {
    getMock.mockResolvedValueOnce(entry());
    const store = useSbatchmanStore();
    store.configsFile = "leftover.yaml";
    await store.open("a2a-baseline");
    expect(store.configsFile).toBe("");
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
    writeMock.mockResolvedValueOnce({ path: "/umbrella/x.yaml" } as never);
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

describe("sbatchman store: older saved specs and stale write results", () => {
  it("open() fills in fields an older saved spec does not have", async () => {
    // A spec saved before env/variables/draft options existed.
    getMock.mockResolvedValueOnce({
      id: "old",
      name: "old campaign",
      updated_at: "2026-09-01T00:00:00+00:00",
      spec: {
        groups: [{ tag: "t", draft: { numnodes: "2", experiments: [{ name: "run" }] } }],
      },
    });
    const store = useSbatchmanStore();

    await store.open("old");

    expect(store.error).toBeNull();
    expect(store.variables).toEqual([]);
    const g = store.groups[0];
    expect(g.configName).toBe("");
    expect(g.variables).toEqual([]);
    expect(g.draft.options).toEqual(emptyDraft().options);
    expect(g.draft.experiments[0].apps).toEqual([]);
    expect(typeof store.yaml).toBe("string");
  });

  it("a campaign saved with a configsPath still opens; the value is ignored and dropped on save", async () => {
    getMock.mockResolvedValueOnce(
      entry({ spec: { ...entry().spec, configsPath: "x.yaml" } as Record<string, unknown> }),
    );
    updateMock.mockResolvedValueOnce(entry());
    const store = useSbatchmanStore();

    await store.open("a2a-baseline");

    expect(store.error).toBeNull();
    expect(store.yaml).not.toMatch(/configs/);
    expect(store.yaml).not.toContain("x.yaml");
    expect(await store.save()).toBe(true);
    const sentSpec = updateMock.mock.calls[0][2] as Record<string, unknown>;
    expect(sentSpec).not.toHaveProperty("configsPath");
  });

  it("a group saved with no experiment gets one, so the editor has something to show", async () => {
    getMock.mockResolvedValueOnce(entry({ spec: { groups: [{ tag: "t" }] } }));
    const store = useSbatchmanStore();

    await store.open("a2a-baseline");

    expect(store.error).toBeNull();
    expect(store.groups[0].tag).toBe("t");
    expect(store.groups[0].draft.experiments).toHaveLength(1);
  });

  it("newCampaign and open clear the last write result", async () => {
    writeMock.mockResolvedValue({ remote_path: "/r/x.yaml", local_path: "/l/x.yaml" } as never);
    const store = useSbatchmanStore();
    store.lastWrite = { remote_path: "/r/x.yaml", local_path: "/l/x.yaml" } as never;
    store.newCampaign();
    expect(store.lastWrite).toBeNull();

    store.lastWrite = { remote_path: "/r/x.yaml", local_path: "/l/x.yaml" } as never;
    getMock.mockResolvedValueOnce(entry());
    await store.open("a2a-baseline");
    expect(store.lastWrite).toBeNull();
  });
});

describe("sbatchman store: campaign format version", () => {
  it("save stores version 1 in the spec", async () => {
    createMock.mockResolvedValueOnce(entry());
    const store = useSbatchmanStore();
    store.name = "a2a baseline";
    await store.save();
    const sentSpec = createMock.mock.calls[0][1] as Record<string, unknown>;
    expect(sentSpec.version).toBe(1);
  });

  it("a spec saved before the version field opens, and is saved back as version 1", async () => {
    getMock.mockResolvedValueOnce(entry());
    updateMock.mockResolvedValueOnce(entry());
    const store = useSbatchmanStore();
    await store.open("a2a-baseline");
    expect(store.error).toBeNull();
    await store.save();
    const sentSpec = updateMock.mock.calls[0][2] as Record<string, unknown>;
    expect(sentSpec.version).toBe(1);
  });

  it("each job's config.json carries the engine config format version", async () => {
    getMock.mockResolvedValueOnce(entry());
    const store = useSbatchmanStore();
    await store.open("a2a-baseline");
    expect(store.yaml).toContain(`"schema_version": ${CONFIG_SCHEMA_VERSION}`);
  });

  it("a campaign saved by a newer dashboard is refused, not half-loaded", async () => {
    const newer = entry();
    (newer.spec as Record<string, unknown>).version = 2;
    (newer.spec as Record<string, unknown>).variables = [
      { name: "from_the_future", values: ["1"] },
    ];
    getMock.mockResolvedValueOnce(newer);
    const store = useSbatchmanStore();
    await store.open("a2a-baseline");
    expect(store.error).toMatch(/newer.*crab update/);
    expect(store.variables).not.toEqual([{ name: "from_the_future", values: ["1"] }]);
  });

  it("a campaign saved with the dropped reference fields still loads, and they are ignored", async () => {
    // Campaigns saved before the dashboard dropped the CRAB root, CRAB_SYSTEM and
    // env fields still carry them. They feed nothing, so loading drops them silently.
    const old = entry();
    Object.assign(old.spec, {
      crabRoot: "/leonardo/home/user/CRAB",
      system: "leonardo",
      env: [{ key: "NCCL_DEBUG", value: "INFO" }],
    });
    getMock.mockResolvedValueOnce(old);
    getMock.mockResolvedValueOnce(entry());
    const withKeys = useSbatchmanStore();
    await withKeys.open("a2a-baseline");
    expect(withKeys.error).toBeNull();
    const yamlWithKeys = withKeys.yaml;

    // The same campaign without the keys generates the same YAML.
    setActivePinia(createPinia());
    const without = useSbatchmanStore();
    await without.open("a2a-baseline");
    expect(yamlWithKeys).toBe(without.yaml);

    // Saving writes a spec that no longer holds them.
    updateMock.mockResolvedValueOnce(entry());
    listMock.mockResolvedValueOnce([entry()]);
    expect(await withKeys.save()).toBe(true);
    const sent = updateMock.mock.calls[0][2] as Record<string, unknown>;
    expect(sent).not.toHaveProperty("crabRoot");
    expect(sent).not.toHaveProperty("system");
    expect(sent).not.toHaveProperty("env");
    expect(Object.keys(sent).sort()).toEqual([
      "benchmark",
      "configsFile",
      "groups",
      "keepRunFiles",
      "saveAppOutput",
      "variables",
      "version",
    ]);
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

  it("are saved in the spec and read back", async () => {
    const store = useSbatchmanStore();
    store.keepRunFiles = false;
    store.saveAppOutput = false;
    createMock.mockResolvedValueOnce(entry({ id: "new-id", name: "c" }));
    listMock.mockResolvedValueOnce([]);
    store.name = "c";
    expect(await store.save()).toBe(true);
    const sent = createMock.mock.calls[0][1] as unknown as Record<string, unknown>;
    expect(sent.keepRunFiles).toBe(false);
    expect(sent.saveAppOutput).toBe(false);

    setActivePinia(createPinia());
    getMock.mockResolvedValueOnce(entry({ spec: sent }));
    const reopened = useSbatchmanStore();
    await reopened.open("new-id");
    expect(reopened.keepRunFiles).toBe(false);
    expect(reopened.saveAppOutput).toBe(false);
    expect(reopened.isDirty).toBe(false);
  });

  it("load as true from a spec that predates them, and New resets them", async () => {
    getMock.mockResolvedValueOnce(entry());
    const store = useSbatchmanStore();
    store.keepRunFiles = false;
    store.saveAppOutput = false;
    await store.open("a2a-baseline");
    expect(store.keepRunFiles).toBe(true);
    expect(store.saveAppOutput).toBe(true);
    store.keepRunFiles = false;
    store.newCampaign();
    expect(store.keepRunFiles).toBe(true);
    expect(store.saveAppOutput).toBe(true);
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
