// The path of one link of the scene map. A link is an S-curve between two ports, except when cells
// stand in rows and the link leaves a lower row for the top switch: then it goes up out of its cell,
// turns into a gutter beside the column and climbs straight to the top, a lane of its own beside the
// others, so it never runs behind a cell. Both renderers, hit testing and culling take the path from
// here. Pure.

/** The lane a link of a lower row takes, in world units. */
export interface Route {
  /** The x of the lane in the gutter. */
  x: number;
  /** The y of the sideways run, in the gap above the cell. */
  run: number;
  /** The radius of the turn into the run, and of the turn up into the lane. */
  turn: number;
  rise: number;
  /** The top of the straight climb. */
  high: number;
}

/** A cubic as x, y of its start, two control points and end. */
export type Cubic = [number, number, number, number, number, number, number, number];

/** A quarter circle as a cubic puts its control points this share of the radius along the tangents. */
const ARC = 0.5523;

/** How strong the gutter part of a link is, next to the ends of a link that is not routed. */
export const ROUTE_TONE = 0.42;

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
  const { x, run, turn: a, rise: b, high } = route;
  const d = x < x1 ? -1 : 1;
  const straight = (ax: number, ay: number, bx: number, by: number): Cubic => {
    const [dx, dy] = [(bx - ax) / 3, (by - ay) / 3];
    return [ax, ay, ax + dx, ay + dy, bx - dx, by - dy, bx, by];
  };
  return [
    straight(x1, y1, x1, run + a),
    [x1, run + a, x1, run + a - ARC * a, x1 + d * a * (1 - ARC), run, x1 + d * a, run],
    straight(x1 + d * a, run, x - d * b, run),
    [x - d * b, run, x - d * b * (1 - ARC), run, x, run - b * (1 - ARC), x, run - b],
    straight(x, run - b, x, high),
    s(x, high, x2, y2),
  ];
}

/**
 * How a renderer that fades long links treats piece `i` of `n`: 0 is a link of its own, a positive
 * value is a constant strength (the lane), a negative one starts there and ends at full strength.
 */
export function pieceTone(i: number, n: number): number {
  if (n === 1) return 0;
  return i < n - 1 ? ROUTE_TONE : -ROUTE_TONE;
}

/** The leftmost and rightmost x a link reaches. */
export function linkSpan(x1: number, x2: number, route: Route | null = null): [number, number] {
  const x = route?.x ?? x1;
  return [Math.min(x1, x2, x), Math.max(x1, x2, x)];
}

/**
 * The free x range nearest to `wanted`: a gap between the `blocked` x ranges, or `room` beside them.
 * The one on the left wins a tie, so two columns do not take the same gap from both sides.
 */
export function gutterSpan(
  blocked: [number, number][],
  wanted: number,
  room: number,
): [number, number] {
  const merged: [number, number][] = [];
  for (const [a, b] of [...blocked].sort((p, q) => p[0] - q[0])) {
    const last = merged[merged.length - 1];
    if (last !== undefined && a <= last[1]) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  if (merged.length === 0) return [wanted - room / 2, wanted + room / 2];
  const free: [number, number][] = [[merged[0][0] - room, merged[0][0]]];
  for (let i = 1; i < merged.length; i++) free.push([merged[i - 1][1], merged[i][0]]);
  const end = merged[merged.length - 1][1];
  free.push([end, end + room]);
  const away = ([a, b]: [number, number]) => Math.max(a - wanted, wanted - b, 0);
  return free.reduce((best, f) => (away(f) < away(best) - 1 ? f : best));
}

/** Room between two lanes of a bundle, and the smallest radius of a turn. */
export const LANE = 6;
export const TURN = 4;
/** From the top of a cell to the run of its innermost lane. */
export const RUN_CLEAR = 6;

/**
 * The lanes of one cell's bundle of `n` links: a route and a port x for each, `k` counting from left
 * to right. `level` of `deepest` picks the cell's share of the gutter `span`: the higher a cell
 * stands, the nearer its share, so no run of an upper cell crosses the lanes of one below it.
 */
export function laneBundle(o: {
  span: [number, number];
  /** The middle of the cell and its top. */
  centre: number;
  top: number;
  high: number;
  level: number;
  deepest: number;
  n: number;
}): { port: number; route: Route }[] {
  const [a, b] = o.span;
  const left = (a + b) / 2 < o.centre;
  const share = (b - a) / o.deepest;
  const gap = Math.min(LANE, (0.75 * share) / Math.max(1, o.n - 1));
  const slot = left ? o.deepest - o.level : o.level - 1;
  const mid = a + share * (slot + 0.5);
  return Array.from({ length: o.n }, (_, k) => {
    // Counted from the outer lane: it runs lowest and turns tightest into the run, widest out of it.
    const out = left ? k : o.n - 1 - k;
    const offset = (k - (o.n - 1) / 2) * gap;
    return {
      port: o.centre + offset,
      route: {
        x: mid + offset,
        run: o.top - RUN_CLEAR - out * gap,
        turn: TURN + out * gap,
        rise: TURN + (o.n - 1 - out) * gap,
        high: o.high,
      },
    };
  });
}

/** Where a link's own words go: half way up its lane, or half way between its ports. */
export function linkMiddle(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  route: Route | null = null,
): [number, number] {
  if (route !== null) return [route.x, (route.run + route.high) / 2];
  return [(x1 + x2) / 2, (y1 + y2) / 2];
}
