// Measured traffic on the fabric map: the answer of `GET /api/remotes/{name}/traffic` (see
// `crab traffic`) turned into what the map draws. Two kinds of data, either may be missing:
//   - NIC rates of the nodes of the user's own running jobs: they colour each node's own cable and
//     say Gb/s out and in and whether the port waits for credit (`xmit_wait`);
//   - per-link loads an administrator publishes (0..1 of the link rate): matched to the map's
//     cables by group id or switch name; names the map does not know are listed as unmatched.
// A cable with no data is dashed. Nothing here guesses a value. Pure: no Vue, no fetch.

import type { TrafficAnswer } from "@/api/types";
import type { CableLoad } from "@/lib/fabricDrawColors";
import type { FabricIndex } from "@/lib/fabricIndex";
import type { FabricLayout } from "@/lib/fabricLayout";
import { groupTitle, layoutHint } from "@/lib/fabricNames";
import { percent, summarizeTiers, type TierSummary } from "@/lib/trafficEstimate";

/** A port waits "high" when it is at least this share of the busiest port of the answer ... */
export const HIGH_WAIT_SHARE = 0.5;
/** ... and at least this many credit-wait ticks per second (below it nothing is congested). */
export const HIGH_WAIT_FLOOR = 50;

export type TrafficSource = "measured" | "estimated" | "none";

export interface NicReading {
  name: string;
  kind: string;
  /** Gb/s, null when it could not be worked out. */
  out: number | null;
  in: number | null;
  /** `xmit_wait` ticks per second, null when the NIC has no such counter. */
  wait: number | null;
  waitHigh: boolean;
}

export interface MeasuredTraffic {
  /** Something to draw: a node with a rate, or an admin link that matches a cable. */
  available: boolean;
  /** Why nothing is drawn (the payload's first note or its `note`); null when available. */
  reason: string | null;
  /** Cables: value 0..1 (the link rate used) with `dashed` set where no link was reported; nodes: busiest NIC over the busiest of the answer. */
  load: CableLoad;
  /** `xmit_wait` per cable, NaN where the link has none. */
  cableWait: Float32Array;
  cableWaitHigh: Uint8Array;
  /** NIC readings per node index. */
  nics: Map<number, NicReading[]>;
  /** Nodes with a rate. */
  nodes: number;
  /** The busiest NIC rate in the answer, Gb/s (out or in), 0 when none. */
  peakGbps: number;
  /** Admin links that matched a cable, and the names of those that did not ("a ↔ b"). */
  matched: number;
  unmatched: string[];
  linksStale: boolean;
  linksSource: string | null;
  failed: number;
  skippedJobs: number;
  notes: string[];
  generatedAt: string | null;
  tiers: TierSummary[];
}

function unavailable(layout: FabricLayout, nodeCount: number, reason: string): MeasuredTraffic {
  return {
    available: false,
    reason,
    load: {
      value: new Float32Array(layout.cables.length),
      dashed: new Uint8Array(layout.cables.length).fill(1),
      node: new Float32Array(nodeCount),
      nodeKnown: new Uint8Array(nodeCount),
    },
    cableWait: new Float32Array(layout.cables.length).fill(NaN),
    cableWaitHigh: new Uint8Array(layout.cables.length),
    nics: new Map(),
    nodes: 0,
    peakGbps: 0,
    matched: 0,
    unmatched: [],
    linksStale: false,
    linksSource: null,
    failed: 0,
    skippedJobs: 0,
    notes: [],
    generatedAt: null,
    tiers: [],
  };
}

function isRate(v: number | null | undefined): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0;
}

function isHigh(wait: number | null, max: number): boolean {
  return wait !== null && wait >= HIGH_WAIT_FLOOR && wait >= HIGH_WAIT_SHARE * max;
}

/** The busiest direction of a NIC, Gb/s, or null when neither rate is known. */
function busiest(nic: NicReading): number | null {
  const rates = [nic.out, nic.in].filter((r): r is number => r !== null);
  return rates.length > 0 ? Math.max(...rates) : null;
}

export function measureTraffic(
  index: FabricIndex,
  layout: FabricLayout,
  answer: TrafficAnswer | null,
): MeasuredTraffic {
  const nodeCount = index.hosts.length;
  if (answer === null) return unavailable(layout, nodeCount, "No measurement yet.");
  if (answer.available === false) {
    return unavailable(layout, nodeCount, answer.note ?? "This cluster has no traffic to measure.");
  }
  const out = unavailable(layout, nodeCount, "");
  out.notes = [...(answer.notes ?? [])];
  out.generatedAt = answer.generated_at ?? null;
  out.linksSource = answer.links_source ?? null;
  out.linksStale = answer.links_stale === true;
  out.failed = (answer.failed ?? []).length;
  out.skippedJobs = answer.skipped_jobs ?? 0;

  // NIC rates per node.
  let maxWaitNic = 0;
  for (const host of Object.values(answer.hosts ?? {})) {
    for (const nic of host.nics ?? []) {
      if (isRate(nic.xmit_wait_per_s)) maxWaitNic = Math.max(maxWaitNic, nic.xmit_wait_per_s);
    }
  }
  const perNode = new Map<number, number>();
  for (const [host, entry] of Object.entries(answer.hosts ?? {})) {
    const at = index.indexOf.get(host);
    if (at === undefined) continue;
    const readings: NicReading[] = (entry.nics ?? []).map((nic) => {
      const wait = isRate(nic.xmit_wait_per_s) ? nic.xmit_wait_per_s : null;
      return {
        name: nic.name,
        kind: nic.kind,
        out: isRate(nic.gbps_out) ? nic.gbps_out : null,
        in: isRate(nic.gbps_in) ? nic.gbps_in : null,
        wait,
        waitHigh: isHigh(wait, maxWaitNic),
      };
    });
    out.nics.set(at, readings);
    let best: number | null = null;
    for (const r of readings) {
      const rate = busiest(r);
      if (rate !== null) best = best === null ? rate : Math.max(best, rate);
    }
    if (best !== null) {
      perNode.set(at, best);
      out.peakGbps = Math.max(out.peakGbps, best);
    }
  }
  out.nodes = perNode.size;
  for (const [at, rate] of perNode) {
    out.load.node![at] = out.peakGbps > 0 ? rate / out.peakGbps : 0;
    out.load.nodeKnown![at] = 1;
  }

  // Admin link loads, matched to cables by their two group names (either order).
  const byPair = new Map<string, number[]>();
  layout.cables.forEach((cable, i) => {
    if (cable.kind === "torus") return;
    for (const key of [`${cable.from}\u0000${cable.to}`, `${cable.to}\u0000${cable.from}`]) {
      const list = byPair.get(key) ?? [];
      list.push(i);
      byPair.set(key, list);
    }
  });
  let maxWaitLink = 0;
  for (const link of answer.links ?? []) {
    if (isRate(link.xmit_wait)) maxWaitLink = Math.max(maxWaitLink, link.xmit_wait);
  }
  const known = new Uint8Array(layout.cables.length);
  // A switch the map knows is named as the map names it; one it does not know keeps its raw id.
  const hint = layoutHint(layout);
  const nameOf = (id: string): string => {
    const at = index.groupIndexOf.get(id);
    return at === undefined ? id : groupTitle(index, at, hint);
  };
  for (const link of answer.links ?? []) {
    const cables = byPair.get(`${link.a}\u0000${link.b}`);
    if (!cables || !Number.isFinite(link.load)) {
      out.unmatched.push(`${nameOf(link.a)} ↔ ${nameOf(link.b)}`);
      continue;
    }
    out.matched += 1;
    const load = Math.min(1, Math.max(0, link.load));
    const wait = isRate(link.xmit_wait) ? link.xmit_wait : null;
    for (const i of cables) {
      // Several lines for one cable: the busiest wins.
      if (known[i] === 0 || load > out.load.value[i]) out.load.value[i] = load;
      known[i] = 1;
      out.load.dashed[i] = 0;
      if (wait !== null && !(out.cableWait[i] >= wait)) out.cableWait[i] = wait;
      if (isHigh(wait, maxWaitLink)) out.cableWaitHigh[i] = 1;
    }
  }
  out.tiers = summarizeTiers(index, layout, out.load.value, known);

  out.available = out.nodes > 0 || out.matched > 0;
  if (!out.available) {
    out.reason = out.notes[0] ?? answer.note ?? "No counters could be read.";
  } else {
    out.reason = null;
  }
  return out;
}

/** What a hovered cable says when a measurement stands behind it, without the names: "62 % of link rate · measured". */
export function measuredCableText(measured: MeasuredTraffic, cable: number): string {
  if (measured.load.dashed[cable] !== 0) return "no counter · measured";
  const parts = [`${percent(measured.load.value[cable])} % of link rate`];
  const wait = measured.cableWait[cable];
  if (measured.cableWaitHigh[cable] === 1) parts.push("xmit_wait high");
  else if (Number.isFinite(wait) && wait > 0) parts.push(`xmit_wait ${Math.round(wait)}/s`);
  return `${parts.join(" · ")} · measured`;
}

/** The hover line of a cable: "cell023 → top: 91 % of link rate · xmit_wait high · measured". */
export function measuredCableLine(
  layout: FabricLayout,
  measured: MeasuredTraffic,
  cable: number,
): string {
  const c = layout.cables[cable];
  return `${c.from} → ${c.to}: ${measuredCableText(measured, cable)}`;
}

function gbps(v: number | null): string {
  return v === null ? "?" : v.toFixed(1);
}

/** One NIC's reading in words: "11.0 Gb/s out, 1.0 in · xmit_wait high". */
export function nicText(nic: NicReading): string {
  const parts: string[] = [];
  if (nic.out === null && nic.in === null) parts.push("no rate");
  else parts.push(`${gbps(nic.out)} Gb/s out, ${gbps(nic.in)} in`);
  if (nic.waitHigh) parts.push("xmit_wait high");
  else if (nic.wait !== null && nic.wait > 0) parts.push(`xmit_wait ${Math.round(nic.wait)}/s`);
  return parts.join(" · ");
}

/** The lines of a node's cable, one per NIC: "node0012 mlx5_0:1: 41.2 Gb/s out · xmit_wait high · measured". */
export function measuredNodeLines(
  index: FabricIndex,
  measured: MeasuredTraffic,
  node: number,
): string[] {
  const readings = measured.nics.get(node);
  if (!readings) return [];
  return readings.map((nic) => `${index.hosts[node]} ${nic.name}: ${nicText(nic)} · measured`);
}

/**
 * Which source the map draws. `preferred` is the user's pick and counts only when that source has
 * data; otherwise measured wins over estimated, and with neither the answer is `none`. `both` says
 * whether there is a choice to offer.
 */
export function pickSource(
  estimated: boolean,
  measured: boolean,
  preferred: TrafficSource | null,
): { source: TrafficSource; both: boolean } {
  const both = estimated && measured;
  if (preferred === "estimated" && estimated) return { source: "estimated", both };
  if (preferred === "measured" && measured) return { source: "measured", both };
  if (measured) return { source: "measured", both };
  if (estimated) return { source: "estimated", both };
  return { source: "none", both };
}
