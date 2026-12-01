import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { api, ApiError } from "@/api/client";
import type { SyncResult, SyncStatus } from "@/api/types";
import {
  type SyncSummary,
  summarizeSync,
  syncButtonState,
  syncErrorText,
} from "@/lib/umbrellaSync";

// "Sync now": one shared state behind the top bar button, the Saved block and the Configs line,
// so all three show the same running state and the same result. The dashboard only starts
// `sbatchman sync` in the umbrella (ADR-026); the backend decides whether it can run.

export const useUmbrellaSyncStore = defineStore("umbrellaSync", () => {
  const status = ref<SyncStatus | null>(null);
  // Why the status could not be read (no umbrella, no backend), or "".
  const statusError = ref("");
  const running = ref(false);
  const result = ref<SyncResult | null>(null);
  // Set when the request itself failed (conflict, missing sbatchman, not ready): no result then.
  const errorText = ref("");

  // The newest request wins; a slow answer to an older one is dropped.
  let statusRequest = 0;
  async function loadStatus(): Promise<void> {
    const mine = ++statusRequest;
    try {
      const found = await api.umbrella.syncStatus();
      if (mine !== statusRequest) return;
      status.value = found;
      statusError.value = "";
    } catch (e) {
      if (mine !== statusRequest) return;
      status.value = null;
      statusError.value = e instanceof ApiError ? e.message : "Unexpected error";
    }
  }

  async function run(): Promise<void> {
    if (running.value) return;
    running.value = true;
    result.value = null;
    errorText.value = "";
    try {
      result.value = await api.umbrella.sync();
    } catch (e) {
      errorText.value =
        e instanceof ApiError ? syncErrorText(e.code, e.message) : "Unexpected error";
    } finally {
      running.value = false;
    }
    await loadStatus();
  }

  // After a save the last result no longer describes what is in the umbrella.
  function clearResult(): void {
    if (running.value) return;
    result.value = null;
    errorText.value = "";
  }

  const summary = computed<SyncSummary | null>(() => {
    if (errorText.value) return { ok: false, text: errorText.value };
    return result.value ? summarizeSync(result.value) : null;
  });
  const button = computed(() => syncButtonState(status.value, statusError.value, running.value));

  return { status, statusError, running, result, summary, button, loadStatus, run, clearResult };
});
