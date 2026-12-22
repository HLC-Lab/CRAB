// The path of one link of the scene map. A link is an S-curve between two ports, except when cells
// stand in rows and the link leaves a lower row for the top switch: then it goes over to a gutter
// between the cells above, drops straight through it and comes out under the switch, so it never
// runs behind a cell. Both renderers, hit testing and culling take the path from here. Pure.

/** The gutter a row's cells send their uplinks through, in world units. */
export interface Route {
  /** The x of the straight drop. */
  x: number;
  /** The y of the sideways run, in the gap above the row. */
  gap: number;
  /** The drop, from its lower end to its upper end. */
  low: number;
  high: number;
}

/** A cubic as x, y of its start, two control points and end. */
export type Cubic = [number, number, number, number, number, number, number, number];

/** The pieces of a link from its lower port `(x1, y1)` to its upper port `(x2, y2)`. */
export function linkPieces(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  route: Route | null = null,
): Cubic[] {
  const s = (ax: number, ay: number, bx: number, by: number): Cubic => {
    const ym = (ay + by) / 2;
    return [ax, ay, ax, ym, bx, ym, bx, by];
  };
  if (route === null) return [s(x1, y1, x2, y2)];
  const { x, gap, low, high } = route;
  const third = (high - low) / 3;
  return [
    [x1, y1, x1, gap, x, gap, x, low],
    [x, low, x, low + third, x, high - third, x, high],
    s(x, high, x2, y2),
  ];
}

/** The leftmost and rightmost x a link reaches. */
export function linkSpan(x1: number, x2: number, route: Route | null = null): [number, number] {
  const x = route?.x ?? x1;
  return [Math.min(x1, x2, x), Math.max(x1, x2, x)];
}

/**
 * The x of the drop for the `k`-th of the `n` cells of a row: in the free space nearest to `wanted`
 * among the gaps between `blocked` x ranges (the cells of every row above) and beside them.
 */
export function gutterX(
  blocked: [number, number][],
  wanted: number,
  k: number,
  n: number,
  gap: number,
): number {
  const merged: [number, number][] = [];
  for (const [a, b] of [...blocked].sort((p, q) => p[0] - q[0])) {
    const last = merged[merged.length - 1];
    if (last !== undefined && a <= last[1]) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  if (merged.length === 0) return wanted;
  const free: [number, number][] = [[merged[0][0] - gap, merged[0][0]]];
  for (let i = 1; i < merged.length; i++) free.push([merged[i - 1][1], merged[i][0]]);
  const end = merged[merged.length - 1][1];
  free.push([end, end + gap]);
  const away = ([a, b]: [number, number]) => Math.max(a - wanted, wanted - b, 0);
  const [a, b] = free.reduce((best, f) => (away(f) < away(best) ? f : best));
  // Cells that share a gutter keep their own lane in it.
  return a + (b - a) * (0.2 + (0.6 * (k + 0.5)) / Math.max(1, n));
}

/** Where a link's own words go: half way down its drop, or half way between its ports. */
export function linkMiddle(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  route: Route | null = null,
): [number, number] {
  if (route !== null) return [route.x, (route.low + route.high) / 2];
  return [(x1 + x2) / 2, (y1 + y2) / 2];
}
