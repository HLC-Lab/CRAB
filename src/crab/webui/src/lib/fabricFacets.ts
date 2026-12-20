// The logic behind the fabric view's controls, pure and without Vue: facets that dim and recount
// (partition, GPU type, feature, "idle now"), the hostlist box in both directions, the numbers of
// the result bar and the mode kept in the URL.
//
// A mask is a `Uint8Array` over the node order, 1 where a node matches; `null` means "no facet is
// active, every node matches". Nothing here changes the selection except `applyHostlistText`.

import {
  BUCKET_COUNT,
  NO_PROFILE,
  STATE_ORDER,
  UNKNOWN_BUCKET,
  type AppliedStates,
  type FabricIndex,
} from "@/lib/fabricIndex";
import { pluralNoun, unitNoun } from "@/lib/fabricNames";
import type { NodeSelection } from "@/lib/selection";

// ---------------------------------------------------------------------------------------------
// Mode

export type FabricMode = "state" | "jobs" | "traffic";
export const FABRIC_MODES: FabricMode[] = ["state", "jobs", "traffic"];

/** The mode a `?mode=` query value names; anything else is the default, `state`. */
export function modeFromQuery(value: unknown): FabricMode {
  const first = Array.isArray(value) ? value[0] : value;
  return FABRIC_MODES.find((mode) => mode === first) ?? "state";
}

/** The query value for a mode; the default mode keeps the URL clean. */
export function modeQuery(mode: FabricMode): string | undefined {
  return mode === "state" ? undefined : mode;
}

/** The page's query with the mode set; the default mode removes `mode` and keeps the other keys. */
export function withMode(
  query: Record<string, unknown>,
  mode: FabricMode,
): Record<string, unknown> {
  const next = { ...query };
  const value = modeQuery(mode);
  if (value === undefined) delete next.mode;
  else next.mode = value;
  return next;
}

// ---------------------------------------------------------------------------------------------
// Facets

/** Chosen values per facet: within a facet any value matches, across facets all must. */
export interface Facets {
  partitions: string[];
  gpuTypes: string[];
  features: string[];
  /** Only nodes whose state is `idle` right now. */
  idleNow: boolean;
}

export type FacetKey = "partitions" | "gpuTypes" | "features";
export interface FacetOption {
  value: string;
  count: number;
}

/** Value of the GPU type facet for a node without GPUs. */
export const NO_GPU = "none";

export function NO_FACETS(): Facets {
  return { partitions: [], gpuTypes: [], features: [], idleNow: false };
}

export function facetsActive(f: Facets): boolean {
  return f.partitions.length + f.gpuTypes.length + f.features.length > 0 || f.idleNow;
}

const IDLE = STATE_ORDER.indexOf("idle");

/** The values one profile has for a facet. */
function profileValues(index: FabricIndex, profile: number, key: FacetKey): string[] {
  const p = index.profiles[profile];
  if (key === "partitions") return p.partitions ?? [];
  if (key === "features") return p.features ?? [];
  return [p.gpus > 0 ? (p.gpu_type ?? "gpu") : NO_GPU];
}

/** Per profile: does it pass every profile facet except `skip`? */
function profilePasses(index: FabricIndex, f: Facets, skip: FacetKey | null): Uint8Array {
  const out = new Uint8Array(index.profiles.length).fill(1);
  const keys: FacetKey[] = ["partitions", "gpuTypes", "features"];
  for (const key of keys) {
    if (key === skip || f[key].length === 0) continue;
    for (let p = 0; p < out.length; p++) {
      if (out[p] === 0) continue;
      const values = profileValues(index, p, key);
      if (!f[key].some((wanted) => values.includes(wanted))) out[p] = 0;
    }
  }
  return out;
}

function profileFacetActive(f: Facets, skip: FacetKey | null): boolean {
  return (["partitions", "gpuTypes", "features"] as FacetKey[]).some(
    (key) => key !== skip && f[key].length > 0,
  );
}

function maskExcept(
  index: FabricIndex,
  states: AppliedStates | null,
  f: Facets,
  skip: FacetKey | null,
): Uint8Array | null {
  const byProfile = profileFacetActive(f, skip);
  const idle = f.idleNow && states !== null;
  if (!byProfile && !idle) return null;
  const passes = byProfile ? profilePasses(index, f, skip) : null;
  const n = index.hosts.length;
  const mask = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (passes !== null) {
      const p = index.profileOf[i];
      if (p === NO_PROFILE || passes[p] === 0) continue;
    }
    if (idle && states!.codes[i] !== IDLE) continue;
    mask[i] = 1;
  }
  return mask;
}

/** Which nodes pass the facets; null when none is active. "Idle now" is ignored without live state. */
export function facetMask(
  index: FabricIndex,
  states: AppliedStates | null,
  f: Facets,
): Uint8Array | null {
  return maskExcept(index, states, f, null);
}

/** How many nodes a mask lets through (`null` is every node). */
export function countMask(mask: Uint8Array | null, nodes: number): number {
  if (mask === null) return nodes;
  let n = 0;
  for (let i = 0; i < mask.length; i++) n += mask[i];
  return n;
}

/**
 * The choices of each profile facet, with the nodes behind each one. A count follows the other
 * facets but not its own, so picking one value never zeroes the siblings.
 */
export function facetOptions(
  index: FabricIndex,
  states: AppliedStates | null,
  f: Facets,
): Record<FacetKey, FacetOption[]> {
  const out = { partitions: [], gpuTypes: [], features: [] } as Record<FacetKey, FacetOption[]>;
  for (const key of ["partitions", "gpuTypes", "features"] as FacetKey[]) {
    const mask = maskExcept(index, states, f, key);
    const perProfile = new Array<number>(index.profiles.length).fill(0);
    for (let i = 0; i < index.hosts.length; i++) {
      const p = index.profileOf[i];
      if (p !== NO_PROFILE && (mask === null || mask[i] === 1)) perProfile[p] += 1;
    }
    const counts = new Map<string, number>();
    perProfile.forEach((n, p) => {
      for (const value of profileValues(index, p, key)) {
        counts.set(value, (counts.get(value) ?? 0) + n);
      }
    });
    out[key] = [...counts.entries()]
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
      .map(([value, count]) => ({ value, count }));
  }
  return out;
}

/**
 * The states the map draws while facets are on: a node that does not match turns into "no state"
 * (the dimmest chip) and every group's counts are recounted. The real states stay as they are.
 */
export function dimStates(
  index: FabricIndex,
  states: AppliedStates,
  mask: Uint8Array,
): AppliedStates {
  const codes = states.codes.slice();
  for (let i = 0; i < codes.length; i++) if (mask[i] === 0) codes[i] = UNKNOWN_BUCKET;
  const counts = new Uint32Array(index.groups.length * BUCKET_COUNT);
  index.groups.forEach((group, g) => {
    const base = g * BUCKET_COUNT;
    for (const [start, end] of group.ranges) {
      for (let node = start; node < end; node++) counts[base + codes[node]] += 1;
    }
  });
  return { codes, counts };
}

/** Whether any node has a known state: an answer that names none is as good as no answer. */
export function hasLiveState(states: AppliedStates | null): states is AppliedStates {
  if (states === null) return false;
  for (let i = 0; i < states.codes.length; i++) if (states.codes[i] !== UNKNOWN_BUCKET) return true;
  return false;
}

/** Nodes per state bucket among the matching nodes, `BUCKET_COUNT` entries. */
export function stateCounts(states: AppliedStates, mask: Uint8Array | null): number[] {
  const out = new Array<number>(BUCKET_COUNT).fill(0);
  for (let i = 0; i < states.codes.length; i++) {
    if (mask === null || mask[i] === 1) out[states.codes[i]] += 1;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// The fabric's own numbers and the selection's

export interface FabricCounts {
  nodes: number;
  /** Groups one level above the leaves (cells, or the groups of a dragonfly); 0 when there are none. */
  groups: number;
  groupNoun: [string, string];
  /** Leaf switches; 0 for a fabric without a switch tree. */
  leaves: number;
}

/** A fabric with three levels or more has cells above its leaves; one or two levels are flat. */
function hasCells(index: FabricIndex): boolean {
  return index.levels.length >= 3;
}

export function fabricCounts(index: FabricIndex, hint: string | null | undefined): FabricCounts {
  const tree = index.levels.length >= 2;
  let leaves = 0;
  let groups = 0;
  if (tree) {
    for (const g of index.groups) {
      if (g.level === 0) leaves += 1;
      else if (g.level === 1 && hasCells(index)) groups += 1;
    }
  }
  const unit = unitNoun(index, hint);
  const noun: [string, string] = [unit, pluralNoun(unit)];
  return { nodes: index.hosts.length, groups, groupNoun: noun, leaves };
}

function plural(n: number, noun: [string, string]): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? noun[0] : noun[1]}`;
}

/** The top bar's line: "4,248 nodes · 23 cells · 396 leaves". */
export function summaryLine(c: FabricCounts): string {
  const pieces = [plural(c.nodes, ["node", "nodes"])];
  if (c.groups > 0) pieces.push(plural(c.groups, c.groupNoun));
  if (c.leaves > 0) pieces.push(plural(c.leaves, ["leaf", "leaves"]));
  return pieces.join(" · ");
}

/** The time of day of an ISO timestamp in the browser's zone, or empty when there is none. */
export function clockText(iso: string | null | undefined): string {
  const date = new Date(iso ?? "");
  if (!iso || Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** The date and time of an ISO timestamp in the browser's zone, or empty when there is none. */
export function dateText(iso: string | null | undefined): string {
  const date = new Date(iso ?? "");
  if (!iso || Number.isNaN(date.getTime())) return "";
  return date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

export interface SelectionSummary {
  nodes: number;
  cells: number;
  leaves: number;
  /** Fewest and most GPUs per node among the selected nodes that have a profile; 0 and 0 when none. */
  gpusMin: number;
  gpusMax: number;
  /**
   * True when the selected nodes have no known GPU count (a site that hides node details gives
   * them one profile of unknown source): "no GPUs" would then be a claim nobody measured.
   */
  gpusUnknown: boolean;
  /** Selected nodes per state bucket; null without live state. */
  states: number[] | null;
}

export function summarizeSelection(
  index: FabricIndex,
  states: AppliedStates | null,
  selection: NodeSelection,
): SelectionSummary {
  const leaves = new Set<number>();
  const cells = new Set<number>();
  let gpusMin = Infinity;
  let gpusMax = -Infinity;
  let unknownProfiles = 0;
  const mix = states === null ? null : new Array<number>(BUCKET_COUNT).fill(0);
  const nodes = selection.indices();
  for (const node of nodes) {
    const leaf = index.leafOf[node];
    if (leaf !== -1) {
      leaves.add(leaf);
      const parent = index.groups[leaf].parent;
      if (parent !== -1 && hasCells(index) && index.groups[parent].level === 1) cells.add(parent);
    }
    const p = index.profileOf[node];
    if (p !== NO_PROFILE && index.profiles[p].source === "unknown") {
      unknownProfiles += 1;
    } else if (p !== NO_PROFILE) {
      const gpus = index.profiles[p].gpus;
      if (gpus < gpusMin) gpusMin = gpus;
      if (gpus > gpusMax) gpusMax = gpus;
    }
    if (mix !== null && states !== null) mix[states.codes[node]] += 1;
  }
  const known = gpusMin !== Infinity;
  return {
    nodes: nodes.length,
    cells: cells.size,
    leaves: index.levels.length >= 2 ? leaves.size : 0,
    gpusMin: known ? gpusMin : 0,
    gpusMax: known ? gpusMax : 0,
    gpusUnknown: !known && unknownProfiles > 0,
    states: mix,
  };
}

/** The result bar's text pieces: "10 nodes", "1 cell", "1 leaf", "4 GPUs/node". */
export function summaryParts(summary: SelectionSummary, counts: FabricCounts): string[] {
  const parts = [plural(summary.nodes, ["node", "nodes"])];
  if (summary.nodes === 0) return parts;
  // Leaves straight under the top switch are in no cell: "0 cells" next to a leaf would be odd.
  if (counts.groups > 0 && (summary.cells > 0 || summary.leaves === 0)) {
    parts.push(plural(summary.cells, counts.groupNoun));
  }
  if (counts.leaves > 0) parts.push(plural(summary.leaves, ["leaf", "leaves"]));
  const { gpusMin: lo, gpusMax: hi } = summary;
  if (summary.gpusUnknown) parts.push("GPUs unknown");
  else if (hi === 0) parts.push("no GPUs");
  else if (lo === hi) parts.push(`${lo} ${lo === 1 ? "GPU" : "GPUs"}/node`);
  else parts.push(`${lo} to ${hi} GPUs/node`);
  return parts;
}

// ---------------------------------------------------------------------------------------------
// The hostlist box

export interface HostlistApply {
  /** Why the text could not be read, or null. The selection is untouched when this is set. */
  error: string | null;
  /** Names in the text that are not nodes of this fabric; the others were selected. */
  unknown: string[];
}

/** The selection as a compact Slurm hostlist, the box's text when nobody is typing. */
export function hostlistText(selection: NodeSelection, index: FabricIndex): string {
  return selection.toHostlist(index.hosts);
}

/** Replace the selection with the nodes a hostlist names. Empty text clears it. */
export function applyHostlistText(
  selection: NodeSelection,
  index: FabricIndex,
  text: string,
): HostlistApply {
  try {
    const unknown = selection.fromHostlist(text.trim(), (name) => index.indexOf.get(name));
    return { error: null, unknown };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Not a hostlist.", unknown: [] };
  }
}

/** Put the selection's hostlist on the clipboard; false when there is nothing to copy or it failed. */
export async function copyHostlist(
  clipboard: { writeText(text: string): Promise<void> } | undefined,
  selection: NodeSelection,
  index: FabricIndex,
): Promise<boolean> {
  if (clipboard === undefined || selection.count() === 0) return false;
  try {
    await clipboard.writeText(hostlistText(selection, index));
    return true;
  } catch {
    return false;
  }
}
