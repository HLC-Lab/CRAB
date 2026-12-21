// The wiring between the islands and the core. A documented fat tree (`fabric_physical`) has a
// core made of several groups of switches, and every island's spine row is cabled to every group.
// The preset states the island's uplinks in total ("360 × 400 Gb/s"), not per group, so the spread
// over the groups is the fat-tree default: even. This module lists one link per island per core
// group, with where each end sits on the map, and finds the one a point is on. Pure: no Vue, no canvas.

import type { FabricIndex } from "@/lib/fabricIndex";
import type { FabricLayout } from "@/lib/fabricLayout";
import { cacheOf } from "@/lib/fabricMapHit";
import { clusterSpans, coreBand, kindOfGroup, switchRow, upLinksText } from "@/lib/fabricPhysical";

/** One island's cabling to one group of core switches. */
export interface CoreLink {
  /** The island (index into `index.groups`) and the core group, counted from 0. */
  island: number;
  block: number;
  /** The core group's name as the band shows it: "core group 2". */
  blockName: string;
  /** World coordinates: where the island's uplink leaves it, and the middle of the core group's switches. */
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Cables of this link, and their rate in Gb/s. */
  count: number;
  gbps: number;
  /** How many core groups the island's cables are spread over. */
  blocks: number;
}

const wirings = new WeakMap<FabricLayout, CoreLink[]>();

/**
 * Every island-to-core link of the layout, island by island, then core group by core group. Empty
 * for a fabric that documents no core, a core of one group (the island's own uplink is that link),
 * and a group with no uplink to the core.
 */
export function coreWiring(layout: FabricLayout, index: FabricIndex): CoreLink[] {
  const known = wirings.get(layout);
  if (known !== undefined) return known;
  const made = build(layout, index);
  wirings.set(layout, made);
  return made;
}

function build(layout: FabricLayout, index: FabricIndex): CoreLink[] {
  const out: CoreLink[] = [];
  if (index.physical == null) return out;
  const cache = cacheOf(layout, index);
  for (const root of layout.roots) {
    const band = coreBand(layout, index, root);
    const row = switchRow(layout, index, root);
    if (band === null || row === null || row.groups < 2) continue;
    const spans = clusterSpans(row);
    for (const island of index.groups[root].children) {
      const g = index.groups[island];
      const up = kindOfGroup(index, island)?.up_links;
      const cable = cache.uplinkOf[island];
      if (g.level < 1 || !up || cable < 0) continue;
      const from = layout.cables[cable];
      spans.forEach((span, block) => {
        out.push({
          island,
          block,
          blockName: band.blocks[block]?.label.split(" · ")[0] ?? `core group ${block + 1}`,
          x1: from.x1,
          y1: from.y1,
          x2: span.x + span.w / 2,
          y2: row.y + row.h,
          count: Math.ceil(up.count / spans.length),
          gbps: up.gbps,
          blocks: spans.length,
        });
      });
    }
  }
  return out;
}

/** The link's words: "72 × 400 Gb/s to core group 2". */
export function coreLinkText(link: CoreLink): string {
  return `${upLinksText({ count: link.count, gbps: link.gbps })} to ${link.blockName}`;
}

/** What the hover card says of the spread: it is the default, because the preset gives totals. */
export function coreSpreadNote(link: CoreLink): string {
  return `spread evenly over the ${link.blocks} core groups (the fat-tree default; the preset gives the total)`;
}

/** The squared distance from a world point to the link's line. */
function distance2(link: CoreLink, x: number, y: number): number {
  const dx = link.x2 - link.x1;
  const dy = link.y2 - link.y1;
  const len2 = dx * dx + dy * dy;
  const t =
    len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - link.x1) * dx + (y - link.y1) * dy) / len2));
  const ex = link.x1 + t * dx - x;
  const ey = link.y1 + t * dy - y;
  return ex * ex + ey * ey;
}

/** Index into `coreWiring` of the link within `tol` world units of a point, or -1. */
export function hitCoreLink(
  layout: FabricLayout,
  index: FabricIndex,
  x: number,
  y: number,
  tol: number,
): number {
  const links = coreWiring(layout, index);
  let found = -1;
  let best = tol * tol;
  for (let i = 0; i < links.length; i++) {
    const l = links[i];
    if (x < Math.min(l.x1, l.x2) - tol || x > Math.max(l.x1, l.x2) + tol) continue;
    if (y < Math.min(l.y1, l.y2) - tol || y > Math.max(l.y1, l.y2) + tol) continue;
    const d2 = distance2(l, x, y);
    if (d2 <= best) {
      found = i;
      best = d2;
    }
  }
  return found;
}

const wired = new WeakMap<FabricLayout, Uint8Array>();

/**
 * 1 for each cable of the layout that is the uplink of an island with core wiring. The straight
 * bundles of `coreWiring` are that island's way to the core at every zoom: a selection lights them,
 * not the cable's own line, which runs round the other islands to reach the same place.
 */
export function wiredUplinks(layout: FabricLayout, index: FabricIndex): Uint8Array {
  const known = wired.get(layout);
  if (known !== undefined) return known;
  const mask = new Uint8Array(layout.cables.length);
  const cache = cacheOf(layout, index);
  for (const link of coreWiring(layout, index)) {
    const cable = cache.uplinkOf[link.island];
    if (cable >= 0) mask[cable] = 1;
  }
  wired.set(layout, mask);
  return mask;
}
