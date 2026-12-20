// What a finished run got, in words: a job's layout record (requested groups next to the hosts
// they were placed on) turned into table rows and one summary line. Pure: the Placement section
// only renders what `describePlacement` returns.

import type { FabricLevel, JobPlacement, PlacedHost, PlacementGroup } from "@/api/types";
import { compressHostlist } from "@/lib/hostlist";

/** The names of the two switch levels a run records: the leaf and the one above it. */
export interface LevelNames {
  leaf: string;
  above: string;
}

/** The wording when the record has no switch facts to name leaves with. */
export const NO_FACTS = "switch facts unavailable";

/** Level names are the fabric's (leaf first); without a fabric they are "leaf" and "level 1". */
export function levelNamesOf(levels: readonly FabricLevel[] | null | undefined): LevelNames {
  const named = (index: number, fallback: string): string => {
    const found = levels?.find((level) => level.index === index)?.name.trim();
    return found ? found : fallback;
  };
  return { leaf: named(0, "leaf"), above: named(1, "level 1") };
}

export interface PlacementRow {
  name: string;
  /** The request: node count or share, then the switch label, `within` and pinned hosts. */
  requested: string;
  /** The hosts the group got, as a compact Slurm hostlist. */
  hosts: string;
  /** How many hosts it got. */
  count: number;
  /** The leaf switches of the group, compact, or the no-facts wording. */
  leaves: string;
  /** The level-1 switches of the group, compact; empty when the record has none. */
  above: string;
}

export interface PlacementView {
  /** "48 nodes, 1 cell, 3 leaves, requested layout met". */
  summary: string;
  met: boolean;
  /** The engine's reasons; shown when the layout was not met. */
  reasons: string[];
  rows: PlacementRow[];
  names: LevelNames;
  /** The seed of a random order, null otherwise. */
  seed: number | null;
}

function plural(count: number, noun: string): string {
  if (count === 1) return noun;
  if (noun === "leaf") return "leaves";
  // A fallback name such as "level 1" names a switch level, not a thing: "level 1 switches".
  if (/^level \d+$/.test(noun)) return `${noun} switches`;
  return `${noun}s`;
}

function singularOf(noun: string): string {
  return /^level \d+$/.test(noun) ? `${noun} switch` : noun;
}

function count(n: number, noun: string): string {
  return `${n} ${n === 1 ? singularOf(noun) : plural(n, noun)}`;
}

/** Distinct names in first-seen order. */
function distinct(values: Iterable<string | null | undefined>): string[] {
  const seen = new Set<string>();
  for (const value of values) {
    if (value) seen.add(value);
  }
  return [...seen];
}

/** A compact hostlist, or the plain names when one is not a valid hostlist entry. */
function compact(names: string[]): string {
  try {
    return compressHostlist(names);
  } catch {
    return names.join(",");
  }
}

function requestedText(group: PlacementGroup): string {
  const request = group.requested;
  const parts: string[] = [];
  if (request.nodes != null) {
    parts.push(`${request.nodes} ${request.nodes === 1 ? "node" : "nodes"}`);
  } else if (request.share != null) {
    parts.push(`${request.share}% of the nodes`);
  } else {
    parts.push("no size given");
  }
  if (request.switch) parts.push(`switch ${request.switch}`);
  if (request.within) parts.push(`within ${request.within}`);
  if (request.hosts && request.hosts.length) parts.push(`hosts ${compact(request.hosts)}`);
  return parts.join(", ");
}

function leavesText(hosts: PlacedHost[]): { leaves: string; above: string } {
  const leaves = distinct(hosts.map((host) => host.switch));
  const above = distinct(hosts.map((host) => host.above));
  if (leaves.length === 0) return { leaves: hosts.length ? NO_FACTS : "", above: "" };
  const without = hosts.filter((host) => !host.switch).length;
  const note = without > 0 ? ` (${without} without switch facts)` : "";
  return { leaves: compact(leaves) + note, above: compact(above) };
}

function summaryOf(placement: JobPlacement, names: LevelNames, allHosts: PlacedHost[]): string {
  const parts = [count(allHosts.length, "node")];
  const leaves = distinct(allHosts.map((host) => host.switch));
  const above = distinct(allHosts.map((host) => host.above));
  if (leaves.length === 0) {
    parts.push(NO_FACTS);
  } else {
    if (above.length > 0) parts.push(count(above.length, names.above));
    parts.push(count(leaves.length, names.leaf));
  }
  parts.push(placement.met ? "requested layout met" : "requested layout not met");
  return parts.join(", ");
}

/** The rows and the one-line summary of a run's placement. */
export function describePlacement(
  placement: JobPlacement,
  names: LevelNames = levelNamesOf(null),
): PlacementView {
  const rows: PlacementRow[] = placement.groups.map((group) => {
    const { leaves, above } = leavesText(group.hosts);
    return {
      name: group.name,
      requested: requestedText(group),
      hosts: compact(group.hosts.map((host) => host.host)),
      count: group.hosts.length,
      leaves,
      above,
    };
  });
  const allHosts = placement.groups.flatMap((group) => group.hosts);
  return {
    summary: summaryOf(placement, names, allHosts),
    met: placement.met,
    reasons: placement.reasons,
    rows,
    names,
    seed: placement.seed ?? null,
  };
}
