// Jobs on the fabric map: the cluster's queue turned into what the map and the rail need. Pure
// functions over the fabric index and a queue answer (see `crab jobs`): a colour id per node, the
// nodes of every job as sorted indices and merged ranges, the job that holds most of each leaf,
// the planned nodes of pending jobs, and the rail's order, filters and search. No Vue, no fetch.
//
// Colour ids: 0 is "no job", 1..JOB_COLOR_COUNT are the palette, OTHER_COLOR is every job past
// the palette. A job keeps its colour from poll to poll (`assignColors` takes the last answer).

import type { QueueAnswer, QueueJob } from "@/api/types";
import type { Curve, Highlight } from "@/lib/fabricDrawColors";
import type { FabricIndex } from "@/lib/fabricIndex";
import type { FabricLayout } from "@/lib/fabricLayout";
import { expandHostlist } from "@/lib/hostlist";
import {
  rangesFromIndices,
  type IndexRange,
  type NodeSelection,
  type SelectMode,
} from "@/lib/selection";

/** Hues in the job palette (`--fab-job-1` .. `--fab-job-12`); more jobs share `OTHER_COLOR`. */
export const JOB_COLOR_COUNT = 12;
export const OTHER_COLOR = JOB_COLOR_COUNT + 1;

export type Assignments = Map<string, number>;

/** A job lit from the rail: its id and its nodes (a pending job's planned nodes). */
export interface HoveredJob {
  id: string;
  nodes: ArrayLike<number>;
}

// Sorting a queue of two thousand jobs compares ids some twenty thousand times. One collator for
// all of them (`localeCompare` with options makes a new one each call), and none at all for two
// plain numbers, which is what a Slurm job id usually is.
const collator = new Intl.Collator(undefined, { numeric: true });
const DIGITS = /^\d+$/;

function byId(a: string, b: string): number {
  if (!DIGITS.test(a) || !DIGITS.test(b)) return collator.compare(a, b);
  return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
}

/** `a` before `b` when it should get a colour first: yours, then bigger, then by id. */
function colorOrder(a: QueueJob, b: QueueJob): number {
  if (a.mine !== b.mine) return a.mine ? -1 : 1;
  if (a.node_count !== b.node_count) return b.node_count - a.node_count;
  return byId(a.id, b.id);
}

/**
 * Colour id per job id. A job that had a palette colour in `previous` and still runs keeps it; the
 * free colours go to the jobs without one, in `colorOrder`; the rest are `OTHER_COLOR`. The result
 * does not depend on the order of `jobs`.
 */
export function assignColors(jobs: ReadonlyArray<QueueJob>, previous?: Assignments): Assignments {
  const out: Assignments = new Map();
  const taken = new Set<number>();
  const waiting: QueueJob[] = [];
  for (const job of jobs) {
    const before = previous?.get(job.id);
    if (before !== undefined && before !== OTHER_COLOR && !taken.has(before)) {
      out.set(job.id, before);
      taken.add(before);
    } else {
      waiting.push(job);
    }
  }
  waiting.sort(colorOrder);
  let next = 1;
  for (const job of waiting) {
    while (next <= JOB_COLOR_COUNT && taken.has(next)) next += 1;
    if (next <= JOB_COLOR_COUNT) {
      out.set(job.id, next);
      taken.add(next);
    } else {
      out.set(job.id, OTHER_COLOR);
    }
  }
  return out;
}

export interface RunningJob {
  job: QueueJob;
  color: number;
  /** Node indices, ascending; hosts the fabric does not know are left out. */
  nodes: Int32Array;
  ranges: IndexRange[];
  /** Hosts of the job that are not nodes of this fabric. */
  missing: number;
}

export interface PendingJob {
  job: QueueJob;
  /** Planned node indices, ascending; empty when Slurm has planned none. */
  expected: Int32Array;
  ranges: IndexRange[];
}

export interface JobModel {
  /** Largest first, then by id. */
  running: RunningJob[];
  /** In the queue's order: soonest start first. */
  pending: PendingJob[];
  /** Colour id per node, 0 for no job. */
  colors: Uint16Array;
  /** 1 on the nodes of your own running jobs. */
  outline: Uint8Array;
  /** 1 on the nodes some pending job is planned on. */
  expected: Uint8Array;
  /** Index into `running` of the job on each node, -1 for none. */
  owner: Int32Array;
  /** Nodes more than one job claims (the later job wins); 0 on a sane queue. */
  shared: number;
  assignments: Assignments;
  /** The queue's `generated_at`, for waits. */
  generatedAt: string | null;
}

interface HostNodes {
  nodes: Int32Array;
  missing: number;
}

/**
 * The hostlists of the last queue answer, parsed. A job keeps its nodes from poll to poll, so all
 * but the new jobs are read from here instead of being expanded and looked up again.
 */
const parsed = new WeakMap<FabricIndex, Map<string, HostNodes>>();

function parseHosts(index: FabricIndex, text: string): HostNodes {
  const found: number[] = [];
  let missing = 0;
  for (const host of expandHostlist(text)) {
    const at = index.indexOf.get(host);
    if (at === undefined) missing += 1;
    else found.push(at);
  }
  // A typed array sorts numbers natively, without a comparator call per pair.
  return { nodes: new Int32Array(found).sort(), missing };
}

function rangesOf(nodes: Int32Array): IndexRange[] {
  return rangesFromIndices(nodes);
}

function bySize(a: QueueJob, b: QueueJob): number {
  if (a.node_count !== b.node_count) return b.node_count - a.node_count;
  return byId(a.id, b.id);
}

export function buildJobModel(
  index: FabricIndex,
  queue: QueueAnswer,
  previous?: Assignments,
): JobModel {
  const size = index.hosts.length;
  const jobs = [...(queue.running ?? [])].sort(bySize);
  const assignments = assignColors(jobs, previous);
  const known = parsed.get(index);
  const kept = new Map<string, HostNodes>();
  parsed.set(index, kept);
  const nodesOf = (text: string): HostNodes => {
    const hit = kept.get(text) ?? known?.get(text) ?? parseHosts(index, text);
    kept.set(text, hit);
    return hit;
  };
  const colors = new Uint16Array(size);
  const outline = new Uint8Array(size);
  const expected = new Uint8Array(size);
  const owner = new Int32Array(size).fill(-1);
  let shared = 0;
  const running: RunningJob[] = jobs.map((job, j) => {
    const { nodes, missing } = nodesOf(job.nodes);
    const color = assignments.get(job.id) ?? OTHER_COLOR;
    for (const n of nodes) {
      if (owner[n] !== -1) shared += 1;
      owner[n] = j;
      colors[n] = color;
      outline[n] = job.mine ? 1 : 0;
    }
    return { job, color, nodes, ranges: rangesOf(nodes), missing };
  });
  const pending: PendingJob[] = (queue.pending ?? []).map((job) => {
    const { nodes } = nodesOf(job.expected_nodes);
    for (const n of nodes) expected[n] = 1;
    return { job, expected: nodes, ranges: rangesOf(nodes) };
  });
  return {
    running,
    pending,
    colors,
    outline,
    expected,
    owner,
    shared,
    assignments,
    generatedAt: queue.generated_at ?? null,
  };
}

/** The running job on a node, or null. */
export function jobAtNode(model: JobModel, node: number): RunningJob | null {
  const j = model.owner[node];
  return j === undefined || j < 0 ? null : model.running[j];
}

/** A 0/1 mask over the nodes of `nodes`. */
export function maskOf(size: number, nodes: ArrayLike<number>): Uint8Array {
  const mask = new Uint8Array(size);
  for (let i = 0; i < nodes.length; i++) mask[nodes[i]] = 1;
  return mask;
}

/** The mask of the whole job that runs on `node`; null when no job does. */
export function highlightOf(model: JobModel, node: number): Uint8Array | null {
  const job = jobAtNode(model, node);
  return job === null ? null : maskOf(model.owner.length, job.nodes);
}

export interface LeafDominance {
  /** Per group index (leaves only): the index into `running` of the job holding most of the leaf, -1 for none. */
  job: Int32Array;
  /** Its colour id, 0 for none. */
  color: Uint16Array;
  /** Its nodes in the leaf over the leaf's nodes, 0..1. */
  share: Float32Array;
  /** 1 on the leaves that hold a node of one of your own running jobs. */
  mine: Uint8Array;
  /** 1 on the leaves that hold a planned node of a pending job. */
  expected: Uint8Array;
}

/** The job that holds most of each leaf's nodes (the lowest job index wins a tie). */
export function leafDominance(index: FabricIndex, model: JobModel): LeafDominance {
  const n = index.groups.length;
  const job = new Int32Array(n).fill(-1);
  const color = new Uint16Array(n);
  const share = new Float32Array(n);
  const mine = new Uint8Array(n);
  const expected = new Uint8Array(n);
  index.groups.forEach((group, g) => {
    if (group.level !== 0 || group.count === 0) return;
    const counts = new Map<number, number>();
    for (const [start, end] of group.ranges) {
      for (let node = start; node < end; node++) {
        const j = model.owner[node];
        if (j >= 0) counts.set(j, (counts.get(j) ?? 0) + 1);
        if (model.outline[node] === 1) mine[g] = 1;
        if (model.expected[node] === 1) expected[g] = 1;
      }
    }
    let best = -1;
    let most = 0;
    for (const [j, c] of counts) {
      if (c > most || (c === most && j < best)) {
        best = j;
        most = c;
      }
    }
    if (best < 0) return;
    job[g] = best;
    color[g] = model.running[best].color;
    share[g] = most / group.count;
  });
  return { job, color, share, mine, expected };
}

/** Most parts a job's curves join: a job on thousands of leaves would draw a hairball. */
const MAX_PARTS = 48;

/**
 * What the map needs to light up a set of nodes (a job's, or a pending job's planned ones): the
 * node mask, the leaves it touches, and soft curves from its biggest part to each other part. A
 * part is a cell (a tile at machine level) or, on a map without tiles, a leaf.
 */
export function buildHighlight(
  index: FabricIndex,
  layout: Pick<FabricLayout, "tiles" | "nodeX" | "nodeY">,
  nodes: ArrayLike<number>,
): Highlight {
  const mask = maskOf(index.hosts.length, nodes);
  const leaves = new Uint8Array(index.groups.length);
  const tiles = new Set(layout.tiles);
  const parts = new Map<number, { n: number; x: number; y: number }>();
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    let g = index.leafOf[node];
    if (g >= 0) leaves[g] = 1;
    if (tiles.size > 0) {
      while (g >= 0 && !tiles.has(g)) g = index.groups[g].parent;
    }
    const part = parts.get(g) ?? { n: 0, x: 0, y: 0 };
    part.n += 1;
    part.x += layout.nodeX[node];
    part.y += layout.nodeY[node];
    parts.set(g, part);
  }
  const ordered = [...parts.values()].sort((a, b) => b.n - a.n).slice(0, MAX_PARTS);
  const curves: Curve[] = [];
  if (ordered.length > 1) {
    const from = ordered[0];
    for (const to of ordered.slice(1)) {
      curves.push({ x1: from.x / from.n, y1: from.y / from.n, x2: to.x / to.n, y2: to.y / to.n });
    }
  }
  return { nodes: mask, leaves, curves };
}

// The rail

export interface RailFilters {
  /** Only your own jobs. */
  mine: boolean;
  /** Only jobs CRAB submitted (named `crab_...`). */
  crab: boolean;
  /** Only running jobs. With `pending` also on, or both off, both lists show. */
  running: boolean;
  /** Only pending jobs. */
  pending: boolean;
}

export const NO_RAIL_FILTERS: RailFilters = Object.freeze({
  mine: false,
  crab: false,
  running: false,
  pending: false,
}) as RailFilters;

function matches(job: QueueJob, filters: RailFilters, needle: string): boolean {
  if (filters.mine && !job.mine) return false;
  if (filters.crab && !job.crab) return false;
  if (needle === "") return true;
  return (
    job.id.toLowerCase().includes(needle) ||
    job.user.toLowerCase().includes(needle) ||
    job.name.toLowerCase().includes(needle) ||
    job.partition.toLowerCase().includes(needle)
  );
}

/** The rows of the rail: running jobs largest first, then pending jobs in the queue's order. */
export function railRows(
  model: JobModel,
  filters: RailFilters,
  search: string,
): { running: RunningJob[]; pending: PendingJob[] } {
  const needle = search.trim().toLowerCase();
  const onlyRunning = filters.running && !filters.pending;
  const onlyPending = filters.pending && !filters.running;
  return {
    running: onlyPending ? [] : model.running.filter((r) => matches(r.job, filters, needle)),
    pending: onlyRunning ? [] : model.pending.filter((p) => matches(p.job, filters, needle)),
  };
}

const HAS_ZONE = /(Z|[+-]\d{2}:\d{2})$/;

/** Epoch ms of an ISO time. Text with `Z` or a UTC offset is exact; naive text is read as UTC. */
function parseClock(text: string): number {
  return Date.parse(HAS_ZONE.test(text) ? text : `${text}Z`);
}

/**
 * How long a pending job waits for its estimated start: "in 51m", "in 2h 5m", "in 1d 3h",
 * "due now", or "no estimate". `start` carries the cluster's UTC offset and `generated_at` is UTC,
 * so the wait is exact. A naive `start` (an older cluster CRAB sent local time without an offset)
 * is read as UTC, so a cluster far from UTC shows its offset in the wait.
 */
export function waitText(job: QueueJob, generatedAt: string | null | undefined): string {
  if (!job.start || !generatedAt) return "no estimate";
  const ms = parseClock(job.start) - parseClock(generatedAt);
  if (Number.isNaN(ms)) return "no estimate";
  const minutes = Math.floor(ms / 60_000);
  if (minutes <= 0) return "due now";
  if (minutes < 60) return `in ${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `in ${hours}h${minutes % 60 > 0 ? ` ${minutes % 60}m` : ""}`;
  const days = Math.floor(hours / 24);
  return `in ${days}d${hours % 24 > 0 ? ` ${hours % 24}h` : ""}`;
}

/** Select a running job's nodes in one undo step, labelled with the job's id. */
export function selectJob(selection: NodeSelection, job: RunningJob, mode: SelectMode): void {
  const mask = maskOf(selection.size, job.nodes);
  selection.selectMatching(mask, mode, `job ${job.job.id}`);
}

/** The text of the rail's banner when the site shows only your jobs; null otherwise. */
export function visibilityNote(queue: QueueAnswer | null): string | null {
  return queue !== null && queue.visibility === "own" ? "This cluster shows only your jobs" : null;
}
