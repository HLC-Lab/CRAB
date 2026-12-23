// The whole queue, kept up to date from answers that may hold only the differences (see the
// backend's `queue_delta.py`), so a poll of a large machine costs what changed and not what is
// queued. Every job remembers when it was read (`at`): its run time goes on from there.

import type { QueueAnswer, QueueJob } from "@/api/types";

/** A queue job with the cluster's time (epoch ms) its `elapsed` and `left` were read at. */
export type StampedJob = QueueJob & { at?: number };

export interface HeldQueue {
  rev: string | null;
  running: Map<string, StampedJob>;
  pending: Map<string, StampedJob>;
}

export interface Merged {
  /** The whole queue, as a full answer would have given it. */
  answer: QueueAnswer;
  held: HeldQueue;
  /** False when no job differs from the queue held before. */
  changed: boolean;
}

/** Epoch ms of the cluster's time in an answer, or 0 when it does not say. */
export function takenAt(answer: QueueAnswer): number {
  const ms = Date.parse(answer.generated_at ?? "");
  return Number.isNaN(ms) ? 0 : ms;
}

const collator = new Intl.Collator(undefined, { numeric: true });

/** The cluster's order of pending jobs: by estimated start (none last), then by id. */
function pendingOrder(a: QueueJob, b: QueueJob): number {
  const x = a.start ?? "";
  const y = b.start ?? "";
  if (x !== y) return x === "" ? 1 : y === "" ? -1 : x < y ? -1 : 1;
  return collator.compare(a.id, b.id);
}

function stamp(jobs: ReadonlyArray<StampedJob>, at: number): [string, StampedJob][] {
  return jobs.map((job) => {
    job.at = at;
    return [job.id, job];
  });
}

/**
 * Put `fresh` into the queue held from before. Null when `fresh` is a difference to a queue other
 * than the held one, or does not add up to its own counts: ask again for the whole answer.
 */
export function mergeQueue(
  held: HeldQueue | null,
  previous: QueueAnswer | null,
  fresh: QueueAnswer,
): Merged | null {
  const at = takenAt(fresh);
  const rev = fresh.rev ?? null;
  if (!fresh.base) {
    const next: HeldQueue = {
      rev,
      running: new Map(stamp(fresh.running ?? [], at)),
      pending: new Map(stamp(fresh.pending ?? [], at)),
    };
    return { answer: fresh, held: next, changed: true };
  }
  if (held === null || previous === null || held.rev !== fresh.base) return null;
  const running = fresh.running ?? [];
  const pending = fresh.pending ?? [];
  const gone = fresh.gone ?? { running: [], pending: [] };
  const ran = running.length + (gone.running?.length ?? 0) > 0;
  const waited = pending.length + (gone.pending?.length ?? 0) > 0;
  for (const id of gone.running ?? []) held.running.delete(id);
  for (const id of gone.pending ?? []) held.pending.delete(id);
  for (const [id, job] of stamp(running, at)) held.running.set(id, job);
  for (const [id, job] of stamp(pending, at)) held.pending.set(id, job);
  held.rev = rev;
  const counts = fresh.counts;
  if (counts && (counts.running !== held.running.size || counts.pending !== held.pending.size)) {
    return null;
  }
  const answer: QueueAnswer = {
    ...fresh,
    base: null,
    gone: null,
    // A list no job of which differs is handed on as it was: sorting the pending jobs of a large
    // machine is the costly part.
    running: ran ? [...held.running.values()] : previous.running,
    pending: waited ? [...held.pending.values()].sort(pendingOrder) : previous.pending,
  };
  return { answer, held, changed: ran || waited };
}
