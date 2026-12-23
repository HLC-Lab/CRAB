// The words and rows of the jobs rail: arrays and heterogeneous jobs folded into one row, the
// reasons pending jobs wait, a node's share of a job, and run times that go on between polls.
// Pure functions.

import type { PendingJob, RunningJob } from "@/lib/jobOverlay";
import type { StampedJob } from "@/lib/queueDelta";

type Entry = RunningJob | PendingJob;

/** `123_7`, `123_[0-9]` and `123+1` are parts of job `123`. */
export function baseId(id: string): string {
  const cut = id.search(/[_+]/);
  return cut < 0 ? id : id.slice(0, cut);
}

/** The id a row shows: a waiting array's row (`123_[0-99]`) is its base id and a task count. */
export function shownId(job: StampedJob): string {
  return job.tasks === undefined || job.tasks === null ? job.id : baseId(job.id);
}

/** How many tasks a queue row stands for: an array's waiting tasks are one row. */
export function tasksOf(job: StampedJob): number {
  return job.tasks ?? 1;
}

export type ListRow<T extends Entry> =
  /** One job of the queue; `part` inside an opened array. */
  | { kind: "job"; key: string; entry: T; part: boolean }
  /** An array or heterogeneous job with several rows in the list, closed or open. */
  | { kind: "array"; key: string; base: string; entries: T[]; open: boolean };

/**
 * The rows of a list: the queue's jobs in their order, with the rows of one array together at the
 * place of its first one. `open` holds the base ids whose parts show.
 */
export function foldRows<T extends Entry>(
  entries: ReadonlyArray<T>,
  open: ReadonlySet<string>,
): ListRow<T>[] {
  const groups = new Map<string, T[]>();
  for (const entry of entries) {
    const base = baseId(entry.job.id);
    const known = groups.get(base);
    if (known === undefined) groups.set(base, [entry]);
    else known.push(entry);
  }
  const rows: ListRow<T>[] = [];
  for (const [base, group] of groups) {
    if (group.length === 1) {
      rows.push({ kind: "job", key: group[0].job.id, entry: group[0], part: false });
      continue;
    }
    const isOpen = open.has(base);
    rows.push({ kind: "array", key: `array ${base}`, base, entries: group, open: isOpen });
    if (!isOpen) continue;
    for (const entry of group) rows.push({ kind: "job", key: entry.job.id, entry, part: true });
  }
  return rows;
}

/** The plain words for Slurm's reason codes: `n` jobs "wait on priority". */
const REASONS: [RegExp, string][] = [
  [/^Priority$/, "wait on priority"],
  [/^Resources$/, "wait for free nodes"],
  [/^(Dependency|DependencyNeverSatisfied)$/, "wait on another job"],
  [/^JobHeldUser$/, "held by their owner"],
  [/^JobHeldAdmin$/, "held by an admin"],
  [/^JobArrayTaskLimit$/, "at their array's limit"],
  [/^BeginTime$/, "not due yet"],
  [/^Reservation$/, "wait for a reservation"],
  [/^ReqNodeNotAvail/, "ask for nodes that are not available"],
  [/^Partition/, "ask more than the partition allows"],
  [/^QOSGrp/, "over their group's limit"],
  [/^QOS/, "over a per-user limit"],
  [/^Assoc/, "over their account's limit"],
  [/requeued|^(job|launch)\b/i, "held after a failed start"],
  [/^(None|)$/, "not looked at yet"],
];

/** A reason code in plain words; a code with no words is given as it is. */
export function reasonWords(code: string): string {
  return REASONS.find(([pattern]) => pattern.test(code))?.[1] ?? code;
}

export interface Waiting {
  words: string;
  jobs: number;
}

/** Why the pending jobs wait, the most common reason first. */
export function waitingFor(pending: ReadonlyArray<PendingJob>): Waiting[] {
  const counts = new Map<string, number>();
  for (const { job } of pending) {
    const words = reasonWords(job.reason);
    counts.set(words, (counts.get(words) ?? 0) + 1);
  }
  return [...counts]
    .map(([words, jobs]) => ({ words, jobs }))
    .sort((a, b) => b.jobs - a.jobs || a.words.localeCompare(b.words));
}

/** The GPUs a job takes on each of its nodes (`gres/gpu:4`, `gpu:a100:2`), or null. */
export function gpusPerNode(gres: string | null | undefined): number | null {
  const found = /gpu(?::[^:,()]+)?[:=](\d+)/i.exec(gres ?? "");
  return found === null ? null : Number(found[1]);
}

/** A Slurm duration (`1-02:03:04`, `2:03:04`, `3:04`) in seconds, or null. */
export function seconds(text: string | null | undefined): number | null {
  const found = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(text ?? "");
  if (found === null) return null;
  const [, d, h, m, s] = found.map((v) => Number(v ?? 0));
  return ((d * 24 + h) * 60 + m) * 60 + s;
}

/** Seconds as Slurm writes them. */
export function durationText(total: number): string {
  const s = Math.max(0, Math.round(total));
  const two = (v: number) => String(v).padStart(2, "0");
  const days = Math.floor(s / 86400);
  const hours = Math.floor(s / 3600) % 24;
  const rest = `${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
  if (days > 0) return `${days}-${two(hours)}:${rest}`;
  if (hours > 0) return `${hours}:${rest}`;
  return `${Math.floor(s / 60)}:${two(s % 60)}`;
}

/** A running job's run time at `now` (the cluster's clock, epoch ms): it goes on from its reading. */
export function elapsedAt(job: StampedJob, now: number): string | null {
  const ran = seconds(job.elapsed);
  if (ran === null) return job.elapsed ?? null;
  const since = job.at && now > job.at ? (now - job.at) / 1000 : 0;
  return durationText(ran + since);
}

/** What is left of a running job's time limit at `now`. */
export function leftAt(job: StampedJob, now: number): string | null {
  const left = seconds(job.left);
  if (left === null) return job.left ?? null;
  const since = job.at && now > job.at ? (now - job.at) / 1000 : 0;
  return durationText(left - since);
}
