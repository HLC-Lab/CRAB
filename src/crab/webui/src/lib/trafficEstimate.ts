// Estimated traffic on the fabric map: how loaded each cable is, worked out in the browser from the
// running jobs of the queue. No counter is read, so the numbers are relative (never Gb/s) and the
// busiest cable is always 100 %. Pure: no Vue, no fetch.
//
// The model: a job of N nodes sends the same amount between every pair of its nodes. Of that, the
// share that has to cross a cut of the fabric is the nodes inside times the nodes outside, over N.
// So one uplink (a group's cable to its parent) carries n * (N - n) / N for the job's n nodes under
// that group, a global or local link between two groups carries n_a * n_b / N, and a job that sits
// inside one leaf loads nothing. The loads of the running jobs add up; a cable of several links
// (`mult`) shares its load between them. A torus has no estimate yet.
//
// Where the fabric says that a level's groups reach each other directly (an `across` join), there is
// no cable above them: two groups' traffic is on their own links, shared between as many as the join
// says, and not known when it says none.

import type { CableLoad } from "@/lib/fabricDrawColors";
import type { FabricIndex } from "@/lib/fabricIndex";
import { joinAcross } from "@/lib/fabricJoins";
import type { FabricLayout, LayoutCable } from "@/lib/fabricLayout";
import type { JobModel } from "@/lib/jobOverlay";

export interface TierSummary {
  /** `up:<level of the lower group>`, `global`, `local` or `torus`. */
  key: string;
  /** Plain words: "leaf → cell", "cell → top", "global". */
  label: string;
  /** Cables of the tier. */
  cables: number;
  /** Cables of the tier that carry load (above zero). */
  loaded: number;
  /** The busiest cable of the tier, 0..1 of the busiest cable overall (or of the link rate). */
  peak: number;
  /** The tier's share of all the load, 0..1. */
  share: number;
}

/** The load on the links that run directly between two groups, by `acrossKey`, 0..1. */
export interface AcrossLoad {
  /** The level of the groups. */
  level: number;
  /** Only the pairs with load; the others carry none. */
  value: Map<string, number>;
}

/** One key for a pair of group ids, whichever comes first. */
export const acrossKey = (a: string, b: string) => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);

export type EstimatedLoad = CableLoad & { across?: AcrossLoad };

export interface TrafficEstimate {
  /** Whether there is anything to draw: running jobs on a fabric that can be estimated. */
  available: boolean;
  /** Why not (or a remark about what is drawn); null when there is nothing to say. */
  note: string | null;
  /** 0..1 per `layout.cables`; nothing is dashed, every cable has an estimate. */
  load: EstimatedLoad;
  /** The load in relative units per cable, before it was divided by the peak. */
  raw: Float64Array;
  /** The biggest raw load: the cable that reads 100 %. */
  peak: number;
  /** Running jobs that load at least one cable. */
  jobs: number;
  /** Index into `layout.cables` of the busiest cable, or -1. */
  busiest: number;
  tiers: TierSummary[];
}

function none(layout: FabricLayout, note: string): TrafficEstimate {
  return {
    available: false,
    note,
    load: {
      value: new Float32Array(layout.cables.length),
      dashed: new Uint8Array(layout.cables.length),
    },
    raw: new Float64Array(layout.cables.length),
    peak: 0,
    jobs: 0,
    busiest: -1,
    tiers: [],
  };
}

/** Whole percent of a 0..1 load, "100" for the busiest cable. */
export function percent(value: number): number {
  return Math.round(Math.min(1, Math.max(0, value)) * 100);
}

// ---------------------------------------------------------------------------------------------
// Tiers: the kinds of cable a summary adds up

/** The word for a level of the fabric: its name, or the stem of its first group's id (`cell`). */
export function levelWord(index: FabricIndex, level: number): string {
  const named = index.levels.find((l) => l.index === level)?.name ?? "";
  if (named !== "" && !/^level\s*\d+$/i.test(named)) return named;
  const first = index.groups.find((g) => g.level === level);
  const stem = first ? first.id.replace(/[-_.]?\d+$/, "") : "";
  return stem !== "" ? stem : `level ${level}`;
}

/**
 * The tier key of one cable: `up:<level>` for an uplink to the next level, `up:<level>:<parent>`
 * for one that skips levels (a leaf straight under the top switch).
 */
export function tierKey(index: FabricIndex, cable: LayoutCable): string {
  if (cable.kind !== "uplink") return cable.kind;
  const at = index.groupIndexOf.get(cable.from);
  const level = at === undefined ? 0 : index.groups[at].level;
  const to = index.groupIndexOf.get(cable.to);
  const above = to === undefined ? level + 1 : index.groups[to].level;
  return above === level + 1 ? `up:${level}` : `up:${level}:${above}`;
}

export function tierLabel(index: FabricIndex, key: string): string {
  if (key.startsWith("up:")) {
    const [level, above] = key.slice(3).split(":").map(Number);
    return `${levelWord(index, level)} → ${levelWord(index, above ?? level + 1)}`;
  }
  return key === "global" ? "global" : key === "local" ? "local" : "torus";
}

const TIER_ORDER = ["up:0", "up:1", "up:2", "up:3", "up:4", "local", "global", "torus"];

/** A level-skipping uplink ranks just after the plain uplink of its level. */
function tierRank(key: string): number {
  const at = TIER_ORDER.indexOf(key);
  if (at !== -1) return at;
  const skipping = key.match(/^up:(\d+):\d+$/);
  const base = skipping ? TIER_ORDER.indexOf(`up:${skipping[1]}`) : -1;
  return base === -1 ? TIER_ORDER.length : base + 0.5;
}

/**
 * Per tier: how many cables, how many carry load, the busiest one and the tier's share of all the
 * load. `value` is 0..1 per cable, `known` says which cables count (all when omitted).
 */
export function summarizeTiers(
  index: FabricIndex,
  layout: FabricLayout,
  value: ArrayLike<number>,
  known?: ArrayLike<number>,
): TierSummary[] {
  const tiers = new Map<string, { cables: number; loaded: number; peak: number; sum: number }>();
  let total = 0;
  layout.cables.forEach((cable, i) => {
    if (known && known[i] === 0) return;
    const key = tierKey(index, cable);
    const tier = tiers.get(key) ?? { cables: 0, loaded: 0, peak: 0, sum: 0 };
    tier.cables += 1;
    if (value[i] > 0) {
      tier.loaded += 1;
      tier.peak = Math.max(tier.peak, value[i]);
      tier.sum += value[i];
      total += value[i];
    }
    tiers.set(key, tier);
  });
  return [...tiers.entries()]
    .sort((a, b) => tierRank(a[0]) - tierRank(b[0]))
    .map(([key, t]) => ({
      key,
      label: tierLabel(index, key),
      cables: t.cables,
      loaded: t.loaded,
      peak: t.peak,
      share: total > 0 ? t.sum / total : 0,
    }));
}

// ---------------------------------------------------------------------------------------------
// The estimate

/** The level whose groups reach each other directly, or null. */
function meshLevel(index: FabricIndex): { level: number; links: number | null } | null {
  for (const { index: level } of index.levels) {
    const fact = joinAcross(index, level);
    if (fact?.pattern === "every") return { level, links: fact.links };
  }
  return null;
}

/** Adds one job's traffic between the groups of a level, per link; true when it has any. */
function addAcross(
  into: Map<string, number>,
  index: FabricIndex,
  groups: number[],
  under: Uint32Array,
  total: number,
  links: number,
): boolean {
  const used = groups.filter((g) => under[g] > 0);
  used.forEach((a, i) => {
    for (const b of used.slice(i + 1)) {
      const key = acrossKey(index.groups[a].id, index.groups[b].id);
      into.set(key, (into.get(key) ?? 0) + (under[a] * under[b]) / total / Math.max(1, links));
    }
  });
  return used.length > 1;
}

/** The summary row of the direct links, its share taken from the sum of all loads. */
function acrossTier(groups: number, value: Map<string, number>, share: number): TierSummary {
  let peak = 0;
  for (const v of value.values()) peak = Math.max(peak, v);
  return {
    key: "global",
    label: "global",
    cables: (groups * (groups - 1)) / 2,
    loaded: value.size,
    peak,
    share,
  };
}

/** Nodes of one job under each group, walking every node up its chain of parents. */
function countUnder(index: FabricIndex, nodes: Int32Array, into: Uint32Array): void {
  into.fill(0);
  for (const node of nodes) {
    let g = index.leafOf[node];
    while (g >= 0) {
      into[g] += 1;
      g = index.groups[g].parent;
    }
  }
}

/** Whether all of a job's nodes sit in one leaf (or the job has fewer than two nodes). */
function insideOneLeaf(index: FabricIndex, nodes: Int32Array): boolean {
  if (nodes.length < 2) return true;
  const first = index.leafOf[nodes[0]];
  if (first < 0) return false;
  for (const node of nodes) if (index.leafOf[node] !== first) return false;
  return true;
}

export function estimateTraffic(
  index: FabricIndex,
  layout: FabricLayout,
  model: JobModel | null,
): TrafficEstimate {
  if (layout.strategy === "lattice") {
    return none(layout, "No traffic estimate for a torus yet.");
  }
  if (model === null || model.running.length === 0) {
    return none(layout, "No running jobs to estimate from.");
  }
  const cables = layout.cables;
  const from = new Int32Array(cables.length);
  const to = new Int32Array(cables.length);
  cables.forEach((cable, i) => {
    from[i] = index.groupIndexOf.get(cable.from) ?? -1;
    to[i] = index.groupIndexOf.get(cable.to) ?? -1;
  });
  const raw = new Float64Array(cables.length);
  const under = new Uint32Array(index.groups.length);
  const mesh = meshLevel(index);
  const across = new Map<string, number>();
  const meshGroups =
    mesh === null
      ? []
      : index.groups.map((_, g) => g).filter((g) => index.groups[g].level === mesh.level);
  // Uplinks out of a directly linked group do not exist, and the links between two of them are
  // counted from the join: neither cable of the layout counts.
  const exists = Uint8Array.from(cables, (cable, i) =>
    mesh !== null &&
    (cable.kind === "global" ||
      (cable.kind === "uplink" && index.groups[from[i]]?.level === mesh.level))
      ? 0
      : 1,
  );
  let jobs = 0;
  for (const job of model.running) {
    const total = job.nodes.length;
    if (insideOneLeaf(index, job.nodes)) continue;
    countUnder(index, job.nodes, under);
    let touched = false;
    for (let i = 0; i < cables.length; i++) {
      const cable = cables[i];
      if (from[i] < 0 || to[i] < 0 || !exists[i]) continue;
      let flow = 0;
      if (cable.kind === "uplink") {
        const n = under[from[i]];
        flow = (n * (total - n)) / total;
      } else if (cable.kind === "global" || cable.kind === "local") {
        flow = (under[from[i]] * under[to[i]]) / total;
      }
      if (flow > 0) {
        raw[i] += flow / Math.max(1, cable.mult);
        touched = true;
      }
    }
    if (mesh !== null && mesh.links !== null) {
      touched = addAcross(across, index, meshGroups, under, total, mesh.links) || touched;
    }
    if (touched) jobs += 1;
  }
  let peak = 0;
  let busiest = -1;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] > peak) {
      peak = raw[i];
      busiest = i;
    }
  }
  for (const v of across.values()) peak = Math.max(peak, v);
  const value = new Float32Array(cables.length);
  if (peak > 0) for (let i = 0; i < raw.length; i++) value[i] = raw[i] / peak;
  let cabled = 0;
  for (const v of value) cabled += v;
  let direct = 0;
  for (const [key, v] of across) {
    across.set(key, v / peak);
    direct += v / peak;
  }
  const all = cabled + direct;
  const tiers = summarizeTiers(index, layout, value, exists).map((t) => ({
    ...t,
    share: all > 0 ? (t.share * cabled) / all : 0,
  }));
  if (mesh !== null && mesh.links !== null) {
    tiers.push(acrossTier(meshGroups.length, across, all > 0 ? direct / all : 0));
  }
  const load: EstimatedLoad = { value, dashed: new Uint8Array(cables.length) };
  if (mesh !== null && mesh.links !== null) load.across = { level: mesh.level, value: across };
  return {
    available: true,
    note:
      peak > 0
        ? null
        : "No running job spans more than one leaf, so no uplink carries job traffic.",
    load,
    raw,
    peak,
    jobs,
    busiest,
    tiers,
  };
}

/** What a hovered cable says without the names: "85 % · estimated". */
export function estimateText(estimate: TrafficEstimate, cable: number): string {
  return `${percent(estimate.load.value[cable])} % · estimated`;
}

/** The hover line of a cable: "sw0029 → cell002: 85 % · estimated". */
export function estimateLine(
  layout: FabricLayout,
  estimate: TrafficEstimate,
  cable: number,
): string {
  const c = layout.cables[cable];
  return `${c.from} → ${c.to}: ${estimateText(estimate, cable)}`;
}
