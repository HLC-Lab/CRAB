// "Sync now" (plan 156 C3): pure helpers for the three buttons that run `sbatchman sync` through
// the backend. The state lives in `stores/umbrellaSync.ts`; this file only decides what a button
// says and how a result reads. No fetch, no DOM.
import type { SyncResult, SyncStatus } from "@/api/types";

export interface SyncButtonState {
  disabled: boolean;
  label: string;
  /** Why the button is disabled, verbatim from the backend when it said so; "" when it can run. */
  reason: string;
}

export interface SyncSummary {
  ok: boolean;
  text: string;
}

export const SYNC_LABEL = "Sync now";
export const SYNC_RUNNING_LABEL = "Syncing…";
export const SYNC_BUSY_TEXT = "A sync is already running";
const CHECKING = "Checking the sync setup…";

/** What a button shows. `statusError` is why the status could not be read, when it could not. */
export function syncButtonState(
  status: SyncStatus | null,
  statusError: string,
  running: boolean,
): SyncButtonState {
  if (running) return { disabled: true, label: SYNC_RUNNING_LABEL, reason: "" };
  if (!status) {
    return { disabled: true, label: SYNC_LABEL, reason: statusError || CHECKING };
  }
  if (!status.ready) {
    return {
      disabled: true,
      label: SYNC_LABEL,
      reason: status.reason || "Sync is not set up for this umbrella.",
    };
  }
  // Another sync (a second tab, a second browser) is running: the backend allows one at a time.
  if (status.running) return { disabled: true, label: SYNC_RUNNING_LABEL, reason: SYNC_BUSY_TEXT };
  return { disabled: false, label: SYNC_LABEL, reason: "" };
}

/** One line for a finished run: "Synced (4.2 s)", or which blocks failed and why. */
export function summarizeSync(r: SyncResult): SyncSummary {
  if (r.ok) return { ok: true, text: `Synced (${r.seconds.toFixed(1)} s)` };
  const failed = r.blocks.filter((b) => !b.ok);
  if (failed.length === 0) return { ok: false, text: r.message };
  const text = failed
    .map((b) => (b.detail ? `${b.alias} failed: ${b.detail}` : `${b.alias} failed`))
    .join("; ");
  return { ok: false, text };
}

/** A request that failed: the conflict has its own plain sentence, the rest speak for themselves. */
export function syncErrorText(code: string, message: string): string {
  return code === "conflict" ? SYNC_BUSY_TEXT : message;
}
