// The cables from a node to its switch: how many and how fast. One answer for the whole page. What
// `crab probe` measured on a node of its profile (`network_ports`) wins; else the preset's
// `node_links` of its leaf's kind; else nothing is known. The two are never merged, and `source`
// says which one it is. Pure.

import { countOf } from "@/lib/plural";
import { NO_PROFILE, type FabricIndex } from "@/lib/fabricIndex";
import type { Scene } from "@/lib/fabricSceneModel";

export interface NodeCables {
  /** Gb/s of each cable, null for one whose rate nobody gave; empty when the count is not known. */
  gbps: (number | null)[];
  source: "measured" | "documented" | null;
  /** How many nodes use one card, as the preset says; null when it says nothing. */
  sharedBy: number | null;
  /** The preset's words on its cables, or on a measurement what the preset says differently. */
  note: string | null;
}

/** The cables of a node; `leafKind` indexes `physical.kinds`, by default the kind of its leaf. */
export function cablesOfNode(index: FabricIndex, host: number, leafKind?: number): NodeCables {
  const leaf = index.leafOf[host];
  const k = leafKind ?? (leaf === undefined ? -1 : (index.physical?.kindOf[leaf] ?? -1));
  const said = index.physical?.kinds[k]?.node_links ?? null;
  const sharedBy = said?.shared_by ?? null;
  const profile = host < 0 ? NO_PROFILE : (index.profileOf[host] ?? NO_PROFILE);
  const ports = profile === NO_PROFILE ? null : (index.profiles[profile]?.network_ports ?? null);
  if (ports) return { gbps: ports.gbps, source: "measured", sharedBy, note: ports.note ?? null };
  if (said) {
    const gbps = Array<number>(said.count).fill(said.gbps);
    return { gbps, source: "documented", sharedBy, note: said.note ?? null };
  }
  return { gbps: [], source: null, sharedBy: null, note: null };
}

/**
 * "4 × 200 Gb/s", "200 Gb/s" for one, "2 × 200 + 25 Gb/s" for rates that differ (never a mean),
 * "4 cables" when no rate is known.
 */
export function ratesText(gbps: readonly (number | null)[]): string {
  const times = new Map<number, number>();
  for (const r of gbps) if (r !== null) times.set(r, (times.get(r) ?? 0) + 1);
  const known = [...times].map(([r, n]) => (n > 1 ? `${n} × ${r}` : String(r)));
  const unknown = gbps.filter((r) => r === null).length;
  if (known.length === 0) return countOf(unknown, "cable");
  const rates = `${known.join(" + ")} Gb/s`;
  return unknown > 0 ? `${rates} + ${countOf(unknown, "cable")}` : rates;
}

/** The cables in words, with the card the preset says several nodes use. */
export function cablesText({ gbps, sharedBy }: NodeCables): string {
  const base = ratesText(gbps);
  return sharedBy !== null && sharedBy > 1 ? `${base}, card shared by ${sharedBy} nodes` : base;
}

/** The most kinds of cable a card names before it only says they differ. */
const MOST_NAMED = 3;

/**
 * The cables of several nodes in one line, or null when none is known. Measured ones say so; a
 * documented one says so too when it stands beside something else.
 */
export function cablesSummary(index: FabricIndex, hosts: Iterable<number>): string | null {
  const found = new Map<string, NodeCables>();
  let unknown = false;
  for (const host of hosts) {
    const c = cablesOfNode(index, host);
    if (c.source === null) unknown = true;
    else found.set(`${c.source} ${cablesText(c)}`, c);
  }
  if (found.size === 0) return null;
  if (found.size > MOST_NAMED) return "differ between nodes";
  const mixed = found.size > 1 || unknown;
  const parts = [...found.values()].map((c) =>
    c.source === "measured" || mixed ? `${cablesText(c)} · ${c.source}` : cablesText(c),
  );
  if (unknown) parts.push("others not known");
  return parts.join(", ");
}

/** The cables of these nodes to their switch, one for a node nobody counted; a card that several
 * nodes share counts once. */
export function cablesInAll(index: FabricIndex, hosts: Iterable<number>, kind?: number): number {
  let n = 0;
  for (const host of hosts) {
    const c = cablesOfNode(index, host, kind);
    n += Math.max(1, c.gbps.length) / Math.max(1, c.sharedBy ?? 1);
  }
  return Math.ceil(n - 1e-6);
}

/** The ports of a leaf switch its nodes' cables take. */
export function cablesOnSwitch(scene: Scene, sw: number): number {
  let n = 0;
  for (const leaf of scene.leaves) {
    if (leaf.switchId !== sw) continue;
    const hosts = scene.nodes.host.subarray(leaf.nodeStart, leaf.nodeEnd);
    n += cablesInAll(scene.index, hosts, leaf.kind);
  }
  return n;
}

/** The Gb/s of all these nodes' cables, or null unless every node's cables and rates are known. */
export function cableBandwidth(index: FabricIndex, hosts: Iterable<number>): number | null {
  let sum = 0;
  for (const host of hosts) {
    const c = cablesOfNode(index, host);
    if (c.gbps.length === 0 || c.gbps.includes(null)) return null;
    sum += c.gbps.reduce<number>((a, r) => a + (r ?? 0), 0) / Math.max(1, c.sharedBy ?? 1);
  }
  return sum > 0 ? sum : null;
}

/** The hosts under a group, by its ranges. */
export function hostsUnder(index: FabricIndex, group: number): number[] {
  const out: number[] = [];
  for (const [start, end] of index.groups[group]?.ranges ?? [])
    for (let host = start; host < end; host++) out.push(host);
  return out;
}
