/**
 * Wrappers store, per target, with the API client mocked (the I/O boundary).
 */
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api/client", () => ({
  api: {
    wrappers: {
      list: vi.fn(),
      show: vi.fn(),
      status: vi.fn(),
      pull: vi.fn(),
      importBinary: vi.fn(),
      source: vi.fn(),
      test: vi.fn(),
      saveSource: vi.fn(),
    },
  },
  ApiError: class ApiError extends Error {
    code = "";
    detail?: string;
  },
}));

import { ApiError, api } from "@/api/client";
import type {
  PullResult,
  WrapperEntry,
  WrapperSummary,
  WrappersResult,
  WrapperTestResult,
} from "@/api/types";
import { useProgressStore } from "@/stores/progress";
import { useWrappersStore } from "@/stores/wrappers";

import { clone, entry } from "./wrapperFixtures";

function list(...wrappers: WrapperEntry[]): WrappersResult {
  return { schema: 2, search_path: ["/x"], wrappers };
}

function apiError(code: string, message: string, detail?: string): Error {
  // The mock ApiError takes the message only (the real one takes the envelope).
  const e = new (ApiError as unknown as new (m: string) => Error)(message) as Error & {
    code: string;
    detail?: string;
  };
  e.code = code;
  e.detail = detail;
  return e;
}

function fakeStorage(initial: Record<string, string> = {}, broken = false) {
  const data = { ...initial };
  return {
    data,
    getItem: (k: string) => {
      if (broken) throw new Error("denied");
      return k in data ? data[k] : null;
    },
    setItem: (k: string, v: string) => {
      if (broken) throw new Error("denied");
      data[k] = v;
    },
  };
}

describe("registered only", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is on by default, also where there is no storage at all", () => {
    expect(useWrappersStore().registeredOnly).toBe(true);
  });

  it("remembers the choice for the next visit", () => {
    const storage = fakeStorage();
    vi.stubGlobal("localStorage", storage);
    useWrappersStore().setRegisteredOnly(false);
    expect(Object.values(storage.data)).toEqual(["off"]);
    setActivePinia(createPinia());
    expect(useWrappersStore().registeredOnly).toBe(false);
    useWrappersStore().setRegisteredOnly(true);
    setActivePinia(createPinia());
    expect(useWrappersStore().registeredOnly).toBe(true);
  });

  it("still works when the browser refuses storage", () => {
    vi.stubGlobal("localStorage", fakeStorage({}, true));
    const store = useWrappersStore();
    expect(store.registeredOnly).toBe(true);
    store.setRegisteredOnly(false);
    expect(store.registeredOnly).toBe(false);
  });
});

describe("wrappers store, per target", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    for (const fn of Object.values(api.wrappers)) vi.mocked(fn).mockReset();
  });

  it("loads a target's list and keeps loading and errors per target", async () => {
    let seenLoading = false;
    const store = useWrappersStore();
    vi.mocked(api.wrappers.list).mockImplementationOnce(async () => {
      seenLoading = store.listLoading.local === true;
      return list(entry("a/1.py", "missing"));
    });
    await store.loadList("local");
    expect(api.wrappers.list).toHaveBeenCalledWith("local");
    expect(seenLoading).toBe(true);
    expect(store.listLoading.local).toBe(false);
    expect(store.lists.local.wrappers).toHaveLength(1);
    expect(store.listError.local).toBeUndefined();

    vi.mocked(api.wrappers.list).mockRejectedValueOnce(
      apiError("crab_outdated", "Update crab on leo.", "unknown command"),
    );
    await store.loadList("leo");
    expect(store.listError.leo).toEqual({
      code: "crab_outdated",
      message: "Update crab on leo.",
      detail: "unknown command",
    });
    expect(store.lists.leo).toBeUndefined();
    expect(store.lists.local.wrappers).toHaveLength(1);
  });

  it("keeps the old list when a reload fails, and clears the error on success", async () => {
    const store = useWrappersStore();
    vi.mocked(api.wrappers.list).mockResolvedValueOnce(list(entry("a/1.py", "missing")));
    await store.loadList("leo");
    vi.mocked(api.wrappers.list).mockRejectedValueOnce(
      apiError("connection_error", "Not connected."),
    );
    await store.loadList("leo");
    expect(store.listError.leo?.code).toBe("connection_error");
    expect(store.lists.leo.wrappers).toHaveLength(1);

    vi.mocked(api.wrappers.list).mockResolvedValueOnce(list());
    await store.loadList("leo");
    expect(store.listError.leo).toBeUndefined();
    expect(store.lists.leo.wrappers).toHaveLength(0);
  });

  it("stores a non-ApiError as code unexpected", async () => {
    vi.mocked(api.wrappers.status).mockRejectedValueOnce(new TypeError("boom"));
    const store = useWrappersStore();
    await store.loadStatus("local");
    expect(store.statusError.local?.code).toBe("unexpected");
  });

  it("loads the status and one wrapper's summary under their own keys", async () => {
    const summary = { relpath: "a/1.py", loadable: true } as WrapperSummary;
    vi.mocked(api.wrappers.status).mockResolvedValueOnce(clone());
    vi.mocked(api.wrappers.show).mockResolvedValueOnce(summary);
    const store = useWrappersStore();
    await store.loadStatus("leo");
    await store.loadShow("leo", "a/1.py");
    expect(api.wrappers.show).toHaveBeenCalledWith("leo", "a/1.py");
    expect(store.statuses.leo.state).toBe("up to date");
    expect(store.summaries["leo:a/1.py"]).toEqual(summary);
    expect(store.summaryLoading["leo:a/1.py"]).toBe(false);

    vi.mocked(api.wrappers.show).mockRejectedValueOnce(apiError("not_found", "No such wrapper."));
    await store.loadShow("leo", "a/1.py");
    expect(store.summaryError["leo:a/1.py"]?.code).toBe("not_found");
    expect(store.summaries["leo:a/1.py"]).toEqual(summary);
  });

  it("loads a wrapper's source under its own key and keeps it when a reload fails", async () => {
    const source = { relpath: "a/1.py", code: { text: "x = 1\n", truncated: false } };
    const store = useWrappersStore();
    let seenLoading = false;
    vi.mocked(api.wrappers.source).mockImplementationOnce(async () => {
      seenLoading = store.sourceLoading["leo:a/1.py"] === true;
      return source;
    });
    await store.loadSource("leo", "a/1.py");
    expect(seenLoading).toBe(true);
    expect(api.wrappers.source).toHaveBeenCalledWith("leo", "a/1.py");
    expect(store.sources["leo:a/1.py"]).toEqual(source);
    expect(store.sourceLoading["leo:a/1.py"]).toBe(false);

    vi.mocked(api.wrappers.source).mockRejectedValueOnce(
      apiError("crab_outdated", "Update crab on leo."),
    );
    await store.loadSource("leo", "a/1.py");
    expect(store.sourceError["leo:a/1.py"]?.code).toBe("crab_outdated");
    expect(store.sources["leo:a/1.py"]).toEqual(source);
    // A reload that works clears the error.
    vi.mocked(api.wrappers.source).mockResolvedValueOnce(source);
    await store.loadSource("leo", "a/1.py");
    expect(store.sourceError["leo:a/1.py"]).toBeUndefined();
  });

  it("runs the tests of the wrapper's app and keeps the result per target and app", async () => {
    const result: WrapperTestResult = {
      schema: 2,
      failed: 0,
      results: [{ status: "PASS", label: "blink/one", detail: "", wrapper: "blink/a.py" }],
    };
    const store = useWrappersStore();
    let seenTesting = false;
    vi.mocked(api.wrappers.test).mockImplementationOnce(async () => {
      seenTesting = store.testing["leo:blink"] === true;
      return result;
    });
    await store.runTest("leo", "blink/alltoall/a.py");
    expect(seenTesting).toBe(true);
    expect(api.wrappers.test).toHaveBeenCalledWith("leo", "blink");
    expect(store.tests["leo:blink"]).toEqual(result);
    expect(store.testing["leo:blink"]).toBe(false);

    vi.mocked(api.wrappers.test).mockRejectedValueOnce(apiError("timeout", "Took too long."));
    await store.runTest("leo", "blink/b.py");
    expect(store.testError["leo:blink"]?.code).toBe("timeout");
    expect(store.tests["leo:blink"]).toEqual(result);
  });

  it("does not run a test for a top-level wrapper, which has no app folder", async () => {
    const store = useWrappersStore();
    await store.runTest("local", "top.py");
    expect(api.wrappers.test).not.toHaveBeenCalled();
  });

  it("pulls, then reloads the status and the list", async () => {
    const result: PullResult = {
      schema: 2,
      dir: "/h/w",
      action: "updated",
      old: "aaa",
      new: "bbb",
    };
    vi.mocked(api.wrappers.status).mockResolvedValue(clone());
    vi.mocked(api.wrappers.list).mockResolvedValue(list());
    const store = useWrappersStore();
    let seenPulling = false;
    vi.mocked(api.wrappers.pull).mockImplementationOnce(async () => {
      seenPulling = store.pulling.leo === true;
      return result;
    });
    const ok = await store.pull("leo");
    expect(ok).toBe(true);
    expect(seenPulling).toBe(true);
    expect(store.pulling.leo).toBe(false);
    expect(store.lastPull.leo).toEqual(result);
    expect(api.wrappers.status).toHaveBeenCalledWith("leo");
    expect(api.wrappers.list).toHaveBeenCalledWith("leo");
  });

  it("keeps a refused pull's error and does not reload", async () => {
    vi.mocked(api.wrappers.pull).mockRejectedValueOnce(
      apiError("conflict", "Local edits block the pull.", "a.py"),
    );
    const store = useWrappersStore();
    const ok = await store.pull("local");
    expect(ok).toBe(false);
    expect(store.pullError.local).toEqual({
      code: "conflict",
      message: "Local edits block the pull.",
      detail: "a.py",
    });
    expect(store.pulling.local).toBe(false);
    expect(store.lastPull.local).toBeUndefined();
    expect(api.wrappers.status).not.toHaveBeenCalled();
    expect(api.wrappers.list).not.toHaveBeenCalled();
  });

  const body = { id: "b", binary: "/opt/b", pre_run: [], launcher: "" as const };

  it("imports a binary on a target, then reloads its list and a loaded summary", async () => {
    vi.mocked(api.wrappers.list).mockResolvedValue(list(entry("a/1.py", "receipt")));
    vi.mocked(api.wrappers.show).mockResolvedValue({ relpath: "a/1.py" } as WrapperSummary);
    vi.mocked(api.wrappers.importBinary).mockResolvedValue({ schema: 2, receipt: { id: "b" } });
    const store = useWrappersStore();
    await store.loadShow("leo", "a/1.py");
    vi.mocked(api.wrappers.show).mockClear();

    const ok = await store.importBinaryOn("leo", "a/1.py", body);
    expect(ok).toBe(true);
    expect(api.wrappers.importBinary).toHaveBeenCalledWith("leo", body);
    expect(store.lists.leo.wrappers[0].binary.status).toBe("receipt");
    expect(api.wrappers.show).toHaveBeenCalledWith("leo", "a/1.py");
    expect(store.importing["leo:a/1.py"]).toBe(false);
    expect(store.importError["leo:a/1.py"]).toBeUndefined();
  });

  it("does not load a summary nobody asked for after an import", async () => {
    vi.mocked(api.wrappers.list).mockResolvedValue(list());
    vi.mocked(api.wrappers.importBinary).mockResolvedValue({ schema: 2, receipt: {} });
    const store = useWrappersStore();
    await store.importBinaryOn("local", "a/1.py", body);
    expect(api.wrappers.show).not.toHaveBeenCalled();
  });

  it("keeps an import error on its wrapper and does not reload", async () => {
    vi.mocked(api.wrappers.importBinary).mockRejectedValueOnce(
      apiError("remote_command_error", "Import failed.", "binary /opt/b does not exist"),
    );
    const store = useWrappersStore();
    const ok = await store.importBinaryOn("leo", "a/1.py", body);
    expect(ok).toBe(false);
    expect(store.importError["leo:a/1.py"]).toContain("does not exist");
    expect(api.wrappers.list).not.toHaveBeenCalled();
  });
});

describe("wrappers store progress watching", () => {
  function spyProgress(): string[] {
    const calls: string[] = [];
    const progress = useProgressStore();
    vi.spyOn(progress, "watch").mockImplementation((c) => void calls.push(`watch ${c}`));
    vi.spyOn(progress, "stop").mockImplementation((c) => void calls.push(`stop ${c}`));
    return calls;
  }

  beforeEach(() => {
    setActivePinia(createPinia());
    for (const fn of Object.values(api.wrappers)) vi.mocked(fn).mockReset();
  });

  it("watches the target while its list loads, and stops on success or failure", async () => {
    const calls = spyProgress();
    vi.mocked(api.wrappers.list).mockImplementationOnce(async () => {
      calls.push("list");
      return list();
    });
    const store = useWrappersStore();
    await store.loadList("local");
    expect(calls).toEqual(["watch local", "list", "stop local"]);

    calls.length = 0;
    vi.mocked(api.wrappers.list).mockRejectedValueOnce(apiError("remote_command_error", "x"));
    await store.loadList("leo");
    expect(calls).toEqual(["watch leo", "stop leo"]);
  });

  it("watches the target while a pull runs, then again for the reload of its list", async () => {
    const calls = spyProgress();
    vi.mocked(api.wrappers.pull).mockImplementation(async () => {
      calls.push("pull");
      return { schema: 2, dir: "/w", action: "up to date", old: "a", new: "a" } as PullResult;
    });
    vi.mocked(api.wrappers.status).mockResolvedValue(clone({}));
    vi.mocked(api.wrappers.list).mockResolvedValue(list());
    const store = useWrappersStore();
    await store.pull("leo");
    expect(calls.slice(0, 3)).toEqual(["watch leo", "pull", "stop leo"]);
    expect(calls.slice(3)).toEqual(["watch leo", "stop leo"]);
  });

  it("stops watching when a pull fails", async () => {
    const calls = spyProgress();
    vi.mocked(api.wrappers.pull).mockRejectedValueOnce(apiError("conflict", "Local edits."));
    await useWrappersStore().pull("leo");
    expect(calls).toEqual(["watch leo", "stop leo"]);
  });
});

describe("wrappers store, editing a local wrapper's source", () => {
  const key = "local:app/a.py";
  const old = {
    relpath: "app/a.py",
    code: { text: "x = 1\n", truncated: false },
    sha256: "sha-old",
  };
  const laptop = { id: "local", label: "This laptop", connected: true, local: true };
  const cluster = { id: "leo", label: "Leo", connected: true, local: false };

  beforeEach(() => {
    setActivePinia(createPinia());
    for (const fn of Object.values(api.wrappers)) vi.mocked(fn).mockReset();
  });

  async function loaded() {
    vi.mocked(api.wrappers.source).mockResolvedValue(old);
    const store = useWrappersStore();
    await store.loadSource("local", "app/a.py");
    return store;
  }

  it("saves with the sha of the loaded text, then shows the new text and sha", async () => {
    const store = await loaded();
    vi.mocked(api.wrappers.saveSource).mockResolvedValue({
      relpath: "app/a.py",
      sha256: "sha-new",
    });
    const ok = await store.saveSource("local", "app/a.py", "x = 2\n");
    expect(ok).toBe(true);
    expect(api.wrappers.saveSource).toHaveBeenCalledWith({
      relpath: "app/a.py",
      text: "x = 2\n",
      sha: "sha-old",
    });
    expect(store.sources[key].code.text).toBe("x = 2\n");
    expect(store.sources[key].sha256).toBe("sha-new");
    expect(store.saveError[key]).toBeUndefined();
    expect(store.saving[key]).toBe(false);
    expect(store.saved[key]).toBe(true);
  });

  it("a save drops the earlier test result of its app, which ran on the old text", async () => {
    const store = await loaded();
    store.tests["local:app"] = { schema: 2, results: [] } as unknown as WrapperTestResult;
    store.tests["local:other"] = { schema: 2, results: [] } as unknown as WrapperTestResult;
    vi.mocked(api.wrappers.saveSource).mockResolvedValue({ relpath: "app/a.py", sha256: "s2" });
    await store.saveSource("local", "app/a.py", "x = 2\n");
    expect(store.tests["local:app"]).toBeUndefined();
    expect(store.tests["local:other"]).toBeDefined();
  });

  it("a save refreshes the wrapper's summary when one is loaded, and only then", async () => {
    const store = await loaded();
    vi.mocked(api.wrappers.saveSource).mockResolvedValue({ relpath: "app/a.py", sha256: "s2" });
    await store.saveSource("local", "app/a.py", "x = 2\n");
    expect(api.wrappers.show).not.toHaveBeenCalled();

    vi.mocked(api.wrappers.show).mockResolvedValue({ relpath: "app/a.py" } as WrapperSummary);
    await store.loadShow("local", "app/a.py");
    vi.mocked(api.wrappers.show).mockClear();
    await store.saveSource("local", "app/a.py", "x = 3\n");
    expect(api.wrappers.show).toHaveBeenCalledWith("local", "app/a.py");
  });

  it("a second save in a row uses the sha the first one returned", async () => {
    const store = await loaded();
    vi.mocked(api.wrappers.saveSource).mockResolvedValueOnce({ relpath: "app/a.py", sha256: "s2" });
    await store.saveSource("local", "app/a.py", "x = 2\n");
    vi.mocked(api.wrappers.saveSource).mockResolvedValueOnce({ relpath: "app/a.py", sha256: "s3" });
    await store.saveSource("local", "app/a.py", "x = 3\n");
    expect(vi.mocked(api.wrappers.saveSource).mock.calls[1][0].sha).toBe("s2");
  });

  it("keeps the edit and says to reload when the file changed on disk (409)", async () => {
    const store = await loaded();
    await store.startEdit("local", "app/a.py");
    store.drafts[key] = "x = 2\n";
    vi.mocked(api.wrappers.saveSource).mockRejectedValueOnce(
      apiError(
        "conflict",
        "app/a.py changed on disk since you opened it. Reload it, then redo the edit.",
      ),
    );
    const ok = await store.saveSource("local", "app/a.py", "x = 2\n");
    expect(ok).toBe(false);
    expect(store.saveError[key]).toMatch(/reload/i);
    expect(store.drafts[key]).toBe("x = 2\n");
    expect(store.sources[key].code.text).toBe("x = 1\n");
    expect(store.saved[key]).toBeFalsy();
  });

  it("shows the backend's message for a refused text (422), keeping the edit", async () => {
    const store = await loaded();
    await store.startEdit("local", "app/a.py");
    store.drafts[key] = "x = (\n";
    vi.mocked(api.wrappers.saveSource).mockRejectedValueOnce(
      apiError("input_error", "Not saved: syntax error at line 3: invalid syntax."),
    );
    const ok = await store.saveSource("local", "app/a.py", "x = (\n");
    expect(ok).toBe(false);
    expect(store.saveError[key]).toBe("Not saved: syntax error at line 3: invalid syntax.");
    expect(store.drafts[key]).toBe("x = (\n");
  });

  it("does not call the api without a loaded sha", async () => {
    const store = useWrappersStore();
    const ok = await store.saveSource("local", "app/a.py", "x = 2\n");
    expect(ok).toBe(false);
    expect(api.wrappers.saveSource).not.toHaveBeenCalled();
    expect(store.saveError[key]).toMatch(/reload/i);
  });

  it("starting an edit reloads the source and fills the draft with it", async () => {
    const store = await loaded();
    vi.mocked(api.wrappers.source).mockResolvedValue({
      ...old,
      code: { text: "x = 9\n", truncated: false },
      sha256: "sha-fresh",
    });
    await store.startEdit("local", "app/a.py");
    expect(store.drafts[key]).toBe("x = 9\n");
    expect(store.sources[key].sha256).toBe("sha-fresh");
  });

  it("does not start an edit when the source cannot be loaded", async () => {
    vi.mocked(api.wrappers.source).mockRejectedValueOnce(apiError("not_found", "gone"));
    const store = useWrappersStore();
    await store.startEdit("local", "app/a.py");
    expect(store.drafts[key]).toBeUndefined();
    expect(store.sourceError[key]?.message).toBe("gone");
  });

  it("saving is allowed only for a changed draft, and not while a save runs", async () => {
    const store = await loaded();
    await store.startEdit("local", "app/a.py");
    expect(store.canSave("local", "app/a.py")).toBe(false);
    store.drafts[key] = "x = 2\n";
    expect(store.canSave("local", "app/a.py")).toBe(true);
    store.saving[key] = true;
    expect(store.canSave("local", "app/a.py")).toBe(false);
  });

  it("cancel drops the draft and the error without calling the api", async () => {
    const store = await loaded();
    await store.startEdit("local", "app/a.py");
    store.drafts[key] = "x = 2\n";
    store.saveError[key] = "Not saved";
    store.cancelEdit("local", "app/a.py");
    expect(store.drafts[key]).toBeUndefined();
    expect(store.saveError[key]).toBeUndefined();
    expect(store.sources[key].code.text).toBe("x = 1\n");
    expect(api.wrappers.saveSource).not.toHaveBeenCalled();
  });

  it("offers Edit only for a local wrapper on this laptop with the whole source and its sha", async () => {
    const store = await loaded();
    expect(store.canEdit(laptop, "app/a.py", true)).toBe(true);
    // A shipped wrapper, and a cluster target whose own list happens to start with its local folder.
    expect(store.canEdit(laptop, "app/a.py", false)).toBe(false);
    expect(store.canEdit(cluster, "app/a.py", true)).toBe(false);
    // Nothing loaded, a cut-off source, or a source without a sha (an older crab).
    expect(store.canEdit(laptop, "other/b.py", true)).toBe(false);
    store.sources[key] = { ...old, code: { text: "x", truncated: true } };
    expect(store.canEdit(laptop, "app/a.py", true)).toBe(false);
    store.sources[key] = { relpath: "app/a.py", code: { text: "x", truncated: false } };
    expect(store.canEdit(laptop, "app/a.py", true)).toBe(false);
  });

  it("starting an edit clears the previous Saved mark", async () => {
    const store = await loaded();
    vi.mocked(api.wrappers.saveSource).mockResolvedValue({ relpath: "app/a.py", sha256: "s2" });
    await store.saveSource("local", "app/a.py", "x = 2\n");
    expect(store.saved[key]).toBe(true);
    vi.mocked(api.wrappers.source).mockResolvedValue(old);
    await store.startEdit("local", "app/a.py");
    expect(store.saved[key]).toBeFalsy();
  });
});
