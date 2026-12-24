// What is under the pointer. The layout is a set of regular grids, so every answer is a division or
// two: no search over nodes, and no gap between two things that answers with nothing. By zoom the
// big things come first; a held Shift or Ctrl asks for the deepest.

import type { Hit } from "@/lib/fabricLayout";
import { hasBoxCore, type Scene } from "@/lib/fabricSceneModel";
import { cellsOf, type Cells, type GridCells } from "./cells";
import { pickDeep } from "./deep";
import { pickGrid, unitPlace, unitRect } from "./grid";
import type { StageView } from "./gl/types";
import { lookupOf } from "./lookup";
import type { Rect, StageLayout, Tier } from "./types";

/**
 * A node (by host index, as the cards and the selection name it), a leaf or an island (by fabric
 * group), a switch, or a whole core group.
 */
export type StageTarget =
  | Hit
  | { kind: "switch"; sw: number }
  | { kind: "cores"; of: number }
  /** A grid's plane, or the block of nodes at one place of a plane. */
  | { kind: "plane"; of: number }
  | { kind: "unit"; of: number };

export interface PickOptions {
  /** The smallest thing under the pointer, whatever the zoom. */
  deep?: boolean;
}

const TIERS: Tier[] = ["machine", "island", "node", "part"];
/** Tile width in css px above which the next tier starts, and the slack that keeps it from flapping. */
const TIER_AT = [21, 64, 330];
const HYSTERESIS = 0.04;

/** The tier at this tile width; `last` is the tier now, which holds a little past its limits. */
export function tierOf(tilePx: number, last?: Tier): Tier {
  let t = last === undefined ? 0 : TIERS.indexOf(last);
  const slack = last === undefined ? 0 : HYSTERESIS;
  while (t < TIER_AT.length && tilePx > TIER_AT[t] * (1 + slack)) t++;
  while (t > 0 && tilePx < TIER_AT[t - 1] * (1 - slack)) t--;
  return TIERS[t];
}

const clampIndex = (v: number, n: number) => (v < 0 ? 0 : v >= n ? n - 1 : v);

function leafTarget(scene: Scene, leaf: number): StageTarget {
  return { kind: "leaf", group: scene.leaves[leaf].group };
}

function pickCore(scene: Scene, cells: Cells, x: number, y: number, deep: number): StageTarget {
  const core = cells.core!;
  const G = scene.coreGroups;
  const C = scene.coreWidth;
  let g: number;
  let c: number;
  if (core.mode === "rails") {
    // Group 0 is the lowest; the gap between two groups is split in half.
    const top = core.groupY[G - 1];
    const step = G > 1 ? core.groupY[0] - core.groupY[1] : C * core.pitch;
    g = G - 1 - clampIndex(Math.floor((y - top + (step - C * core.pitch) / 2) / step), G);
    c = clampIndex(Math.floor((y - core.groupY[g]) / core.pitch), C);
  } else {
    g = clampIndex(Math.floor((x - core.groupX) / core.groupW), G);
    c = clampIndex(Math.floor((x - core.groupX - g * core.groupW - core.swX) / core.swPitch), C);
  }
  return deep === 0 ? { kind: "cores", of: g } : { kind: "switch", sw: scene.coreIds[g * C + c] };
}

/** The node of a grid nearest to a point inside its tiles' span. */
function nodeAt(cells: Cells, grid: GridCells, x: number, y: number): number {
  const { tileW, tileH, gapX, gapIn, gapY } = cells;
  let col: number;
  if (grid.tray > 1) {
    const tray = grid.tray;
    const pitch = tray * tileW + (tray - 1) * gapIn + gapX;
    const u = x - grid.x0 + gapX / 2;
    const pair = Math.floor(u / pitch);
    const within = Math.floor((u - pair * pitch - gapX / 2 + gapIn / 2) / (tileW + gapIn));
    col = pair * tray + clampIndex(within, tray);
  } else col = Math.floor((x - grid.x0 + gapX / 2) / (tileW + gapX));
  col = clampIndex(col, grid.cols);
  const row = clampIndex(Math.floor((y - grid.y0 + gapY / 2) / (tileH + gapY)), grid.rows);
  let k = grid.byColumn ? col * grid.rows + row : row * grid.cols + col;
  // A part row or column at the end: the tile above answers for the empty cell under it.
  if (k >= grid.count && !grid.byColumn) k -= grid.cols;
  return grid.start + clampIndex(k, grid.count);
}

/** The node or the leaf switch at a point of a leaf. */
function pickInLeaf(scene: Scene, cells: Cells, li: number, x: number, y: number): StageTarget {
  const leaf = cells.leaves[li];
  if (y < leaf.tilesTop) return leafTarget(scene, li);
  const { grids } = leaf;
  const right = (g: GridCells) => g.x0 + g.w;
  let at = 0;
  // Between two hardware blocks the line runs down the middle of their gap.
  while (at + 1 < grids.length && x >= (right(grids[at]) + grids[at + 1].x0) / 2) at++;
  const grid = grids[at];
  const foot = grid.y0 + grid.rows * (cells.tileH + cells.gapY) - cells.gapY / 2;
  const before = x < grid.x0 - cells.gapX / 2 && at === 0;
  const after = x >= right(grid) + cells.gapX / 2 && at === grids.length - 1;
  if (before || after || y >= foot) return leafTarget(scene, li);
  return { kind: "node", node: scene.nodes.host[nodeAt(cells, grid, x, y)] };
}

/** The island that owns `x` in its row, where the islands stand in order. */
function islandAt(cells: Cells, row: number[], x: number): number {
  let lo = 0;
  let hi = row.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (x < cells.islands[row[mid]].x1) hi = mid;
    else lo = mid + 1;
  }
  return row[lo];
}

export function pickStage(
  layout: StageLayout,
  scene: Scene,
  view: StageView,
  px: number,
  py: number,
  tier: Tier,
  options: PickOptions = {},
): StageTarget | null {
  if (scene.grid) return pickGrid(layout, scene, view, px, py, tier, options.deep === true);
  const cells = cellsOf(layout);
  const x = (px - view.x) / view.k;
  const y = (py - view.y) / view.k;
  if (x < cells.left || x >= cells.right || y < cells.top || y > cells.bottom) return null;
  const depth = options.deep ? 2 : TIERS.indexOf(tier);
  const { core } = cells;
  if (core !== null && y < core.cut && y >= core.from) {
    // A bar is one target, at any zoom.
    if (core.mode === "bar") return { kind: "cores", of: 0 };
    return pickCore(scene, cells, x, y, depth);
  }
  if (cells.islands.length === 0) return null;

  let i: number;
  if (scene.frames.length > 0) {
    const hit = pickDeep(layout, scene, view, x, y, options.deep === true);
    if (hit === null) return null;
    if ("target" in hit) return hit.target;
    i = hit.island;
  } else if (layout.ring) {
    // The ring's groups stand at their own heights, with open space between and among them.
    const r = layout.islands;
    i = scene.islands.findIndex(
      (_, k) => x >= r.x[k] && x < r.x[k] + r.w[k] && y >= r.y[k] && y < r.y[k] + r.h[k],
    );
    if (i < 0) return null;
  } else {
    i = islandAt(cells, cells.rows[y < (core?.from ?? 0) ? 0 : cells.rows.length - 1], x);
  }
  const isl = cells.islands[i];
  const island = scene.islands[i];
  // An island drawn upside down is read upside down.
  const v = Number.isNaN(isl.flip) ? y : 2 * isl.flip - y;
  // A short frame (a leaf standing alone) leaves bare stage under it.
  if (v > isl.foot) return null;
  if (depth === 0) {
    return island.short ? leafTarget(scene, isl.leaves[0]) : { kind: "group", group: island.group };
  }
  if (isl.spines.length > 0 && v < isl.leafTop) {
    const p = clampIndex(Math.floor((x - isl.spineX) / isl.spinePitch), isl.spines.length);
    return { kind: "switch", sw: isl.spines[p] };
  }
  const n = isl.leaves.length;
  const col = clampIndex(Math.floor((x - isl.cellX) / isl.cellW), isl.cols);
  const inColumn = Math.ceil((n - col) / isl.cols);
  let row = 0;
  while (row + 1 < inColumn && v >= isl.rowTop[row + 1]) row++;
  const li = isl.leaves[row * isl.cols + col];
  return depth === 1 ? leafTarget(scene, li) : pickInLeaf(scene, cells, li, x, v);
}

/** A target's box in world units, or null when the map draws none. */
export function worldRect(layout: StageLayout, scene: Scene, target: StageTarget): Rect | null {
  const look = lookupOf(scene);
  const of = (r: StageLayout["switches"], i: number): Rect => ({
    x: r.x[i],
    y: r.y[i],
    w: r.w[i],
    h: r.h[i],
  });
  switch (target.kind) {
    case "node": {
      const n = look.nodeOfHost[target.node];
      if (n < 0) return null;
      return { x: layout.nodes.x[n], y: layout.nodes.y[n], w: layout.tileW, h: layout.tileH };
    }
    case "leaf": {
      const li = look.leafOfGroup[target.group];
      return li < 0 ? null : of(layout.leaves, li);
    }
    case "switch":
      return of(layout.switches, target.sw);
    case "plane":
      return scene.grid && scene.grid.planes > 1
        ? of(layout.islands, target.of)
        : { ...layout.bounds };
    case "unit": {
      const grid = scene.grid!;
      const { plane, col, row } = unitPlace(grid, target.of);
      return unitRect(layout, grid, plane, col, row);
    }
    case "cores":
      // The mesh bar and a joint are outlined themselves; a core group by its frame.
      return hasBoxCore(scene)
        ? of(layout.cores, target.of)
        : of(layout.switches, scene.coreIds[0]);
    default: {
      const i = look.islandOfGroup[target.group];
      if (i >= 0) return of(layout.islands, i);
      const f = look.frameOfGroup[target.group];
      if (f >= 0) return of(layout.frames!, f);
      return scene.index.roots[0] === target.group ? { ...layout.bounds } : null;
    }
  }
}

/** A target's box in css px of the stage, for the card and the outline. */
export function targetRect(
  layout: StageLayout,
  scene: Scene,
  view: StageView,
  target: StageTarget,
): Rect | null {
  const r = worldRect(layout, scene, target);
  if (r === null) return null;
  return { x: r.x * view.k + view.x, y: r.y * view.k + view.y, w: r.w * view.k, h: r.h * view.k };
}

/** Host indices, in order, of the nodes whose tiles meet a world rectangle (drawn any way round). */
export function rectNodes(layout: StageLayout, scene: Scene, box: Rect): number[] {
  const x0 = Math.min(box.x, box.x + box.w);
  const x1 = Math.max(box.x, box.x + box.w);
  const y0 = Math.min(box.y, box.y + box.h);
  const y1 = Math.max(box.y, box.y + box.h);
  const { x, y } = layout.nodes;
  const out: number[] = [];
  for (let n = 0; n < scene.nodes.n; n++) {
    if (x[n] > x1 || x[n] + layout.tileW < x0 || y[n] > y1 || y[n] + layout.tileH < y0) continue;
    out.push(scene.nodes.host[n]);
  }
  return out.sort((a, b) => a - b);
}
