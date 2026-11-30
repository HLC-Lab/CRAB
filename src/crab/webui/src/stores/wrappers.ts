import { defineStore } from "pinia";
import { ref } from "vue";
import { api, ApiError } from "@/api/client";
import { useProgressStore } from "@/stores/progress";
import type {
  CloneStatus,
  PullResult,
  ReceiptImport,
  WrapperSource,
  WrapperSummary,
  WrappersError,
  WrappersResult,
  WrapperTestResult,
} from "@/api/types";
import { testApp } from "@/lib/wrapperTree";

// The Wrappers section's data, per target: "local" (this laptop) or a connected cluster's name.

// The cluster's own reason (e.g. "binary ... does not exist") is in the error's detail.
function msg(e: unknown): string {
  if (!(e instanceof ApiError)) return "Unexpected error";
  return e.detail ? `${e.message}\n${e.detail}` : e.message;
}

function toError(e: unknown): WrappersError {
  if (e instanceof ApiError) return { code: e.code, message: e.message, detail: e.detail };
  return { code: "unexpected", message: "Unexpected error" };
}

const REGISTERED_ONLY_KEY = "crab.wrappers.registeredOnly";

// The Library's "Registered only" box is on until the viewer turns it off. Storage can be missing
// or refuse access (private window, blocked site data): the box then just works for this visit.
function readRegisteredOnly(): boolean {
  try {
    return localStorage.getItem(REGISTERED_ONLY_KEY) !== "off";
  } catch {
    return true;
  }
}

export const useWrappersStore = defineStore("wrappers", () => {
  const registeredOnly = ref(readRegisteredOnly());
  function setRegisteredOnly(on: boolean) {
    registeredOnly.value = on;
    try {
      localStorage.setItem(REGISTERED_ONLY_KEY, on ? "on" : "off");
    } catch {
      // Not remembered; nothing else depends on it.
    }
  }

  // The list and pull calls are slow (they load every wrapper, or fetch from GitHub): they show
  // the backend's stage for their target while they run.
  const progress = useProgressStore();
  // Keyed "<target>:<relpath>".
  const importing = ref<Record<string, boolean>>({});
  const importError = ref<Record<string, string>>({});

  // Per target. A failed reload keeps the old value next to its error.
  const lists = ref<Record<string, WrappersResult>>({});
  const listLoading = ref<Record<string, boolean>>({});
  const listError = ref<Record<string, WrappersError | undefined>>({});
  const statuses = ref<Record<string, CloneStatus>>({});
  const statusLoading = ref<Record<string, boolean>>({});
  const statusError = ref<Record<string, WrappersError | undefined>>({});
  // Keyed "<target>:<relpath>".
  const summaries = ref<Record<string, WrapperSummary>>({});
  const summaryLoading = ref<Record<string, boolean>>({});
  const summaryError = ref<Record<string, WrappersError | undefined>>({});
  // Keyed "<target>:<relpath>": the wrapper's source text.
  const sources = ref<Record<string, WrapperSource>>({});
  const sourceLoading = ref<Record<string, boolean>>({});
  const sourceError = ref<Record<string, WrappersError | undefined>>({});
  // Keyed "<target>:<app>": a test runs every sample case of one app folder.
  const tests = ref<Record<string, WrapperTestResult>>({});
  const testing = ref<Record<string, boolean>>({});
  const testError = ref<Record<string, WrappersError | undefined>>({});
  const pulling = ref<Record<string, boolean>>({});
  const lastPull = ref<Record<string, PullResult>>({});
  const pullError = ref<Record<string, WrappersError | undefined>>({});

  async function loadList(target: string) {
    listLoading.value[target] = true;
    delete listError.value[target];
    progress.watch(target);
    try {
      lists.value[target] = await api.wrappers.list(target);
    } catch (e) {
      listError.value[target] = toError(e);
    } finally {
      progress.stop(target);
      listLoading.value[target] = false;
    }
  }

  async function loadStatus(target: string) {
    statusLoading.value[target] = true;
    delete statusError.value[target];
    try {
      statuses.value[target] = await api.wrappers.status(target);
    } catch (e) {
      statusError.value[target] = toError(e);
    } finally {
      statusLoading.value[target] = false;
    }
  }

  async function loadShow(target: string, relpath: string) {
    const key = `${target}:${relpath}`;
    summaryLoading.value[key] = true;
    delete summaryError.value[key];
    try {
      summaries.value[key] = await api.wrappers.show(target, relpath);
    } catch (e) {
      summaryError.value[key] = toError(e);
    } finally {
      summaryLoading.value[key] = false;
    }
  }

  async function loadSource(target: string, relpath: string) {
    const key = `${target}:${relpath}`;
    sourceLoading.value[key] = true;
    delete sourceError.value[key];
    try {
      sources.value[key] = await api.wrappers.source(target, relpath);
    } catch (e) {
      sourceError.value[key] = toError(e);
    } finally {
      sourceLoading.value[key] = false;
    }
  }

  /** Runs the sample cases of the wrapper's app folder on the target (slow: it parses each one). */
  async function runTest(target: string, relpath: string) {
    const app = testApp(relpath);
    if (!app) return;
    const key = `${target}:${app}`;
    testing.value[key] = true;
    delete testError.value[key];
    progress.watch(target);
    try {
      tests.value[key] = await api.wrappers.test(target, app);
    } catch (e) {
      testError.value[key] = toError(e);
    } finally {
      progress.stop(target);
      testing.value[key] = false;
    }
  }

  /** Pulls (or clones) the target's crab-wrappers, then reloads its status and list. */
  async function pull(target: string): Promise<boolean> {
    pulling.value[target] = true;
    delete pullError.value[target];
    progress.watch(target);
    try {
      lastPull.value[target] = await api.wrappers.pull(target);
    } catch (e) {
      pullError.value[target] = toError(e);
      return false;
    } finally {
      progress.stop(target);
      pulling.value[target] = false;
    }
    await Promise.all([loadStatus(target), loadList(target)]);
    return true;
  }

  /** Writes a receipt on the target, then reloads its list (and the wrapper's summary if shown). */
  async function importBinaryOn(
    target: string,
    relpath: string,
    body: ReceiptImport,
  ): Promise<boolean> {
    const key = `${target}:${relpath}`;
    importing.value[key] = true;
    delete importError.value[key];
    try {
      await api.wrappers.importBinary(target, body);
    } catch (e) {
      importError.value[key] = msg(e);
      return false;
    } finally {
      importing.value[key] = false;
    }
    await Promise.all([
      loadList(target),
      key in summaries.value ? loadShow(target, relpath) : Promise.resolve(),
    ]);
    return true;
  }

  return {
    registeredOnly,
    setRegisteredOnly,
    importing,
    importError,
    lists,
    listLoading,
    listError,
    statuses,
    statusLoading,
    statusError,
    summaries,
    summaryLoading,
    summaryError,
    sources,
    sourceLoading,
    sourceError,
    tests,
    testing,
    testError,
    pulling,
    lastPull,
    pullError,
    loadList,
    loadStatus,
    loadShow,
    loadSource,
    runTest,
    pull,
    importBinaryOn,
  };
});
