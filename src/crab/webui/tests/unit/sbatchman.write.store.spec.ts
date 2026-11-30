/**
 * The write block's state on the sbatchman store, now local (ADR-048): why Write files is
 * disabled (problems, no umbrella, folder) and the outcome of a write into the umbrella clone.
 * Mocks the API client, the true I/O boundary.
 */
import { createPinia, setActivePinia } from "pinia";
import { nextTick } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api/client", () => ({
  api: {
    umbrella: { info: vi.fn(), write: vi.fn() },
    local: { benchmarks: vi.fn().mockRejectedValue(new Error("no catalog in this spec")) },
    sbatchman: { campaigns: {} },
  },
  ApiError: class ApiError extends Error {},
}));

import { api, ApiError } from "@/api/client";
import type { UmbrellaInfo } from "@/api/types";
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
  clusters: [{ name: "leonardo", configs: ["crab_run_{nodes}"] }],
  configs_names: ["crab_run_{nodes}"],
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

async function writableStore() {
  infoMock.mockResolvedValue(UMBRELLA);
  const store = useSbatchmanStore();
  makeWritable(store);
  await store.loadUmbrella();
  return store;
}

beforeEach(() => {
  setActivePinia(createPinia());
  infoMock.mockReset();
  writeMock.mockReset();
});

describe("write block", () => {
  it("blocks on the problem count while the jobs file has issues", async () => {
    infoMock.mockResolvedValue(UMBRELLA);
    const store = useSbatchmanStore();
    await store.loadUmbrella();

    expect(store.issues.length).toBeGreaterThan(0);
    expect(store.writeBlock).toEqual({ kind: "issues", count: store.issues.length });
    expect(store.canWrite).toBe(false);
  });

  it("blocks on the missing umbrella once the jobs file is clean, with the reason", () => {
    const store = useSbatchmanStore();
    makeWritable(store);

    expect(store.issues).toEqual([]);
    expect(store.writeBlock).toMatchObject({ kind: "no-umbrella" });
    expect(store.canWrite).toBe(false);
  });

  it("carries the server's reason when the umbrella was not found", async () => {
    infoMock.mockResolvedValue({
      ...UMBRELLA,
      ok: false,
      reason: "This is not an umbrella folder. Start crab web from the umbrella folder.",
      root: "",
    });
    const store = useSbatchmanStore();
    makeWritable(store);
    await store.loadUmbrella();

    expect(store.writeBlock).toEqual({
      kind: "no-umbrella",
      message: "This is not an umbrella folder. Start crab web from the umbrella folder.",
    });
  });

  it("reads a failed lookup as no umbrella, with the error as the reason and no banner", async () => {
    infoMock.mockRejectedValue(Object.assign(new ApiError("boom"), { code: "x", status: 500 }));
    const store = useSbatchmanStore();
    await store.loadUmbrella();

    expect(store.isUmbrella).toBe(false);
    expect(store.umbrella?.reason).toBe("boom");
    expect(store.error).toBeNull();
  });

  it("does not block when there is an umbrella and no problem", async () => {
    const store = await writableStore();

    expect(store.writeBlock).toBeNull();
    expect(store.canWrite).toBe(true);
  });

  it("cannot write while busy", async () => {
    const store = await writableStore();
    store.busy = true;

    expect(store.writeBlock).toBeNull();
    expect(store.canWrite).toBe(false);
  });

  it("refuses to write without an umbrella and says why", async () => {
    const store = useSbatchmanStore();
    makeWritable(store);

    expect(await store.write()).toBe(false);

    expect(writeMock).not.toHaveBeenCalled();
    expect(store.error).toContain("source env.sh");
  });
});

describe("write result", () => {
  const result = {
    path: "/home/u/umbrella/benchmarks/blink/campaign.yaml",
    relative_path: "benchmarks/blink/campaign.yaml",
    folder: "blink",
    file: "campaign.yaml",
    new_folder: false,
  };

  function conflict(): Error {
    return Object.assign(new ApiError("benchmarks/blink/campaign.yaml already exists."), {
      code: "conflict",
      status: 409,
    });
  }

  it("is kept after a successful write", async () => {
    writeMock.mockResolvedValue(result);
    const store = await writableStore();

    expect(await store.write()).toBe(true);
    await nextTick();

    expect(store.lastWrite).toEqual(result);
    expect(store.needsOverwrite).toBe(false);
  });

  it("sends the folder, the name and the YAML, overwrite off by default", async () => {
    writeMock.mockResolvedValue(result);
    const store = await writableStore();
    await store.write();

    expect(writeMock).toHaveBeenCalledWith("blink", store.name, store.yaml, false);
  });

  it("sends the folder the user typed, trimmed", async () => {
    writeMock.mockResolvedValue({ ...result, folder: "mine", new_folder: true });
    const store = await writableStore();
    store.benchmark = " mine ";
    await store.write();

    expect(writeMock).toHaveBeenCalledWith("mine", store.name, store.yaml, false);
  });

  it("is cleared when the jobs file YAML changes afterwards", async () => {
    writeMock.mockResolvedValue(result);
    const store = await writableStore();
    await store.write();

    store.groups[0].draft.numnodes = "4";
    await nextTick();

    expect(store.lastWrite).toBeNull();
  });

  it("is cleared when the jobs file is renamed", async () => {
    writeMock.mockResolvedValue(result);
    const store = await writableStore();
    await store.write();

    store.name = "another name";
    await nextTick();

    expect(store.lastWrite).toBeNull();
  });

  it("is cleared when the folder changes", async () => {
    writeMock.mockResolvedValue(result);
    const store = await writableStore();
    await store.write();

    store.benchmark = "qe";
    await nextTick();

    expect(store.lastWrite).toBeNull();
  });

  it("turns a 409 into a replace question instead of an error", async () => {
    writeMock.mockRejectedValueOnce(conflict());
    const store = await writableStore();

    expect(await store.write()).toBe(false);

    expect(store.needsOverwrite).toBe(true);
    expect(store.error).toBeNull();
    expect(store.lastWrite).toBeNull();
  });

  it("re-sends the same write with overwrite on when the user agrees", async () => {
    writeMock.mockRejectedValueOnce(conflict());
    writeMock.mockResolvedValueOnce(result);
    const store = await writableStore();
    await store.write();

    expect(await store.write({ overwrite: true })).toBe(true);

    expect(writeMock).toHaveBeenLastCalledWith("blink", store.name, store.yaml, true);
    expect(store.needsOverwrite).toBe(false);
    expect(store.lastWrite).toEqual(result);
  });

  it("drops the replace question when the YAML changes", async () => {
    writeMock.mockRejectedValueOnce(conflict());
    const store = await writableStore();
    await store.write();

    store.groups[0].draft.numnodes = "4";
    await nextTick();

    expect(store.needsOverwrite).toBe(false);
  });

  it("drops the replace question when the folder changes", async () => {
    writeMock.mockRejectedValueOnce(conflict());
    const store = await writableStore();
    await store.write();
    expect(store.needsOverwrite).toBe(true);

    store.benchmark = "qe";
    await nextTick();

    expect(store.needsOverwrite).toBe(false);
  });

  it("does not replace for a jobs file other than the one the 409 belonged to", async () => {
    writeMock.mockRejectedValueOnce(conflict());
    writeMock.mockResolvedValueOnce(result);
    const store = await writableStore();
    await store.write();

    // Edited, and Replace pressed before the watcher in the store has run.
    store.groups[0].draft.numnodes = "4";
    await store.write({ overwrite: true });

    expect(writeMock).toHaveBeenLastCalledWith("blink", store.name, store.yaml, false);
  });

  /** A write that stays in flight until the returned function settles it. */
  type Outcome = { ok: true } | { ok: false; err: Error };
  function pendingWrite(): (o: Outcome) => void {
    let finish: (o: Outcome) => void = () => {};
    writeMock.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          finish = (o) => (o.ok ? resolve(result) : reject(o.err));
        }),
    );
    return (o) => finish(o);
  }

  it("discards a success that arrives after the jobs file was edited", async () => {
    const store = await writableStore();
    const finish = pendingWrite();
    const done = store.write();
    store.groups[0].draft.numnodes = "4";
    await nextTick();
    finish({ ok: true });

    expect(await done).toBe(false);

    expect(store.lastWrite).toBeNull();
    expect(store.busy).toBe(false);
  });

  it("discards a 409 that arrives after the jobs file was renamed", async () => {
    const store = await writableStore();
    const finish = pendingWrite();
    const done = store.write();
    store.name = "another name";
    await nextTick();
    finish({ ok: false, err: conflict() });
    await done;

    expect(store.needsOverwrite).toBe(false);
    expect(store.error).toBeNull();
  });

  it("discards an error that arrives after the folder was changed", async () => {
    const store = await writableStore();
    const finish = pendingWrite();
    const done = store.write();
    store.benchmark = "qe";
    await nextTick();
    finish({ ok: false, err: new Error("boom") });
    await done;

    expect(store.error).toBeNull();
    expect(store.lastWrite).toBeNull();
  });

  it("still shows any other error as before", async () => {
    writeMock.mockRejectedValueOnce(
      Object.assign(new ApiError("The jobs file has no `jobs` section."), {
        code: "input_error",
        status: 422,
      }),
    );
    const store = await writableStore();

    expect(await store.write()).toBe(false);

    expect(store.error).toBe("The jobs file has no `jobs` section.");
    expect(store.needsOverwrite).toBe(false);
  });
});
