// A uniform grid over rectangles (node tiles, switch glyphs, cable bounding boxes): built once, then
// asked for every item whose box meets a rectangle. It serves culling (what to draw in a view) and hit
// testing (what is under the pointer). An item that spans many cells goes to a short "big" list that
// every query scans, so a long cable never fills thousands of cells. The answer is exact: the same
// items as testing every box (boxes meeting at an edge count). Pure: no canvas.

import { linkPieces, linkSpan } from "@/lib/fabricSceneLink";
import { TILE_H, TILE_W, type SceneLayout } from "@/lib/fabricSceneLayout";

/** An item that spans more cells than this is kept in the big list. */
const BIG_CELLS = 64;
/** About this many items per cell on average. */
const PER_CELL = 2;
const MAX_CELLS_PER_AXIS = 2048;

export class RectGrid {
  private readonly n: number;
  private readonly minX: Float32Array;
  private readonly minY: Float32Array;
  private readonly maxX: Float32Array;
  private readonly maxY: Float32Array;
  private readonly x0: number;
  private readonly y0: number;
  private readonly cell: number;
  private readonly gw: number;
  private readonly gh: number;
  private readonly start: Int32Array;
  private readonly ids: Int32Array;
  private readonly big: number[] = [];
  private readonly stamp: Int32Array;
  private epoch = 0;

  constructor(minX: Float32Array, minY: Float32Array, maxX: Float32Array, maxY: Float32Array) {
    const n = minX.length;
    this.n = n;
    this.minX = minX;
    this.minY = minY;
    this.maxX = maxX;
    this.maxY = maxY;
    this.stamp = new Int32Array(n);
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (let i = 0; i < n; i++) {
      x0 = Math.min(x0, minX[i]);
      y0 = Math.min(y0, minY[i]);
      x1 = Math.max(x1, maxX[i]);
      y1 = Math.max(y1, maxY[i]);
    }
    if (n === 0) {
      x0 = y0 = 0;
      x1 = y1 = 1;
    }
    this.x0 = x0;
    this.y0 = y0;
    const w = Math.max(1, x1 - x0);
    const h = Math.max(1, y1 - y0);
    let cell = Math.max(1, Math.sqrt((w * h * PER_CELL) / Math.max(1, n)));
    cell = Math.max(cell, w / MAX_CELLS_PER_AXIS, h / MAX_CELLS_PER_AXIS);
    this.cell = cell;
    this.gw = Math.max(1, Math.ceil(w / cell) + 1);
    this.gh = Math.max(1, Math.ceil(h / cell) + 1);

    // CSR: count the cells of each item, then fill.
    const cells = this.gw * this.gh;
    const start = new Int32Array(cells + 1);
    const spans = new Int32Array(n * 4);
    for (let i = 0; i < n; i++) {
      const cx0 = Math.floor((minX[i] - x0) / cell);
      const cy0 = Math.floor((minY[i] - y0) / cell);
      const cx1 = Math.floor((maxX[i] - x0) / cell);
      const cy1 = Math.floor((maxY[i] - y0) / cell);
      spans[i * 4] = cx0;
      spans[i * 4 + 1] = cy0;
      spans[i * 4 + 2] = cx1;
      spans[i * 4 + 3] = cy1;
      if ((cx1 - cx0 + 1) * (cy1 - cy0 + 1) > BIG_CELLS) {
        this.big.push(i);
        spans[i * 4 + 2] = -1;
        continue;
      }
      for (let cy = cy0; cy <= cy1; cy++)
        for (let cx = cx0; cx <= cx1; cx++) start[cy * this.gw + cx + 1] += 1;
    }
    for (let c = 0; c < cells; c++) start[c + 1] += start[c];
    const ids = new Int32Array(start[cells]);
    const fill = start.slice();
    for (let i = 0; i < n; i++) {
      if (spans[i * 4 + 2] < 0) continue;
      for (let cy = spans[i * 4 + 1]; cy <= spans[i * 4 + 3]; cy++) {
        for (let cx = spans[i * 4]; cx <= spans[i * 4 + 2]; cx++)
          ids[fill[cy * this.gw + cx]++] = i;
      }
    }
    this.start = start;
    this.ids = ids;
  }

  /** Append to `out` every item whose box meets the rectangle, each once; returns `out`. */
  query(qx0: number, qy0: number, qx1: number, qy1: number, out: number[]): number[] {
    if (this.n === 0 || qx1 < qx0 || qy1 < qy0) return out;
    this.epoch += 1;
    const epoch = this.epoch;
    const { minX, minY, maxX, maxY, stamp } = this;
    const hit = (i: number) => {
      if (stamp[i] === epoch) return;
      stamp[i] = epoch;
      if (maxX[i] >= qx0 && minX[i] <= qx1 && maxY[i] >= qy0 && minY[i] <= qy1) out.push(i);
    };
    const cx0 = Math.max(0, Math.floor((qx0 - this.x0) / this.cell));
    const cy0 = Math.max(0, Math.floor((qy0 - this.y0) / this.cell));
    const cx1 = Math.min(this.gw - 1, Math.floor((qx1 - this.x0) / this.cell));
    const cy1 = Math.min(this.gh - 1, Math.floor((qy1 - this.y0) / this.cell));
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const c = cy * this.gw + cx;
        for (let k = this.start[c]; k < this.start[c + 1]; k++) hit(this.ids[k]);
      }
    }
    for (const i of this.big) hit(i);
    return out;
  }
}

export interface SceneGrids {
  tiles: RectGrid;
  switches: RectGrid;
  /** Boxes of the switch cables (the box of the two port slots). */
  cables: RectGrid;
}

/** The three grids of a layout, built once. */
export function buildSceneGrids(layout: SceneLayout): SceneGrids {
  const { x, y } = layout.nodes;
  const tiles = new RectGrid(
    x,
    y,
    x.map((v) => v + TILE_W),
    y.map((v) => v + TILE_H),
  );
  const s = layout.sw;
  const switches = new RectGrid(
    s.x,
    s.y,
    s.x.map((v, i) => v + s.w[i]),
    s.y.map((v, i) => v + s.h[i]),
  );
  const c = layout.cables;
  const span = Array.from(c.x1, (v, i) => linkSpan(v, c.x2[i], layout.cableRoute[i]));
  const cables = new RectGrid(
    Float32Array.from(span, (s) => s[0]),
    c.y1.map((v, i) => Math.min(v, c.y2[i])),
    Float32Array.from(span, (s) => s[1]),
    c.y1.map((v, i) => Math.max(v, c.y2[i])),
  );
  return { tiles, switches, cables };
}

/** Whether the segment (x1, y1)-(x2, y2) meets the rectangle, edges included (Liang-Barsky). */
export function segmentHitsRect(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  rx0: number,
  ry0: number,
  rx1: number,
  ry1: number,
): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const edges: Array<[number, number]> = [
    [-dx, x1 - rx0],
    [dx, rx1 - x1],
    [-dy, y1 - ry0],
    [dy, ry1 - y1],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
  }
  return true;
}

/**
 * The cables whose straight run from port slot to port slot meets the rectangle: the cable boxes
 * the grid finds, then the exact segment test. A cable with both ends outside the view is included
 * when it crosses it.
 */
export function queryCablesCrossing(
  grid: RectGrid,
  layout: SceneLayout,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  out: number[],
): number[] {
  const c = layout.cables;
  const boxes = grid.query(x0, y0, x1, y1, []);
  for (const i of boxes) {
    const pieces = linkPieces(c.x1[i], c.y1[i], c.x2[i], c.y2[i], layout.cableRoute[i]);
    if (pieces.some((p) => segmentHitsRect(p[0], p[1], p[6], p[7], x0, y0, x1, y1))) out.push(i);
  }
  return out;
}
