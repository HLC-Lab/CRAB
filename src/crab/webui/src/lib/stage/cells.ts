// The regular grids a layout was made of, kept beside it so the picker finds what is under a point by
// division and not by searching rectangles. Held in a WeakMap: the contract (`StageLayout`) is plain
// geometry and stays that way.

import type { StageLayout } from "@/lib/stage/types";

/** One hardware block, or the whole node grid of a plain leaf. */
export interface GridCells {
  /** Top-left of the first tile. */
  x0: number;
  y0: number;
  /** From the left of the first tile to the right of the last column. */
  w: number;
  cols: number;
  rows: number;
  /** First scene node of the grid and how many it holds. */
  start: number;
  count: number;
  /** Plain grids fill row by row, hardware blocks column by column. */
  byColumn: boolean;
  /** 2 where two nodes share a tray and stand closer, else 1. */
  tray: number;
}

export interface LeafCells {
  grids: GridCells[];
  /** Above this y the pointer is on the leaf switch and its wires, not on a tile. */
  tilesTop: number;
}

export interface IslandCells {
  /**
   * The island owns every x from the one before it up to here: the gap between two is split in
   * half, and the outer two reach the edges of the map.
   */
  x1: number;
  /** Scene leaves of the island in display order, row by row. */
  leaves: number[];
  /** The leaf grid: column `c` starts at `cellX + c * cellW`, row `r` at `rowTop[r]`. */
  cellX: number;
  cellW: number;
  rowTop: number[];
  cols: number;
  /** Bottom of the island's frame, before any mirroring. */
  foot: number;
  /** Drawn upside down around this y (NaN: upright): the pointer is mirrored the same way. */
  flip: number;
  /** Above this y the pointer is on the spine row. */
  leafTop: number;
  /** The spine row: spine at display position `p` owns `spineX + p * pitch .. + pitch`. */
  spineX: number;
  spinePitch: number;
  /** Spine switch ids, left to right. */
  spines: number[];
}

export interface CoreCells {
  mode: "rails" | "boxes" | "bar";
  /** The y that splits the band from the islands below it. */
  cut: number;
  /** A bar between two rows of islands: the band's top; else the top of the map. */
  from: number;
  /** Top of core group `g`; rails stack with group 0 lowest, boxes sit side by side. */
  groupY: number[];
  /** Height and pitch of one rail. */
  pitch: number;
  /** Groups side by side (boxes): the first starts at `groupX`, each takes `groupW`. */
  groupX: number;
  groupW: number;
  /** Switches in a box: the first at `swX` from the group's start, one every `swPitch`. */
  swX: number;
  swPitch: number;
}

export interface Cells {
  tileW: number;
  tileH: number;
  gapX: number;
  gapIn: number;
  gapY: number;
  islands: IslandCells[];
  /** Island indices of each row, left to right: one row, or one over and one under the bar. */
  rows: number[][];
  /** By scene leaf. */
  leaves: LeafCells[];
  core: CoreCells | null;
  /** Left and right edge of everything that can be picked. */
  left: number;
  right: number;
  top: number;
  bottom: number;
  /** Node position to drop index (node cable), -1 where there is none. */
  dropOfNode: Int32Array;
}

const CELLS = new WeakMap<StageLayout, Cells>();

export function setCells(layout: StageLayout, cells: Cells): void {
  CELLS.set(layout, cells);
}

export function cellsOf(layout: StageLayout): Cells {
  const cells = CELLS.get(layout);
  if (cells === undefined) throw new Error("this layout was not made by layoutStage");
  return cells;
}
