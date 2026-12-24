// The documented network on the map. A preset may describe the real network behind Slurm's switch
// tree (`fabric_physical`): per kind of group the number of switches, the model, the links to the
// nodes and to the parent, the contention. This module turns those facts into the words the map
// and its hover cards use, and into the geometry of the switch glyph rows (the spines of an
// island, the groups of the core) and of the fan a leaf's uplink bundle makes towards them. Slurm's
// tree stays the layout; the facts label it. Pure: no Vue, no canvas. Without `physical` every
// function answers "nothing" and the map is what it was.

import { countOf } from "@/lib/plural";
import type { FabricNodeLinks, FabricPhysicalKind, FabricUpLinks } from "@/api/types";
import type { FabricIndex } from "@/lib/fabricIndex";
import {
  cableBandwidth,
  cablesOfNode,
  cablesSummary,
  cablesText,
  hostsUnder,
} from "@/lib/nodeCables";
import { CORE_BAND, type FabricLayout, type Rect } from "@/lib/fabricLayout";

/** The documented kind of a group, or null when the fabric documents nothing or none fits it. */
export function kindOfGroup(index: FabricIndex, group: number): FabricPhysicalKind | null {
  const physical = index.physical;
  if (physical == null) return null;
  const k = physical.kindOf[group];
  return k === undefined || k < 0 ? null : physical.kinds[k];
}

// ---------------------------------------------------------------------------------------------
// Words

/** "400 Gb/s". */
export function rateText(gbps: number): string {
  return `${gbps} Gb/s`;
}

/** "32 × 400 Gb/s", or "200 Gb/s" for a single cable. */
export function upLinksText(up: Pick<FabricUpLinks, "count" | "gbps">): string {
  return up.count > 1 ? `${up.count} × ${rateText(up.gbps)}` : rateText(up.gbps);
}

/** "4 × 200 Gb/s", or "100 Gb/s, card shared by 2 nodes". */
export function nodeLinksText(nl: FabricNodeLinks): string {
  const base = nl.count > 1 ? `${nl.count} × ${rateText(nl.gbps)}` : rateText(nl.gbps);
  return nl.shared_by != null && nl.shared_by > 1
    ? `${base}, card shared by ${nl.shared_by} nodes`
    : base;
}

function trimmed(n: number): string {
  return n.toFixed(1).replace(/\.0$/, "");
}

/** "1:1", "2:1", "1:1.5": a ratio of down to up bandwidth. */
function ratioText(ratio: number): string {
  if (Math.abs(ratio - 1) < 0.02) return "1:1";
  return ratio > 1 ? `${trimmed(ratio)}:1` : `1:${trimmed(1 / ratio)}`;
}

/**
 * The contention of a group's uplinks: what the preset wrote, else (a leaf with uplinks whose node
 * cables are all known) the bandwidth down to its nodes over the bandwidth up. Null when neither is
 * known.
 */
export function contentionOf(index: FabricIndex, group: number): string | null {
  const kind = kindOfGroup(index, group);
  if (kind === null) return null;
  if (kind.contention) return kind.contention;
  const up = kind.up_links;
  if (index.groups[group].level !== 0 || !up || up.count * up.gbps <= 0) return null;
  const down = cableBandwidth(index, hostsUnder(index, group));
  return down === null ? null : ratioText(down / (up.count * up.gbps));
}

/** "spine" or "switch", by the level the kind sits at: the layer under the top is made of spines. */
export function switchNoun(kind: FabricPhysicalKind, n: number): string {
  const noun = kind.level === 1 ? "spine" : "switch";
  return n === 1 ? noun : `${noun}${noun === "switch" ? "es" : "s"}`;
}

/** What follows an island's name on its tile: "8 spines · 2:1 to core". Empty with no facts. */
export function physicalFacts(index: FabricIndex, group: number): string {
  const kind = kindOfGroup(index, group);
  const g = index.groups[group];
  if (kind === null || g.level === 0) return "";
  const parts: string[] = [];
  if (kind.switches != null) parts.push(`${kind.switches} ${switchNoun(kind, kind.switches)}`);
  if (kind.switch_groups != null && kind.switch_groups > 1) {
    parts.push(`${kind.switch_groups} groups`);
  }
  const contention = contentionOf(index, group);
  if (contention !== null) {
    const parent = g.parent === -1 ? null : kindOfGroup(index, g.parent);
    parts.push(parent === null ? contention : `${contention} to ${parent.name}`);
  }
  return parts.join(" · ");
}

/** The pieces of a leaf's header, longest first, for a header that must fit: full, then fewer facts. */
export function leafFactOptions(index: FabricIndex, group: number): string[] {
  const full = leafFacts(index, group);
  const kind = kindOfGroup(index, group);
  if (full === "" || kind === null) return [];
  const nodes = countOf(index.groups[group].count, "node");
  const options = [full];
  if (kind.up_links) options.push(`${nodes} · ${upLinksText(kind.up_links)} up`);
  options.push(nodes);
  return options.filter((o, i) => options.indexOf(o) === i);
}

/** A leaf's header: "16 nodes · 4 × 200 Gb/s each · 32 × 400 Gb/s up". Empty with no facts. */
export function leafFacts(index: FabricIndex, group: number): string {
  const kind = kindOfGroup(index, group);
  if (kind === null || index.groups[group].level !== 0) return "";
  const parts = [countOf(index.groups[group].count, "node")];
  const nl = kind.node_links;
  if (nl) {
    if (nl.shared_by != null && nl.shared_by > 1) {
      const rate = nl.count > 1 ? `${nl.count} × ${rateText(nl.gbps)}` : rateText(nl.gbps);
      parts.push(`${rate} per ${nl.shared_by} nodes`);
    } else {
      parts.push(`${nodeLinksText(nl)} each`);
    }
  }
  if (kind.up_links) parts.push(`${upLinksText(kind.up_links)} up`);
  return parts.join(" · ");
}

/** The first of the options (longest first) the test accepts, or null when none fits. */
export function fitLine(options: string[], fits: (text: string) => boolean): string | null {
  for (const option of options) if (option !== "" && fits(option)) return option;
  return null;
}

/** The map's corner tag: where the picture of the network comes from; null when it is no switch tree. */
export function networkTag(index: FabricIndex): string | null {
  if (index.physical != null) return "Network from: site documentation";
  return index.source === "slurm-topology" ? "Network from: Slurm" : null;
}

// ---------------------------------------------------------------------------------------------
// Hover cards

export interface CardLine {
  label: string;
  value: string;
  muted?: string;
}

/**
 * The documented rows of a group's hover card: what the preset says of its kind, with the source
 * named. A group no kind describes, in a fabric that documents some, says so.
 */
export function kindRows(index: FabricIndex, group: number): CardLine[] {
  if (index.physical == null) return [];
  const kind = kindOfGroup(index, group);
  if (kind === null) return [{ label: "network", value: "no documented facts" }];
  const rows: CardLine[] = [{ label: "network", value: `documented: ${index.physical.source}` }];
  if (kind.model) rows.push({ label: "model", value: kind.model });
  if (kind.switches != null) {
    rows.push({ label: "switches", value: `${kind.switches} ${switchNoun(kind, kind.switches)}` });
  }
  const links =
    index.groups[group].level === 0 ? cablesSummary(index, hostsUnder(index, group)) : null;
  if (links !== null) rows.push({ label: "node links", value: links });
  if (kind.up_links) rows.push({ label: "uplinks", value: upLinksText(kind.up_links) });
  const contention = contentionOf(index, group);
  if (contention !== null) rows.push({ label: "contention", value: contention });
  return rows;
}

/**
 * A node's links to its leaf, as card rows; empty when nobody knows them. Measured ones say so, with
 * a row for what the preset says differently; on documented ones the preset's note follows the
 * count after a separator: "4 × 200 Gb/s · one per GPU".
 */
export function nodeLinkRows(index: FabricIndex, node: number): CardLine[] {
  const cables = cablesOfNode(index, node);
  if (cables.source === null) return [];
  const text = cablesText(cables);
  if (cables.source === "documented") {
    return [{ label: "node links", value: cables.note ? `${text} · ${cables.note}` : text }];
  }
  const rows = [{ label: "node links", value: `${text} · measured` }];
  if (cables.note) rows.push({ label: "note", value: cables.note });
  return rows;
}

/**
 * The card of the uplink bundle of a group: "leaf 4.3 → 8 spines" with "32 × 400 Gb/s, 1:1" under
 * it; an island's reads "GPU island 4 → core". Null when the preset documents no uplink for it.
 * `name` gives the display name of a group.
 */
export function bundleCard(
  index: FabricIndex,
  group: number,
  name: (group: number) => string,
): { title: string; subtitle: string } | null {
  const kind = kindOfGroup(index, group);
  const g = index.groups[group];
  if (kind === null || !kind.up_links || g.parent === -1) return null;
  const parent = kindOfGroup(index, g.parent);
  const to =
    g.level === 0 && parent !== null && parent.switches != null
      ? `${parent.switches} ${switchNoun(parent, parent.switches)}`
      : name(g.parent);
  const contention = contentionOf(index, group);
  return {
    title: `${name(group)} → ${to}`,
    subtitle: [upLinksText(kind.up_links), contention].filter((s) => s !== null).join(", "),
  };
}

// ---------------------------------------------------------------------------------------------
// Switch rows

/** World units one glyph takes along a row, and how many glyph slots separate two groups of a row. */
const GLYPH_PITCH = 4;
const GROUP_SLOTS = 1.2;
/** How much of the group's width the row may take, in world units kept free at each edge. */
const EDGE = 2.4;
/** Most spines one leaf's bundle is drawn towards. */
const FAN_MAX = 6;

export interface SwitchRow extends Rect {
  /** The group the row belongs to (index into `index.groups`). */
  group: number;
  kind: FabricPhysicalKind;
  /** Switches in the row, and how many separate clusters they make (the core's groups). */
  count: number;
  groups: number;
}

const rows = new WeakMap<FabricLayout, Map<number, SwitchRow | null>>();

/**
 * The row of switch glyphs of a group: its documented switches along the top of its tile, where its
 * switch bar is. Null for a leaf, a group without a kind or without a count, and a group the layout
 * draws no switch for.
 */
export function switchRow(
  layout: FabricLayout,
  index: FabricIndex,
  group: number,
): SwitchRow | null {
  let cache = rows.get(layout);
  if (cache === undefined) {
    cache = new Map();
    rows.set(layout, cache);
  }
  const known = cache.get(group);
  if (known !== undefined) return known;
  const made = buildRow(layout, index, group);
  cache.set(group, made);
  return made;
}

/** Whether the group is the top of its tree with the band for its switches above its bar. */
function hasCoreBand(layout: FabricLayout, group: number): boolean {
  const g = layout.groups[group];
  return (
    g !== undefined &&
    g.placed &&
    !g.framed &&
    g.parent === -1 &&
    g.bar !== null &&
    g.bar.y - g.y >= CORE_BAND - 1e-6
  );
}

/** Where in the core band (world units from its top) the blocks start and the glyph rows sit. */
const BLOCK_TOP = 5.5;
const CORE_ROW_Y = 11.5;
/** How much of the top group's width a core band's glyph rows take. */
const CORE_FILL = 0.96;

function buildRow(layout: FabricLayout, index: FabricIndex, group: number): SwitchRow | null {
  const kind = kindOfGroup(index, group);
  const g = layout.groups[group];
  if (kind === null || g === undefined || g.leaf || !g.placed || g.bar === null) return null;
  const count = kind.switches ?? 0;
  if (count < 1) return null;
  const clusters = Math.max(1, Math.min(count, kind.switch_groups ?? 1));
  const wanted = count * GLYPH_PITCH + (clusters - 1) * GROUP_SLOTS * GLYPH_PITCH;
  const room = Math.max(g.bar.w, g.w - 2 * EDGE);
  const band = hasCoreBand(layout, group);
  // At most four fifths of the group: the fans of the leaves at its edges stay steep. The core
  // band spreads its blocks across the group, so each has room for its name.
  const w = Math.max(g.bar.w, band ? room * CORE_FILL : Math.min(wanted, room * 0.8));
  const centre = g.bar.x + g.bar.w / 2;
  const x = Math.max(g.x + 1, Math.min(centre - w / 2, g.x + g.w - 1 - w));
  return {
    x,
    y: band ? g.y + CORE_ROW_Y : g.bar.y,
    w,
    h: g.bar.h,
    group,
    kind,
    count,
    groups: clusters,
  };
}

/** One group of switches of a row: where its glyphs span and how many there are (world units). */
export interface ClusterSpan {
  x: number;
  w: number;
  count: number;
}

/** The spans of the clusters of a row, left to right, from the same slots `glyphCentres` uses. */
export function clusterSpans(row: SwitchRow): ClusterSpan[] {
  const per = Math.ceil(row.count / row.groups);
  const last = row.count - (row.groups - 1) * per;
  const slots = (row.groups - 1) * (per + GROUP_SLOTS) + last;
  const unit = row.w / slots;
  const spans: ClusterSpan[] = [];
  for (let c = 0; c < row.groups; c++) {
    const count = c === row.groups - 1 ? last : per;
    spans.push({ x: row.x + c * (per + GROUP_SLOTS) * unit, w: count * unit, count });
  }
  return spans;
}

export interface CoreBlock extends Rect {
  /** Switches in the block. */
  count: number;
  /** "core group 2 · 9 switches", or "core · 8 switches" for a single block. */
  label: string;
}

export interface CoreBand extends Rect {
  group: number;
  /** The band's facts: "core · 45 switches in 5 groups · model". */
  title: string;
  /** Where the glyph row sits (world y), under the blocks' names. */
  rowY: number;
  blocks: CoreBlock[];
}

/**
 * The band the top group of a documented tree draws for its switches: one labelled block per group
 * of switches, the glyph row inside the blocks, the whole above the bar the uplinks reach. Null for
 * any other group, and for a tree whose top kind documents no switches.
 */
export function coreBand(layout: FabricLayout, index: FabricIndex, group: number): CoreBand | null {
  if (!hasCoreBand(layout, group)) return null;
  const row = switchRow(layout, index, group);
  if (row === null) return null;
  const g = layout.groups[group];
  const bar = g.bar as Rect;
  const top = g.y + 0.4;
  const h = bar.y - g.y - 0.8;
  const noun = (n: number) => (n === 1 ? "switch" : "switches");
  const name = row.kind.name;
  const pad = 0.6;
  const blocks: CoreBlock[] = clusterSpans(row).map((s, c) => ({
    x: s.x - pad * 2,
    y: top + BLOCK_TOP,
    w: s.w + pad * 4,
    h: h - BLOCK_TOP - 0.4,
    count: s.count,
    label:
      row.groups > 1
        ? `${name} group ${c + 1} · ${s.count} ${noun(s.count)}`
        : `${name} · ${s.count} ${noun(s.count)}`,
  }));
  const groups = row.groups > 1 ? ` in ${row.groups} groups` : "";
  const model = row.kind.model ? ` · ${row.kind.model}` : "";
  return {
    group,
    x: g.x,
    y: top,
    w: g.w,
    h,
    title: `${name} · ${row.count} ${noun(row.count)}${groups}${model}`,
    rowY: row.y,
    blocks,
  };
}

/** World x of the centre of each glyph of a row, left to right; clusters are set apart by a wider gap. */
export function glyphCentres(row: SwitchRow): number[] {
  const per = Math.ceil(row.count / row.groups);
  const last = row.count - (row.groups - 1) * per;
  const slots = (row.groups - 1) * (per + GROUP_SLOTS) + last;
  const unit = row.w / slots;
  const xs: number[] = [];
  for (let c = 0; c < row.groups; c++) {
    const inCluster = c === row.groups - 1 ? last : per;
    for (let i = 0; i < inCluster; i++) xs.push(row.x + (c * (per + GROUP_SLOTS) + i + 0.5) * unit);
  }
  return xs;
}

/** The glyphs a leaf's bundle fans out to: the (at most six) spines around the leaf's x. */
export function fanWindow(row: Pick<SwitchRow, "x" | "w" | "count">, x: number): number[] {
  const m = Math.min(row.count, FAN_MAX);
  const near = Math.round(((x - row.x) / row.w) * row.count - 0.5);
  const start = Math.max(0, Math.min(row.count - m, near - Math.floor(m / 2)));
  return Array.from({ length: m }, (_, i) => start + i);
}

/** The pixel pitch between glyphs below which a row is not drawn as glyphs. */
export const GLYPH_MIN_PX = 5;

/** Whether a row at scale `k` (pixels per world unit) has room for its glyphs. */
export function glyphsFit(row: SwitchRow, k: number): boolean {
  const per = Math.ceil(row.count / row.groups);
  const slots = (row.groups - 1) * (per + GROUP_SLOTS) + (row.count - (row.groups - 1) * per);
  return (row.w * k) / slots >= GLYPH_MIN_PX;
}

/**
 * The row a leaf's uplink fans out to: the parent group's row when it has one, holds a single
 * cluster and has room for its glyphs at scale `k`. Null draws the uplink as the plain bus line.
 */
export function fanRowOf(
  layout: FabricLayout,
  index: FabricIndex,
  leaf: number,
  k: number,
): SwitchRow | null {
  const parent = index.groups[leaf]?.parent ?? -1;
  if (index.groups[leaf]?.level !== 0 || parent === -1) return null;
  const row = switchRow(layout, index, parent);
  if (row === null || row.groups !== 1 || row.count < 2 || !glyphsFit(row, k)) return null;
  return row;
}

/** Where a leaf's bundle meets the glyph row: straight above the leaf, kept inside the row. */
export function fanAnchor(row: SwitchRow, leafX: number): { x: number; y: number } {
  return { x: Math.max(row.x, Math.min(row.x + row.w, leafX)), y: row.y + row.h };
}
