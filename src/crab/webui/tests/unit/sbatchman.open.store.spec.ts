/**
 * Open and Save on the jobs file store: the list of the clone's files with the reason an unreadable
 * one is refused, opening a file into the editor, the dirty check against the last open or save,
 * and saving the open file without the replace question. Mocks the API client.
 */
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api/client", () => ({
  api: {
    umbrella: { info: vi.fn(), write: vi.fn(), jobsFiles: vi.fn(), readJobsFile: vi.fn() },
    local: { benchmarks: vi.fn().mockRejectedValue(new Error("no catalog in this spec")) },
  },
  ApiError: class ApiError extends Error {
    code?: string;
    constructor(message: string, code?: string) {
      super(message);
      this.code = code;
    }
  },
}));

import { ApiError, api } from "@/api/client";
import type { JobsFileWritten, UmbrellaInfo } from "@/api/types";
import { emptyApp, toConfig } from "@/lib/config";
import { composeCampaignYaml, type SbatchmanCampaign } from "@/lib/sbatchman";
import { useSbatchmanStore } from "@/stores/sbatchman";

const infoMock = vi.mocked(api.umbrella.info);
const writeMock = vi.mocked(api.umbrella.write);
const listMock = vi.mocked(api.umbrella.jobsFiles);
const readMock = vi.mocked(api.umbrella.readJobsFile);

const UMBRELLA: UmbrellaInfo = {
  ok: true,
  reason: "",
  root: "/home/u/umbrella",
  template: "configs/clusters.yaml",
  configs_ref: "../../configs/clusters.yaml",
  benchmarks: ["blink", "qe"],
  clusters: [],
  configs_names: [],
};

/** A jobs file the editor wrote: one group, one app. */
function jobsYaml(tag = "pilot"): string {
  const store = useSbatchmanStore();
  const g = store.groups[0];
  g.tag = tag;
  g.configName = "crab_run";
  g.draft.numnodes = "2";
  const app = emptyApp();
  app.path = "blink/alltoall/alltoall_b.py";
  g.draft.experiments[0].apps.push(app);
  const campaign: SbatchmanCampaign = {
    configsFile: "../../configs/clusters.yaml",
    variables: [{ name: "nodes", values: [2, 4] }],
    groups: [{ tag, configName: "crab_run", variables: [], config: toConfig(g.draft) }],
  };
  store.newCampaign();
  return composeCampaignYaml(campaign);
}

function written(folder: string, file: string, newFolder = false): JobsFileWritten {
  return {
    path: `/home/u/umbrella/benchmarks/${folder}/${file}`,
    relative_path: `benchmarks/${folder}/${file}`,
    folder,
    file,
    new_folder: newFolder,
  };
}

function makeWritable(store: ReturnType<typeof useSbatchmanStore>): void {
  const g = store.groups[0];
  g.tag = "pilot";
  g.configName = "crab_run";
  g.draft.numnodes = "2";
  const app = emptyApp();
  app.path = "blink/alltoall/alltoall_b.py";
  g.draft.experiments[0].apps.push(app);
}

beforeEach(() => {
  setActivePinia(createPinia());
  infoMock.mockReset();
  infoMock.mockResolvedValue(UMBRELLA);
  writeMock.mockReset();
  listMock.mockReset();
  readMock.mockReset();
});

describe("loadFiles", () => {
  it("lists the clone's files and gives each unreadable one its reason", async () => {
    setActivePinia(createPinia());
    const good = jobsYaml();
    listMock.mockResolvedValueOnce([
      { folder: "blink", file: "pilot.yaml", size: good.length },
      { folder: "blink", file: "hand-edited.yaml", size: 20 },
      { folder: "qe", file: "Big_Run.yaml", size: 10 },
      { folder: "qe", file: "gone.yaml", size: 10 },
    ]);
    readMock.mockImplementation(async (folder, file) => {
      if (file === "gone.yaml") throw new ApiError("The file is not there.", "not_found");
      const text = file === "hand-edited.yaml" ? "jobs:\n  - tag: x\n    command: run\n" : good;
      return { folder, file, text };
    });
    const store = useSbatchmanStore();
    await store.loadFiles();

    const by = Object.fromEntries(store.files.map((f) => [f.file, f.reason]));
    expect(by["pilot.yaml"]).toBeNull();
    expect(by["hand-edited.yaml"]).toMatch(/has no preprocess script/);
    expect(by["Big_Run.yaml"]).toMatch(/not one the editor writes.*big-run\.yaml/);
    expect(by["gone.yaml"]).toBe("The file is not there.");
    expect(store.filesBusy).toBe(false);
  });
});

describe("openFile", () => {
  it("loads the file, names the jobs file after it and starts clean", async () => {
    setActivePinia(createPinia());
    const text = jobsYaml("opened_{nodes}");
    readMock.mockResolvedValueOnce({ folder: "qe", file: "pilot.yaml", text });
    const store = useSbatchmanStore();
    await store.loadUmbrella();
    store.configsFile = "leftover.yaml";

    expect(await store.openFile("qe", "pilot.yaml")).toBe(true);

    expect(store.name).toBe("pilot");
    expect(store.benchmark).toBe("qe");
    expect(store.configsFile).toBe("../../configs/clusters.yaml");
    expect(store.groups).toHaveLength(1);
    expect(store.groups[0].tag).toBe("opened_{nodes}");
    expect(store.variables).toEqual([{ name: "nodes", values: [2, 4] }]);
    expect(store.openedFile).toEqual({ folder: "qe", file: "pilot.yaml" });
    expect(store.isDirty).toBe(false);
    expect(store.error).toBeNull();
    store.groups[0].tag = "edited";
    expect(store.isDirty).toBe(true);
  });

  it("refuses a file the editor cannot hold and leaves the editor as it was", async () => {
    readMock.mockResolvedValueOnce({
      folder: "blink",
      file: "hand.yaml",
      text: `configs: x.yaml\nextra: 1\njobs: []\n`,
    });
    const store = useSbatchmanStore();
    store.groups[0].tag = "mine";

    expect(await store.openFile("blink", "hand.yaml")).toBe(false);

    expect(store.error).toMatch(/Cannot open benchmarks\/blink\/hand\.yaml: .*"extra" key/);
    expect(store.groups[0].tag).toBe("mine");
    expect(store.openedFile).toBeNull();
  });

  it("refuses a file whose name the editor would change on save", async () => {
    readMock.mockResolvedValueOnce({ folder: "blink", file: "My File.yaml", text: jobsYaml() });
    const store = useSbatchmanStore();
    expect(await store.openFile("blink", "My File.yaml")).toBe(false);
    expect(store.error).toMatch(/my-file\.yaml/);
  });

  it("reports a read that fails", async () => {
    readMock.mockRejectedValueOnce(new ApiError("No such file.", "not_found"));
    const store = useSbatchmanStore();
    expect(await store.openFile("blink", "pilot.yaml")).toBe(false);
    expect(store.error).toBe("No such file.");
  });
});

describe("saving", () => {
  async function opened() {
    const text = jobsYaml();
    readMock.mockResolvedValueOnce({ folder: "blink", file: "pilot.yaml", text });
    const store = useSbatchmanStore();
    await store.loadUmbrella();
    await store.openFile("blink", "pilot.yaml");
    return store;
  }

  it("replaces the open file without the replace question", async () => {
    const store = await opened();
    store.groups[0].draft.numnodes = "4";
    writeMock.mockResolvedValueOnce(written("blink", "pilot.yaml"));

    expect(await store.write()).toBe(true);

    expect(writeMock).toHaveBeenCalledWith("blink", "pilot", expect.any(String), true);
    expect(store.needsOverwrite).toBe(false);
    expect(store.isDirty).toBe(false);
  });

  it("asks before replacing a file that was not opened or saved here", async () => {
    const store = await opened();
    store.name = "other";
    writeMock.mockRejectedValueOnce(new ApiError("exists", "conflict"));

    expect(await store.write()).toBe(false);

    expect(writeMock).toHaveBeenCalledWith("blink", "other", expect.any(String), false);
    expect(store.needsOverwrite).toBe(true);
  });

  it("a new jobs file becomes the open file once it is saved", async () => {
    const store = useSbatchmanStore();
    await store.loadUmbrella();
    makeWritable(store);
    store.name = "fresh";
    writeMock.mockResolvedValueOnce(written("blink", "fresh.yaml", true));

    expect(await store.write()).toBe(true);
    expect(store.openedFile).toEqual({ folder: "blink", file: "fresh.yaml" });
    expect(store.isDirty).toBe(false);

    store.groups[0].draft.numnodes = "8";
    expect(store.isDirty).toBe(true);
    writeMock.mockResolvedValueOnce(written("blink", "fresh.yaml"));
    expect(await store.write()).toBe(true);
    expect(writeMock).toHaveBeenLastCalledWith("blink", "fresh", expect.any(String), true);
    expect(store.isDirty).toBe(false);
  });

  it("a rename after opening is a different file: no silent replace", async () => {
    const store = await opened();
    store.name = "renamed";
    writeMock.mockResolvedValueOnce(written("blink", "renamed.yaml"));
    await store.write();
    expect(writeMock).toHaveBeenCalledWith("blink", "renamed", expect.any(String), false);
  });

  it("New forgets the open file and is not dirty", async () => {
    const store = await opened();
    store.newCampaign();
    expect(store.openedFile).toBeNull();
    expect(store.name).toBe("jobs");
    expect(store.isDirty).toBe(false);
  });
});
