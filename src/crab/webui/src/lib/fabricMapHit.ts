// What the pointer can land on besides nodes and groups (cables), the per-layout lookups the
// drawing and the cable hit test share, and how a hit turns into a selection change.

import type { FabricIndex } from "@/lib/fabricIndex";
import {
  layersAt,
  type FabricLayout,
  type Hit,
  type LayoutCable,
  type Lod,
  type Rect,
} from "@/lib/fabricLayout";
import { fanAnchor, fanRowOf, switchRow } from "@/lib/fabricPhysical";
import { NodeSelection, type IndexRange, type SelectMode } from "@/lib/selection";

export const CABLE_SLOP_PX = 4;

export interface LatticeBundle {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  n: number;
  wrap: boolean;
}

export interface LayoutCache {
  /** Group index at each end of each cable; -1 for a torus cable (its ends are hosts). */
  cableFrom: Int32Array;
  cableTo: Int32Array;
  /** 1 for the groups drawn as tiles at machine level. */
  tileFlag: Uint8Array;
  /** Index into `layout.cables` of each group's own uplink, or -1. */
  uplinkOf: Int32Array;
  /** 1 for a torus cable drawn as part of a bundle between planes instead of on its own. */
  bundled: Uint8Array;
  bundles: LatticeBundle[];
  /** Nodes with no port on a leaf bar: bare nodes, and every node of a lattice. */
  loose: Int32Array;
  /**
   * The uplink cables of the leaves, whether or not the leaf is on screen: a leaf's bundle is a link
   * that may cross the view with both of its ends off it, so a frame walks this list, not the leaves in view.
   */
  leafUplinks: Int32Array;
  /** The cables by place, for hit tests: which cables' boxes touch a point. */
  grid: CableGrid;
}

/** A uniform grid over the world: each cell lists the cables whose box touches it. */
export interface CableGrid {
  size: number;
  cols: number;
  rows: number;
  cells: Int32Array[];
  /** Scratch for one query: the last query that visited each cable, so a cable is visited once. */
  seen: Int32Array;
  query: number;
}

const GRID_CELLS = 48;

/** The box of a cable's drawn line in world units: its ends, control point and via points. */
function cableBox(cable: LayoutCable): [number, number, number, number] {
  let minX = Math.min(cable.x1, cable.x2);
  let maxX = Math.max(cable.x1, cable.x2);
  let minY = Math.min(cable.y1, cable.y2);
  let maxY = Math.max(cable.y1, cable.y2);
  if (cable.ctrl) {
    minX = Math.min(minX, cable.ctrl[0]);
    maxX = Math.max(maxX, cable.ctrl[0]);
    minY = Math.min(minY, cable.ctrl[1]);
    maxY = Math.max(maxY, cable.ctrl[1]);
  }
  if (cable.via) {
    for (let v = 0; v < cable.via.length; v += 2) {
      minX = Math.min(minX, cable.via[v]);
      maxX = Math.max(maxX, cable.via[v]);
      minY = Math.min(minY, cable.via[v + 1]);
      maxY = Math.max(maxY, cable.via[v + 1]);
    }
  }
  return [minX, minY, maxX, maxY];
}

function buildGrid(layout: FabricLayout, index: FabricIndex, cableFrom: Int32Array): CableGrid {
  const size = Math.max(layout.world.w, layout.world.h, 1) / GRID_CELLS;
  const cols = Math.max(1, Math.ceil(layout.world.w / size));
  const rows = Math.max(1, Math.ceil(layout.world.h / size));
  const lists: number[][] = Array.from({ length: cols * rows }, () => []);
  layout.cables.forEach((cable, i) => {
    let [minX, minY, maxX, maxY] = cableBox(cable);
    // A leaf's bundle drawn as a fan reaches the row of the group above it.
    if (cable.kind === "uplink" && index.physical != null && cableFrom[i] >= 0) {
      const parent = index.groups[cableFrom[i]].parent;
      const row = parent < 0 ? null : switchRow(layout, index, parent);
      if (row !== null) {
        minX = Math.min(minX, row.x);
        maxX = Math.max(maxX, row.x + row.w);
        minY = Math.min(minY, row.y);
        maxY = Math.max(maxY, row.y + row.h);
      }
    }
    const c0 = Math.max(0, Math.floor(minX / size));
    const c1 = Math.min(cols - 1, Math.floor(maxX / size));
    const r0 = Math.max(0, Math.floor(minY / size));
    const r1 = Math.min(rows - 1, Math.floor(maxY / size));
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) lists[r * cols + c].push(i);
  });
  return {
    size,
    cols,
    rows,
    cells: lists.map((l) => Int32Array.from(l)),
    seen: new Int32Array(layout.cables.length),
    query: 0,
  };
}

const caches = new WeakMap<FabricLayout, LayoutCache>();

function panelOf(layout: FabricLayout, x: number, y: number): number {
  for (let p = 0; p < layout.panels.length; p++) {
    const r = layout.panels[p];
    if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) return p;
  }
  return -1;
}

/** Where the line between two panel centres crosses the panel's edge. */
function clipToPanel(p: Rect, toward: Rect): [number, number] {
  const cx = p.x + p.w / 2;
  const cy = p.y + p.h / 2;
  const dx = toward.x + toward.w / 2 - cx;
  const dy = toward.y + toward.h / 2 - cy;
  const t = Math.min(
    dx === 0 ? Infinity : p.w / 2 / Math.abs(dx),
    dy === 0 ? Infinity : p.h / 2 / Math.abs(dy),
  );
  return [cx + dx * t, cy + dy * t];
}

function bundlesOf(layout: FabricLayout, bundled: Uint8Array): LatticeBundle[] {
  const found = new Map<string, { a: number; b: number; n: number; wrap: boolean }>();
  layout.cables.forEach((cable, i) => {
    if (cable.kind !== "torus" || (cable.dim ?? 0) < 2) return;
    const a = panelOf(layout, cable.x1, cable.y1);
    const b = panelOf(layout, cable.x2, cable.y2);
    if (a < 0 || b < 0 || a === b) return;
    bundled[i] = 1;
    const key = a < b ? `${a}-${b}` : `${b}-${a}`;
    const entry = found.get(key);
    if (entry) entry.n += 1;
    else found.set(key, { a: Math.min(a, b), b: Math.max(a, b), n: 1, wrap: cable.wrap === true });
  });
  const out: LatticeBundle[] = [];
  for (const { a, b, n, wrap } of found.values()) {
    const [x1, y1] = clipToPanel(layout.panels[a], layout.panels[b]);
    const [x2, y2] = clipToPanel(layout.panels[b], layout.panels[a]);
    out.push({ x1, y1, x2, y2, n, wrap });
  }
  return out;
}

export function cacheOf(layout: FabricLayout, index: FabricIndex): LayoutCache {
  const known = caches.get(layout);
  if (known) return known;
  const cables = layout.cables.length;
  const cableFrom = new Int32Array(cables).fill(-1);
  const cableTo = new Int32Array(cables).fill(-1);
  const uplinkOf = new Int32Array(index.groups.length).fill(-1);
  layout.cables.forEach((cable, i) => {
    if (cable.kind === "torus") return;
    cableFrom[i] = index.groupIndexOf.get(cable.from) ?? -1;
    cableTo[i] = index.groupIndexOf.get(cable.to) ?? -1;
    if (cable.kind === "uplink" && cableFrom[i] >= 0) uplinkOf[cableFrom[i]] = i;
  });
  const tileFlag = new Uint8Array(index.groups.length);
  for (const g of layout.tiles) tileFlag[g] = 1;
  const bundled = new Uint8Array(cables);
  const bundles = layout.strategy === "lattice" ? bundlesOf(layout, bundled) : [];
  let looseCount = 0;
  for (let node = 0; node < layout.nodeCount; node++)
    if (Number.isNaN(layout.portX[node])) looseCount += 1;
  const loose = new Int32Array(looseCount);
  let at = 0;
  for (let node = 0; node < layout.nodeCount; node++) {
    if (Number.isNaN(layout.portX[node])) loose[at++] = node;
  }
  const leafUplinks: number[] = [];
  layout.cables.forEach((cable, i) => {
    const from = cableFrom[i];
    if (cable.kind === "uplink" && from >= 0 && index.groups[from].level === 0) leafUplinks.push(i);
  });
  const made = {
    cableFrom,
    cableTo,
    tileFlag,
    uplinkOf,
    bundled,
    bundles,
    loose,
    leafUplinks: Int32Array.from(leafUplinks),
    grid: buildGrid(layout, index, cableFrom),
  };
  caches.set(layout, made);
  return made;
}

// ---------------------------------------------------------------------------------------------
// Hit targets and selection

/** A cable of the layout, or one island-to-core link of the documented wiring (`coreWiring`). */
export type HoverTarget = Hit | { kind: "cable"; cable: number } | { kind: "bundle"; link: number };

export function sameTarget(a: HoverTarget | null, b: HoverTarget | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.kind !== b.kind) return false;
  if (a.kind === "node" && b.kind === "node") return a.node === b.node;
  if (a.kind === "cable" && b.kind === "cable") return a.cable === b.cable;
  if (a.kind === "bundle" && b.kind === "bundle") return a.link === b.link;
  return (a as { group: number }).group === (b as { group: number }).group;
}

/** Squared distance from a point to the segment between two points. */
function segmentDistance2(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2));
  const ex = x1 + t * dx - px;
  const ey = y1 + t * dy - py;
  return ex * ex + ey * ey;
}

function cableDistance2(cable: LayoutCable, x: number, y: number): number {
  if (cable.ctrl) {
    const [cx, cy] = cable.ctrl;
    let best = Infinity;
    let lx = cable.x1;
    let ly = cable.y1;
    for (let s = 1; s <= 16; s++) {
      const t = s / 16;
      const u = 1 - t;
      const qx = u * u * cable.x1 + 2 * u * t * cx + t * t * cable.x2;
      const qy = u * u * cable.y1 + 2 * u * t * cy + t * t * cable.y2;
      best = Math.min(best, segmentDistance2(x, y, lx, ly, qx, qy));
      lx = qx;
      ly = qy;
    }
    return best;
  }
  let best = Infinity;
  let lx = cable.x1;
  let ly = cable.y1;
  const via = cable.via;
  if (via) {
    for (let i = 0; i < via.length; i += 2) {
      best = Math.min(best, segmentDistance2(x, y, lx, ly, via[i], via[i + 1]));
      lx = via[i];
      ly = via[i + 1];
    }
  }
  return Math.min(best, segmentDistance2(x, y, lx, ly, cable.x2, cable.y2));
}

/**
 * Index of the drawn cable within `tol` world units of a point, or -1. Only cables the level draws
 * count. At scale `k` (pixels per world unit, 0 when unknown) a leaf's uplink that the map draws as a
 * fan toward documented spines is hit along its straight bundle line, not the bus line it replaced.
 */
export function hitCable(
  layout: FabricLayout,
  index: FabricIndex,
  x: number,
  y: number,
  tol: number,
  lod: Lod,
  k = 0,
): number {
  const layers = layersAt(lod);
  const cache = cacheOf(layout, index);
  const tol2 = tol * tol;
  let found = -1;
  let foundDistance = Infinity;
  const grid = cache.grid;
  grid.query += 1;
  const c0 = Math.max(0, Math.floor((x - tol) / grid.size));
  const c1 = Math.min(grid.cols - 1, Math.floor((x + tol) / grid.size));
  const r0 = Math.max(0, Math.floor((y - tol) / grid.size));
  const r1 = Math.min(grid.rows - 1, Math.floor((y + tol) / grid.size));
  const better = (i: number, d2: number) =>
    d2 <= tol2 && (d2 < foundDistance || (d2 === foundDistance && i < found));
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const cell = grid.cells[r * grid.cols + c];
      for (let n = 0; n < cell.length; n++) {
        const i = cell[n];
        if (grid.seen[i] === grid.query) continue;
        grid.seen[i] = grid.query;
        const cable = layout.cables[i];
        if (cable.kind === "uplink") {
          if (!layers.uplinks && !(lod === "machine" && cache.tileFlag[cache.cableFrom[i]] === 1))
            continue;
        } else if (cable.kind === "local") {
          if (!layers.leaves) continue;
        } else if (!layers.links || cache.bundled[i] === 1 || cable.wrap) {
          continue;
        }
        if (k > 0 && cable.kind === "uplink" && index.physical != null && lod !== "machine") {
          const row = fanRowOf(layout, index, cache.cableFrom[i], k);
          if (row !== null) {
            const anchor = fanAnchor(row, cable.x1);
            const d2 = segmentDistance2(x, y, cable.x1, cable.y1, anchor.x, anchor.y);
            if (better(i, d2)) {
              found = i;
              foundDistance = d2;
            }
            continue;
          }
        }
        const [minX, minY, maxX, maxY] = cableBox(cable);
        if (x < minX - tol || x > maxX + tol || y < minY - tol || y > maxY + tol) continue;
        const d2 = cableDistance2(cable, x, y);
        if (better(i, d2)) {
          found = i;
          foundDistance = d2;
        }
      }
    }
  }
  return found;
}

/** The node ranges a hit stands for: one node, or everything under a leaf or group. */
export function rangesOfHit(index: FabricIndex, hit: Hit): IndexRange[] {
  if (hit.kind === "node") return [[hit.node, hit.node + 1]];
  return index.groups[hit.group].ranges;
}

export function modeOf(shift: boolean, alt: boolean): SelectMode {
  if (alt) return "subtract";
  return shift ? "add" : "replace";
}

/** One undo step: replace, add to or subtract from the selection the nodes in the ranges. */
export function applyRanges(
  selection: NodeSelection,
  ranges: ReadonlyArray<IndexRange>,
  mode: SelectMode,
  label: string,
): void {
  const mask = new Uint8Array(selection.size);
  for (const [start, end] of ranges) mask.fill(1, start, end);
  selection.selectMatching(mask, mode, label);
}

export function applyNodes(
  selection: NodeSelection,
  nodes: ArrayLike<number>,
  mode: SelectMode,
  label: string,
): void {
  const mask = new Uint8Array(selection.size);
  for (let i = 0; i < nodes.length; i++) mask[nodes[i]] = 1;
  selection.selectMatching(mask, mode, label);
}
