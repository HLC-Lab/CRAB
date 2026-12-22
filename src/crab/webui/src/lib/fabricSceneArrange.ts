// Where the islands of the scene map stand, and how many columns the nodes of a leaf take, so the
// whole machine fills the stage with the largest tiles. Islands of one height make a tidy grid;
// islands of very different heights stand on one baseline, the short ones stacked beside the tall.
// Candidates are scored by the zoom they would fit at. Pure: no canvas.

export interface ArrangeBox {
  w: number;
  h: number;
}

export interface Arrangement {
  /** Top-left corner of each box. */
  x: number[];
  y: number[];
  /** The column each box stands in, and how many boxes are above it there. */
  column: number[];
  level: number[];
  w: number;
  h: number;
}

/** Boxes whose heights differ less than this make a grid. */
const UNIFORM = 1.35;
/** Past this many boxes only the grids near a square are worth scoring. */
const MAX_GRIDS = 40;

/** Equal columns left to right, then row by row; each box is centred in its column. */
export function gridArrangement(
  boxes: ArrangeBox[],
  perRow: number,
  gapX: number,
  gapY: number,
): Arrangement {
  const n = boxes.length;
  const columns = Math.min(perRow, n);
  const colW = new Array<number>(columns).fill(0);
  const rowH = new Array<number>(Math.ceil(n / columns)).fill(0);
  boxes.forEach((b, i) => {
    colW[i % columns] = Math.max(colW[i % columns], b.w);
    rowH[Math.floor(i / columns)] = Math.max(rowH[Math.floor(i / columns)], b.h);
  });
  const sumTo = (list: number[], k: number, gap: number) =>
    list.slice(0, k).reduce((s, v) => s + v + gap, 0);
  return {
    x: boxes.map((b, i) => sumTo(colW, i % columns, gapX) + (colW[i % columns] - b.w) / 2),
    y: boxes.map((_, i) => sumTo(rowH, Math.floor(i / columns), gapY)),
    column: boxes.map((_, i) => i % columns),
    level: boxes.map((_, i) => Math.floor(i / columns)),
    w: sumTo(colW, columns, gapX) - gapX,
    h: sumTo(rowH, rowH.length, gapY) - gapY,
  };
}

/** One row of columns in order; a box joins the column before it while that stays within `limit`. */
export function stackArrangement(
  boxes: ArrangeBox[],
  limit: number,
  gapX: number,
  gapY: number,
): Arrangement {
  const columns: { items: number[]; h: number; w: number }[] = [];
  boxes.forEach((b, i) => {
    const last = columns[columns.length - 1];
    if (last !== undefined && last.h + gapY + b.h <= limit) {
      last.items.push(i);
      last.h += gapY + b.h;
      last.w = Math.max(last.w, b.w);
    } else columns.push({ items: [i], h: b.h, w: b.w });
  });
  const out: Arrangement = { x: [], y: [], column: [], level: [], w: 0, h: 0 };
  let x = 0;
  columns.forEach((col, c) => {
    let y = 0;
    col.items.forEach((i, level) => {
      out.x[i] = x + (col.w - boxes[i].w) / 2;
      out.y[i] = y;
      out.column[i] = c;
      out.level[i] = level;
      y += boxes[i].h + gapY;
    });
    x += col.w + gapX;
    out.h = Math.max(out.h, col.h);
  });
  out.w = Math.max(0, x - gapX);
  return out;
}

/** The arrangements worth scoring; `uniform` boxes make grids, others stack beside the tallest. */
export function arrangements(
  boxes: ArrangeBox[],
  uniform: boolean,
  gapX: number,
  gapY: number,
): Arrangement[] {
  const n = boxes.length;
  if (n === 0) return [{ x: [], y: [], column: [], level: [], w: 0, h: 0 }];
  if (uniform) {
    const near = Math.ceil(Math.sqrt(n));
    const counts = Array.from({ length: n }, (_, i) => i + 1).filter(
      (p) => n <= MAX_GRIDS || (p >= near / 3 && p <= near * 5),
    );
    return counts.map((p) => gridArrangement(boxes, p, gapX, gapY));
  }
  return [stackArrangement(boxes, Math.max(...boxes.map((b) => b.h)), gapX, gapY)];
}

/** Whether boxes of these heights are one size for a grid. */
export function isUniform(heights: number[]): boolean {
  return heights.length === 0 || Math.max(...heights) <= UNIFORM * Math.min(...heights);
}

/** The zoom (up to a factor) a `w` by `h` world fits a stage of this width over height at. */
export function fitScore(w: number, h: number, aspect: number): number {
  return Math.min(aspect / Math.max(w, 1), 1 / Math.max(h, 1));
}

/**
 * Columns for the nodes of each leaf size (`sizes`, nodes per leaf) to try: 1 to 4 each, with at
 * least 4 rows; many sizes take one rule for all.
 */
export function columnChoices(sizes: number[]): number[][] {
  const options = (n: number) => [1, 2, 3, 4].filter((c) => c === 1 || Math.ceil(n / c) >= 4);
  if (sizes.length > 3)
    return [1, 2, 3, 4].map((c) => sizes.map((n) => Math.max(...options(n).filter((o) => o <= c))));
  return sizes.reduce<number[][]>(
    (made, n) => made.flatMap((head) => options(n).map((c) => [...head, c])),
    [[]],
  );
}
