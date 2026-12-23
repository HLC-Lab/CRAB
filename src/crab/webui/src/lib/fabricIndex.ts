// The fabric index: a fast view over a cluster's static fabric (node order, group ranges,
// parents, the profile of each node) and the polled node states as typed arrays with
// per-group counts. Pure: no Vue, no fetch. Node indices follow `expandHostlist(fabric.hosts)`;
// ranges are half-open `[start, end)` and merged, as `lib/selection.ts` expects.

import type {
  Fabric,
  FabricJoin,
  FabricLevel,
  FabricPhysicalKind,
  FabricProfile,
} from "@/api/types";
import { expandHostlist } from "@/lib/hostlist";
import { rangesFromIndices, type IndexRange } from "@/lib/selection";

/** The node-state buckets, in display order. A state the dashboard does not know counts as `other`. */
export const STATE_ORDER = [
  "idle",
  "mixed",
  "allocated",
  "reserved",
  "drained",
  "down",
  "off",
  "other",
] as const;
export type StateBucket = (typeof STATE_ORDER)[number];

/** Code of a node that is in no state hostlist. */
export const UNKNOWN_BUCKET = STATE_ORDER.length;
/** Columns of the per-group count table: the buckets plus `unknown`. */
export const BUCKET_COUNT = STATE_ORDER.length + 1;
/** `profileOf` value of a node that is in no profile. */
export const NO_PROFILE = 0xffff;

export interface IndexedGroup {
  id: string;
  /** 0 is the leaf level. */
  level: number;
  /** Index into `groups` of the parent, or -1 for a root. */
  parent: number;
  /** Indices into `groups` of the groups whose parent this is, in fabric order. */
  children: number[];
  /** The group's nodes as merged half-open index ranges. */
  ranges: IndexRange[];
  /** Number of nodes the group has in the node order. */
  count: number;
}

/** The preset's documented network: its source, its kinds and the kind of each group. */
export interface PhysicalIndex {
  source: string;
  kinds: FabricPhysicalKind[];
  /** Index into `kinds` of each group of `FabricIndex.groups`, or -1 when no kind describes it. */
  kindOf: Int16Array;
}

export interface FabricIndex {
  hash: string;
  /** Where the fabric came from (`slurm-topology`, `preset`, `flat`...). */
  source?: string;
  /** Set only when the preset documents the real network (`fabric_physical`). */
  physical?: PhysicalIndex | null;
  /** Host names in node order. */
  hosts: string[];
  indexOf: Map<string, number>;
  levels: FabricLevel[];
  groups: IndexedGroup[];
  groupIndexOf: Map<string, number>;
  /** Index into `groups` of each node's leaf group, or -1. */
  leafOf: Int32Array;
  /** Index into `profiles` of each node's profile, or `NO_PROFILE`. */
  profileOf: Uint16Array;
  profiles: FabricProfile[];
  /** Indices into `groups` of the groups without a parent. */
  roots: number[];
  /** What is linked to what; absent from an older CRAB's answer. */
  joins?: FabricJoin[];
  /** By group: 1 a switch, 0 only a container, -1 not said (a name in the scheduler's tree). */
  switchOf?: Int8Array;
}

export interface AppliedStates {
  /** Bucket code per node: an index into `STATE_ORDER`, or `UNKNOWN_BUCKET`. */
  codes: Uint8Array;
  /** `counts[group * BUCKET_COUNT + bucket]`: nodes of the group in that bucket. */
  counts: Uint32Array;
}

/** Node indices of the names a hostlist lists, ascending; names that are not nodes are dropped. */
function indicesOf(text: string, indexOf: Map<string, number>): number[] {
  const out: number[] = [];
  for (const name of expandHostlist(text)) {
    const index = indexOf.get(name);
    if (index !== undefined) out.push(index);
  }
  return out;
}

export function buildFabricIndex(fabric: Fabric): FabricIndex {
  const hosts = expandHostlist(fabric.hosts);
  const indexOf = new Map<string, number>();
  hosts.forEach((name, i) => indexOf.set(name, i));

  const groupIndexOf = new Map<string, number>();
  fabric.groups.forEach((group, i) => groupIndexOf.set(group.id, i));

  const groups: IndexedGroup[] = fabric.groups.map((group) => {
    const nodes = indicesOf(group.hosts, indexOf).sort((a, b) => a - b);
    const ranges = rangesFromIndices(nodes);
    let count = 0;
    for (const [start, end] of ranges) count += end - start;
    const parent = group.parent == null ? undefined : groupIndexOf.get(group.parent);
    return {
      id: group.id,
      level: group.level,
      parent: parent ?? -1,
      children: [],
      ranges,
      count,
    };
  });

  const roots: number[] = [];
  const leafOf = new Int32Array(hosts.length).fill(-1);
  groups.forEach((group, i) => {
    if (group.parent === -1) roots.push(i);
    else groups[group.parent].children.push(i);
    if (group.level === 0) {
      for (const [start, end] of group.ranges) leafOf.fill(i, start, end);
    }
  });

  // A leaf can hang straight under a higher switch (a login leaf under the top, with no level-1
  // switch of its own): the groups of a higher level come first and such a leaf last, as the
  // scheduler lists them. The sort is stable, so equal levels keep the fabric's order.
  for (const group of groups) group.children.sort((a, b) => groups[b].level - groups[a].level);

  const profileOf = new Uint16Array(hosts.length).fill(NO_PROFILE);
  fabric.profiles.forEach((profile, i) => {
    for (const node of indicesOf(profile.hosts, indexOf)) profileOf[node] = i;
  });

  let physical: PhysicalIndex | null = null;
  if (fabric.physical) {
    const kinds = fabric.physical.kinds;
    const kindOf = new Int16Array(groups.length).fill(-1);
    fabric.groups.forEach((group, i) => {
      const k = group.physical;
      if (typeof k === "number" && k >= 0 && k < kinds.length) kindOf[i] = k;
    });
    physical = { source: fabric.physical.source, kinds, kindOf };
  }

  return {
    hash: fabric.hash,
    source: fabric.source,
    physical,
    joins: fabric.joins,
    switchOf: Int8Array.from(fabric.groups, (g) => (g.switch == null ? -1 : g.switch ? 1 : 0)),
    hosts,
    indexOf,
    levels: fabric.levels,
    groups,
    groupIndexOf,
    leafOf,
    profileOf,
    profiles: fabric.profiles,
    roots,
  };
}

/** A node's leaf group and its ancestors, ending at the top: indices into `index.groups`. */
export function chainOf(index: FabricIndex, node: number): number[] {
  const chain: number[] = [];
  let group = index.leafOf[node];
  while (group !== -1 && group !== undefined) {
    chain.push(group);
    group = index.groups[group].parent;
  }
  return chain;
}

/** Bucket code of each state name; an unlisted name is `other`. */
function bucketOf(state: string): number {
  const code = (STATE_ORDER as readonly string[]).indexOf(state);
  return code === -1 ? STATE_ORDER.indexOf("other") : code;
}

/** Turn a state answer (`state name -> hostlist`) into a bucket code per node and counts per group. */
export function applyStates(index: FabricIndex, states: Record<string, string>): AppliedStates {
  const codes = new Uint8Array(index.hosts.length).fill(UNKNOWN_BUCKET);
  for (const [state, text] of Object.entries(states)) {
    const code = bucketOf(state);
    for (const node of indicesOf(text, index.indexOf)) codes[node] = code;
  }
  const counts = new Uint32Array(index.groups.length * BUCKET_COUNT);
  index.groups.forEach((group, g) => {
    const base = g * BUCKET_COUNT;
    for (const [start, end] of group.ranges) {
      for (let node = start; node < end; node++) counts[base + codes[node]] += 1;
    }
  });
  return { codes, counts };
}
