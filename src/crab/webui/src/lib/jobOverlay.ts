// Jobs on the fabric map: the cluster's queue turned into what the map and the rail need. Pure
// functions over the fabric index and a queue answer (see `crab jobs`): the jobs of every node (a
// shared node has several), a colour id and a shade per node, the nodes of every job as sorted
// indices and merged ranges, what each user holds, the job that holds most of each leaf, the
// planned nodes of pending jobs, and the rail's order, filters and search. No Vue, no fetch.
//
// Colours follow who fills the machine, not single jobs: your jobs have a colour of their own,
// the users who hold the most nodes have a hue each, every other job is one calm colour, and a
// shade tells neighbouring jobs apart. A user keeps their hue from poll to poll (`assignColors`
// takes the last answer).

import type { QueueAnswer, QueueJob } from "@/api/types";
import type { Curve, Highlight } from "@/lib/fabricDrawColors";
import type { FabricIndex } from "@/lib/fabricIndex";
import type { FabricLayout } from "@/lib/fabricLayout";
import { expandHostlist } from "@/lib/hostlist";
import type { StampedJob } from "@/lib/queueDelta";
import {
  rangesFromIndices,
  type IndexRange,
  type NodeSelection,
  type SelectMode,
} from "@/lib/selection";

/** Hues for the users who hold the most nodes (colour ids 1..USER_HUES). */
export const USER_HUES = 6;
/** The colour id of your own jobs. */
export const MINE_COLOR = USER_HUES + 1;
/** The colour id of every other user's job. */
export const OTHER_COLOR = MINE_COLOR + 1;
/** Shades a job can take, so that two neighbours of one colour are told apart. */
export const SHADES = 3;

/** The hue of each user that has one. */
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

/**
 * The hue of each of the users who hold the most nodes (never yours: your jobs have their own
 * colour). A user who had a hue in `previous` and is still among them keeps it. The result does
 * not depend on the order of `users`.
 */
export function assignColors(
  users: ReadonlyArray<{ user: string; mine: boolean; nodes: number }>,
  previous?: Assignments,
): Assignments {
  const top = users
    .filter((u) => !u.mine && u.nodes > 0)
    .sort((a, b) => b.nodes - a.nodes || byId(a.user, b.user))
    .slice(0, USER_HUES);
  const out: Assignments = new Map();
  const taken = new Set<number>();
  for (const { user } of top) {
    const before = previous?.get(user);
    if (before !== undefined && !taken.has(before)) {
      out.set(user, before);
      taken.add(before);
    }
  }
  let next = 1;
  for (const { user } of top) {
    if (out.has(user)) continue;
    while (taken.has(next)) next += 1;
    out.set(user, next);
    taken.add(next);
  }
  return out;
}

export interface RunningJob {
  job: StampedJob;
  color: number;
  /** Node indices, ascending; hosts the fabric does not know are left out. */
  nodes: Int32Array;
  ranges: IndexRange[];
  /** Hosts of the job that are not nodes of this fabric. */
  missing: number;
}

export interface PendingJob {
  job: StampedJob;
  /** Planned node indices, ascending; empty when Slurm has planned none. */
  expected: Int32Array;
  ranges: IndexRange[];
}

/** What one user holds and waits for. */
export interface UserLoad {
  user: string;
  mine: boolean;
  /** Distinct nodes of their running jobs. */
  nodes: number;
  /** Their running jobs, as indices into `JobModel.running`. */
  running: number[];
  /** Their pending rows, as indices into `JobModel.pending`. */
  pending: number[];
  /** The colour id of their jobs. */
  color: number;
}

export interface JobModel {
  /** Largest first, then by id. */
  running: RunningJob[];
  /** In the queue's order: soonest start first. */
  pending: PendingJob[];
  /** Colour id per node (that of the node's first job), 0 for no job. */
  colors: Uint16Array;
  /** Shade per node, 0..SHADES-1, that of the node's first job. */
  shade: Uint8Array;
  /** 1 on the nodes of your own running jobs. */
  outline: Uint8Array;
  /** 1 on the nodes some pending job is planned on. */
  expected: Uint8Array;
  /** Index into `running` of the first job of each node (yours first, then the largest), -1 for none. */
  owner: Int32Array;
  /** The jobs of node `n`: `onNode[start[n]]` to `onNode[start[n + 1] - 1]`, the first one first. */
  start: Int32Array;
  onNode: Int32Array;
  /** Nodes that run more than one job. */
  shared: number;
  /** Distinct nodes that run a job. */
  busy: number;
  /** Who fills the machine: most nodes first, then most jobs. */
  users: UserLoad[];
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

/** The jobs of every node, in the order given by `order` (indices into `running`). */
function jobsByNode(size: number, running: RunningJob[], order: number[]) {
  const start = new Int32Array(size + 1);
  for (const { nodes } of running) for (const n of nodes) start[n + 1] += 1;
  for (let n = 0; n < size; n++) start[n + 1] += start[n];
  const fill = start.slice(0, size);
  const onNode = new Int32Array(start[size]);
  for (const j of order) for (const n of running[j].nodes) onNode[fill[n]++] = j;
  return { start, onNode };
}

/** Who holds what, most nodes first. */
function usersOf(size: number, running: RunningJob[], pending: PendingJob[]): UserLoad[] {
  const users = new Map<string, UserLoad>();
  const of = (job: QueueJob): UserLoad => {
    let u = users.get(job.user);
    if (u === undefined) {
      u = { user: job.user, mine: job.mine, nodes: 0, running: [], pending: [], color: 0 };
      users.set(job.user, u);
    }
    return u;
  };
  running.forEach((r, i) => of(r.job).running.push(i));
  pending.forEach((p, i) => of(p.job).pending.push(i));
  // A node two jobs of one user share is theirs once: the last user to count it is remembered.
  const counted = new Int32Array(size).fill(-1);
  let at = 0;
  for (const u of users.values()) {
    for (const j of u.running) {
      for (const n of running[j].nodes) {
        if (counted[n] !== at) u.nodes += 1;
        counted[n] = at;
      }
    }
    at += 1;
  }
  return [...users.values()].sort(
    (a, b) =>
      b.nodes - a.nodes ||
      b.running.length - a.running.length ||
      b.pending.length - a.pending.length ||
      byId(a.user, b.user),
  );
}

/** A shade per running job: a job takes one that the job on the node before it does not have. */
function shadesOf(running: number, owner: Int32Array): Uint8Array {
  const shade = new Uint8Array(running);
  const done = new Uint8Array(running);
  let before = -1;
  for (const j of owner) {
    if (j < 0) continue;
    if (done[j] === 0) {
      done[j] = 1;
      shade[j] = before < 0 ? 0 : (shade[before] + 1) % SHADES;
    }
    before = j;
  }
  return shade;
}

export function buildJobModel(
  index: FabricIndex,
  queue: QueueAnswer,
  previous?: Assignments,
): JobModel {
  const size = index.hosts.length;
  const jobs = [...(queue.running ?? [])].sort(bySize);
  const known = parsed.get(index);
  const kept = new Map<string, HostNodes>();
  parsed.set(index, kept);
  const nodesOf = (text: string): HostNodes => {
    const hit = kept.get(text) ?? known?.get(text) ?? parseHosts(index, text);
    kept.set(text, hit);
    return hit;
  };
  const running: RunningJob[] = jobs.map((job) => {
    const { nodes, missing } = nodesOf(job.nodes);
    return { job, color: OTHER_COLOR, nodes, ranges: rangesOf(nodes), missing };
  });
  const expected = new Uint8Array(size);
  const pending: PendingJob[] = (queue.pending ?? []).map((job) => {
    const { nodes } = nodesOf(job.expected_nodes);
    for (const n of nodes) expected[n] = 1;
    return { job, expected: nodes, ranges: rangesOf(nodes) };
  });
  const users = usersOf(size, running, pending);
  const assignments = assignColors(users, previous);
  for (const u of users) {
    u.color = u.mine ? MINE_COLOR : (assignments.get(u.user) ?? OTHER_COLOR);
  }
  const hue = new Map(users.map((u) => [u.user, u.color]));
  for (const r of running) r.color = r.job.mine ? MINE_COLOR : hue.get(r.job.user)!;

  // Yours first, then the largest: `running` is already in that order of size.
  const order = running.map((_, i) => i);
  order.sort((a, b) => Number(running[b].job.mine) - Number(running[a].job.mine) || a - b);
  const { start, onNode } = jobsByNode(size, running, order);
  const colors = new Uint16Array(size);
  const outline = new Uint8Array(size);
  const owner = new Int32Array(size).fill(-1);
  let shared = 0;
  let busy = 0;
  for (let n = 0; n < size; n++) {
    if (start[n + 1] === start[n]) continue;
    const first = running[onNode[start[n]]];
    busy += 1;
    if (start[n + 1] - start[n] > 1) shared += 1;
    owner[n] = onNode[start[n]];
    colors[n] = first.color;
    outline[n] = first.job.mine ? 1 : 0;
  }
  const ofJob = shadesOf(running.length, owner);
  const shade = new Uint8Array(size);
  for (let n = 0; n < size; n++) if (owner[n] >= 0) shade[n] = ofJob[owner[n]];
  return {
    running,
    pending,
    colors,
    shade,
    outline,
    expected,
    owner,
    start,
    onNode,
    shared,
    busy,
    users,
    assignments,
    generatedAt: queue.generated_at ?? null,
  };
}

/** The first running job on a node, or null. */
export function jobAtNode(model: JobModel, node: number): RunningJob | null {
  const j = model.owner[node];
  return j === undefined || j < 0 ? null : model.running[j];
}

/** Every running job on a node, yours first, then the largest. */
export function jobsAtNode(model: JobModel, node: number): RunningJob[] {
  const out: RunningJob[] = [];
  for (let k = model.start[node]; k < model.start[node + 1]; k++) {
    out.push(model.running[model.onNode[k]]);
  }
  return out;
}

/** The distinct nodes of several node lists, ascending; `size` is the number of nodes. */
export function unionNodes(size: number, lists: ReadonlyArray<Int32Array>): Int32Array {
  if (lists.length === 1) return lists[0];
  const mask = new Uint8Array(size);
  let count = 0;
  for (const list of lists) {
    for (const n of list) {
      if (mask[n] === 0) count += 1;
      mask[n] = 1;
    }
  }
  const out = new Int32Array(count);
  for (let n = 0, at = 0; at < count; n++) if (mask[n] === 1) out[at++] = n;
  return out;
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
}

export const NO_RAIL_FILTERS: RailFilters = Object.freeze({
  mine: false,
  crab: false,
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

/** The jobs of the rail: running jobs largest first, pending jobs in the queue's order. */
export function railRows(
  model: JobModel,
  filters: RailFilters,
  search: string,
): { running: RunningJob[]; pending: PendingJob[] } {
  const needle = search.trim().toLowerCase();
  return {
    running: model.running.filter((r) => matches(r.job, filters, needle)),
    pending: model.pending.filter((p) => matches(p.job, filters, needle)),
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

/** Select the nodes of a job, an array or a user in one undo step, labelled with their name. */
export function selectNodes(
  selection: NodeSelection,
  nodes: ArrayLike<number>,
  mode: SelectMode,
  label: string,
): void {
  selection.selectMatching(maskOf(selection.size, nodes), mode, label);
}

/** The text of the rail's banner when the site shows only your jobs; null otherwise. */
export function visibilityNote(queue: QueueAnswer | null): string | null {
  return queue !== null && queue.visibility === "own" ? "This cluster shows only your jobs" : null;
}
