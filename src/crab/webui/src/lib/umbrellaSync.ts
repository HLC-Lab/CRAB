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

// The Output panel (plan 156 C7): the raw tail of `sbatchman sync` is mostly long rule lines and
// it names the login host, which ends up in shared screenshots. A rule is a run of box-drawing
// characters (two or more) or ten or more hyphens.
const RULE = "(?:[─━═]{2,}|-{10,})";
const RULE_START = new RegExp(`^\\s*${RULE}\\s*`);
const RULE_END = new RegExp(`\\s*${RULE}\\s*$`);
const REMOTE_TARGET = /[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:/g;

/** What cleanSyncOutput needs to know about a block: its alias (a header names it) and cluster. */
export interface SyncOutputBlock {
  alias: string;
  cluster: string;
}

/**
 * The output lines made readable: rule lines dropped, a header like "── name ──" reduced to its
 * text, and `user@host:` masked as `<cluster>:` (`remote:` when the block is not known). The
 * block is the one the last header names, or the only one there is. The ✓/✗ result lines stay as
 * they are.
 */
export function cleanSyncOutput(lines: string[], blocks: SyncOutputBlock[]): string[] {
  const out: string[] = [];
  let section = blocks.length === 1 ? blocks[0].cluster : "remote";
  for (const line of lines) {
    if (line.startsWith("✓") || line.startsWith("✗")) {
      out.push(line);
      continue;
    }
    const text = line.replace(RULE_START, "").replace(RULE_END, "").trim();
    const isRule = text !== line.trim();
    if (isRule && text === "") continue;
    if (isRule) {
      const named = blocks.find((b) => b.alias === text || b.cluster === text);
      if (named) section = named.cluster;
    }
    out.push((isRule ? text : line).replace(REMOTE_TARGET, `${section}:`));
  }
  return out;
}
