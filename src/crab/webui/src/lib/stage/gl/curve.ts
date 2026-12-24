// The geometry of the shaders, in TypeScript: the same names, the same order, so the tests can ask what
// the GPU draws and the painter how many vertices a draw needs. Lengths are device pixels.
//
import { LINE_FLOATS, NO_LANE, type Lines } from "@/lib/stage/gl/bundles";

// A cable is a polyline in the shader. Its usual curve leaves and arrives straight up and down, so
// both x and y only ever grow along it: the part inside the window has a closed form, and the
// segments are spent there, more where it bends. A curve with free handles finds that part by
// halving, and is cut evenly.

/** The farthest a chord may be from its curve. */
export const TOL = 0.1;
/** Room round the window in which a curve is still drawn: half the widest line and more. */
export const MARGIN = 32;
/** Segments of one curve at most: more than a window as wide as 8000 px asks for. */
export const MOST = 256;

/** The eye of a view (screen = world * k + (x, y)) split in two floats, and the zoom. */
export function eyeOf(x: number, y: number, k: number): [number, number, number, number] {
  const ex = -x / k;
  const ey = -y / k;
  return [Math.fround(ex), Math.fround(ey), ex - Math.fround(ex), ey - Math.fround(ey)];
}

/** `scr` of the shaders in float32: a world coordinate (itself a float32) on screen. */
export function scr(world: number, hi: number, lo: number, k: number): number {
  const f = Math.fround;
  return f(f(f(world - hi) - f(lo)) * f(k));
}

/** The pixel boundary a box edge lands on: the one rule of boxes and of the ends on them. */
export const edge = (v: number): number => Math.floor(v + 0.5);

/** The middle of a line `w` wide that starts on a pixel boundary. */
export const mid = (v: number, w: number): number => Math.floor(v - w * 0.5 + 0.5) + w * 0.5;

/** A width pulled towards whole pixels, without a step while it changes. */
export function wholeWidth(w: number): number {
  if (w < 1) return w;
  const rest = w - Math.floor(w);
  const t = Math.min(1, Math.max(0, (rest - 0.3) / 0.4));
  return Math.floor(w) + t * t * (3 - 2 * t);
}

/** A node's cable, css px, for a tile `h` css px high: one rule outside and inside the node. */
export function cableWidth(h: number): number {
  return Math.max(1, Math.min(h * 0.012, Math.max(2, Math.min(3, h * 0.006))));
}

export type Point = [number, number];

export interface Cubic {
  p0: Point;
  c1: Point;
  c2: Point;
  p3: Point;
  /** Free handles; else `c1` and `c2` are straight under and over the ends. */
  bent: boolean;
}

export function upright(p0: Point, p3: Point): Cubic {
  const ym = (p0[1] + p3[1]) * 0.5;
  return { p0, c1: [p0[0], ym], c2: [p3[0], ym], p3, bent: false };
}

export function at(c: Cubic, t: number): Point {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const d = 3 * u * t * t;
  const e = t * t * t;
  return [
    a * c.p0[0] + b * c.c1[0] + d * c.c2[0] + e * c.p3[0],
    a * c.p0[1] + b * c.c1[1] + d * c.c2[1] + e * c.p3[1],
  ];
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** The t where `3t² - 2t³`, the x of an upright curve, is `v`. */
function invX(v: number): number {
  const t = 0.5 - Math.sin(Math.asin(1 - 2 * v) / 3);
  // One step of Newton: a GPU's asin is coarse near the ends.
  return clamp01(t - (t * t * (3 - 2 * t) - v) / Math.max(6 * t * (1 - t), 1e-3));
}
/** The t where `t³ - 1.5t² + 1.5t`, its y, is `v`. */
const invY = (v: number) => 0.5 + Math.sinh(Math.asinh(4 * (v - 0.5)) / 3);

/** Where along an upright curve its chords stay equally close: dense at the ends when it is flat. */
const half = (t: number, a: number) => (2 * t) / (Math.sqrt(t + a) + Math.sqrt(a));
export const spread = (t: number, a: number): number =>
  t <= 0.5 ? half(t, a) : 2 * half(0.5, a) - half(1 - t, a);
export function unspread(g: number, a: number): number {
  const top = half(0.5, a);
  const h = g <= top ? g : 2 * top - g;
  const t = h * h * 0.25 + h * Math.sqrt(a);
  return g <= top ? t : 1 - t;
}

/** The part of a curve to cut into `n` segments. */
export interface Run {
  cubic: Cubic;
  t0: number;
  t1: number;
  n: number;
  /** Upright curves: the shape of `spread`, and its values at the ends of the part. */
  a: number;
  g0: number;
  g1: number;
}

/** Segments an upright curve `dx` by `dy` needs between two values of `spread`. */
export function uprightSegments(dy: number, span: number): number {
  return Math.ceil(span * Math.sqrt((3 * Math.abs(dy)) / (16 * TOL)) * 1.2);
}

export interface Window {
  w: number;
  h: number;
}

/** The part of the curve whose pieces can meet the window, and its segments, `cap` at most. */
export function runOf(cubic: Cubic, win: Window, cap = MOST): Run {
  if (cubic.bent) return bentRun(cubic, win, cap);
  const { p0, p3 } = cubic;
  const dx = p3[0] - p0[0];
  const dy = p3[1] - p0[1];
  // A straight line: one segment, however long.
  if (Math.abs(dx) < 0.01 || Math.abs(dy) < 0.01)
    return { cubic, t0: 0, t1: 1, n: 1, a: -1, g0: 0, g1: 0 };
  const range = (from: number, d: number, size: number, inv: (v: number) => number) => {
    const u = clamp01((-MARGIN - from) / d);
    const v = clamp01((size + MARGIN - from) / d);
    return [inv(Math.min(u, v)), inv(Math.max(u, v))];
  };
  const x = range(p0[0], dx, win.w, invX);
  const y = range(p0[1], dy, win.h, invY);
  const t0 = clamp01(Math.max(x[0], y[0]));
  const t1 = Math.max(t0, Math.min(1, x[1], y[1]));
  const a = Math.abs(dy) / (4 * Math.abs(dx));
  const g0 = spread(t0, a);
  const g1 = spread(t1, a);
  const n = Math.min(cap, Math.max(1, uprightSegments(dy, g1 - g0)));
  return { cubic, t0, t1, n, a, g0, g1 };
}

function velocity(c: Cubic, t: number): Point {
  const u = 1 - t;
  const axis = (i: 0 | 1) =>
    3 * u * u * (c.c1[i] - c.p0[i]) +
    6 * u * t * (c.c2[i] - c.c1[i]) +
    3 * t * t * (c.p3[i] - c.c2[i]);
  return [axis(0), axis(1)];
}

function acceleration(c: Cubic, t: number): number {
  const axis = (i: 0 | 1) =>
    6 * (1 - t) * (c.c2[i] - 2 * c.c1[i] + c.p0[i]) + 6 * t * (c.p3[i] - 2 * c.c2[i] + c.c1[i]);
  return Math.hypot(axis(0), axis(1));
}

/** Whether the box of the piece `s..e` (its own four handles) meets the window. */
function meets(c: Cubic, s: number, e: number, win: Window): boolean {
  const a = at(c, s);
  const d = at(c, e);
  const va = velocity(c, s);
  const vd = velocity(c, e);
  const step = (e - s) / 3;
  const xs = [a[0], a[0] + va[0] * step, d[0] - vd[0] * step, d[0]];
  const ys = [a[1], a[1] + va[1] * step, d[1] - vd[1] * step, d[1]];
  return (
    Math.max(...xs) >= -MARGIN &&
    Math.min(...xs) <= win.w + MARGIN &&
    Math.max(...ys) >= -MARGIN &&
    Math.min(...ys) <= win.h + MARGIN
  );
}

/** Pieces a free curve is first cut in to find its part in the window, and each again. */
const FIRST = 16;
const AGAIN = 8;

function bentRun(cubic: Cubic, win: Window, cap: number): Run {
  let t0 = 1;
  let t1 = 0;
  for (let i = 0; i < FIRST; i++) {
    if (!meets(cubic, i / FIRST, (i + 1) / FIRST, win)) continue;
    t0 = Math.min(t0, i / FIRST);
    t1 = (i + 1) / FIRST;
  }
  if (t1 <= t0) return { cubic, t0: 0, t1: 0, n: 1, a: -1, g0: 0, g1: 0 };
  // Twice finer at both ends; a piece with no child that meets keeps its own end.
  let size = 1 / FIRST;
  for (let level = 0; level < 2; level++) {
    size /= AGAIN;
    for (let i = 0; i < AGAIN; i++)
      if (meets(cubic, t0 + i * size, t0 + (i + 1) * size, win)) {
        t0 += i * size;
        break;
      }
    for (let i = 0; i < AGAIN; i++)
      if (meets(cubic, t1 - (i + 1) * size, t1 - i * size, win)) {
        t1 -= i * size;
        break;
      }
  }
  const most = Math.max(acceleration(cubic, t0), acceleration(cubic, t1));
  const n = Math.min(cap, Math.max(1, Math.ceil((t1 - t0) * Math.sqrt(most / (8 * TOL)))));
  return { cubic, t0, t1, n, a: -1, g0: 0, g1: 0 };
}

/** The point after `j` of the run's segments. */
export function onRun(r: Run, j: number): Point {
  if (j <= 0) return at(r.cubic, r.t0);
  if (j >= r.n) return at(r.cubic, r.t1);
  const s = j / r.n;
  const t = r.a < 0 ? r.t0 + (r.t1 - r.t0) * s : unspread(r.g0 + (r.g1 - r.g0) * s, r.a);
  return at(r.cubic, t);
}

/** Segments of a quarter circle of radius `r`. */
export function arcSegments(r: number, cap: number): number {
  if (r <= TOL) return 1;
  return Math.min(cap, Math.max(1, Math.ceil(Math.PI / 2 / (2 * Math.acos(1 - TOL / r)))));
}

/** One cable on screen: ends already snapped. `lane`: down a tray, then round into `b`. */
export interface CablePath {
  a: Point;
  b: Point;
  lane: { x: number; y: number; turn: number; sideways: boolean } | null;
  /** Free handles from `a` and from the end of the first curve, all zero for an upright one. */
  bend?: [number, number, number, number];
  /** The straight piece at an end on the top or bottom of a box, device px. */
  stub?: number;
}

/** The strip's points in order; `hidden` ones have no width (the piece between two is not drawn). */
export function pathPoints(
  path: CablePath,
  win: Window,
  cap = MOST,
  cornerCap = MOST,
): { p: Point; hidden: boolean }[] {
  const { a, b, lane, bend, stub = 0 } = path;
  const end: Point = lane ? [lane.x, lane.y] : b;
  const bent = bend !== undefined && bend.some((v) => v !== 0);
  // A free curve says its own direction at its ends, and a level run has none to keep.
  const straight = !bent && !(lane === null && a[1] === b[1]);
  const piece = (dy: number, share: number) =>
    straight ? Math.sign(dy) * Math.min(stub, share * Math.abs(dy)) : 0;
  const sa = piece(end[1] - a[1], 0.35);
  let sb = lane ? 0 : piece(b[1] - a[1], 0.35);
  const cubic: Cubic = bent
    ? {
        p0: a,
        c1: [a[0] + bend[0], a[1] + bend[1]],
        c2: [end[0] + bend[2], end[1] + bend[3]],
        p3: end,
        bent,
      }
    : upright([a[0], a[1] + sa], lane ? end : [b[0], b[1] - sb]);
  const curve = runOf(cubic, win, cap);
  const out: { p: Point; hidden: boolean }[] = [];
  const put = (p: Point, hidden = false) => out.push({ p, hidden });
  if (sa !== 0 && curve.t0 < 1e-6) put(a);
  for (let j = 0; j <= curve.n; j++) put(onRun(curve, j));
  if (!lane) {
    if (sb !== 0 && curve.t1 > 1 - 1e-6) put(b);
    return out;
  }
  if (curve.t1 < 1 - 1e-6) {
    put(onRun(curve, curve.n), true);
    put(end, true);
    put(end);
  }
  const { x, sideways } = lane;
  let { turn } = lane;
  if (!sideways) {
    sb = piece(b[1] - end[1], 0.5);
    turn = Math.sign(turn) * Math.min(Math.abs(turn), Math.abs(b[1] - sb - end[1]));
  }
  if (sideways) {
    const r = Math.min(Math.abs(turn), 0.6 * Math.abs(b[0] - x));
    const sx = Math.sign(b[0] - x);
    const sy = Math.sign(turn);
    const start: Point = [x, b[1] - sy * r];
    put(start);
    const n = arcSegments(r, cornerCap);
    for (let j = 1; j <= n; j++) {
      const q = (j / n) * (Math.PI / 2);
      put([x + sx * r * (1 - Math.cos(q)), start[1] + sy * r * Math.sin(q)]);
    }
    put(b);
    return out;
  }
  const start: Point = [x, b[1] - sb - turn];
  put(start);
  const corner = runOf(upright(start, [b[0], b[1] - sb]), win, cornerCap);
  if (corner.t0 > 1e-6) {
    put(start, true);
    put(onRun(corner, 0), true);
    put(onRun(corner, 0));
  }
  for (let j = 1; j <= corner.n; j++) put(onRun(corner, j));
  if (sb !== 0 && corner.t1 > 1 - 1e-6) put(b);
  return out;
}

/** The widest a set of lines goes, world units: what a draw's vertex count is worked out from. */
export interface Extent {
  /** Of the first curve, and of the corner into the port. */
  dx: number;
  dy: number;
  corner: number;
  lanes: boolean;
  /** The largest second difference of a free curve's handles; 0 without any. */
  bend: number;
}

/**
 * Floats per line of `Reach.each`: the world box its ends, lane and handles can reach at any weight
 * (x0, y0, x1, y1), then its own `dx`, `dy`, `corner` and `bend`.
 */
const REACH = 8;

export interface Reach extends Extent {
  each: Float32Array;
}

export function extentOf({ n, data }: Lines): Reach {
  const out: Reach = {
    dx: 0,
    dy: 0,
    corner: 0,
    lanes: false,
    bend: 0,
    each: new Float32Array(n * REACH),
  };
  for (let i = 0; i < n; i++) {
    const d = data.subarray(i * LINE_FLOATS, (i + 1) * LINE_FLOATS);
    const lane = d[10] > NO_LANE;
    out.lanes ||= lane;
    let [dx, dy, corner, bend] = [0, 0, 0, 0];
    const [hx, hy, gx, gy] = d.subarray(14, 18);
    for (const [end, x] of [
      [0, 8],
      [4, 9],
    ]) {
      const [ax, ay, bx, by] = d.subarray(end, end + 4);
      const tx = lane ? d[x] : bx;
      const ty = lane ? d[10] : by;
      dx = Math.max(dx, Math.abs(tx - ax));
      dy = Math.max(dy, Math.abs(ty - ay));
      if (lane) corner = Math.max(corner, Math.abs(bx - tx));
      if (hx === 0 && hy === 0 && gx === 0 && gy === 0) continue;
      bend = Math.max(
        bend,
        Math.hypot(tx + gx - ax - 2 * hx, ty + gy - ay - 2 * hy),
        Math.hypot(ax + hx - tx - 2 * gx, ay + hy - ty - 2 * gy),
      );
    }
    const xs = [d[0], d[2], d[4], d[6], ...(lane ? [d[8], d[9]] : [])];
    const ys = [d[1], d[3], d[5], d[7], ...(lane ? [d[10]] : [])];
    const rx = Math.max(Math.abs(hx), Math.abs(gx));
    const ry = Math.max(Math.abs(hy), Math.abs(gy));
    const box = [Math.min(...xs) - rx, Math.min(...ys) - ry];
    box.push(Math.max(...xs) + rx, Math.max(...ys) + ry);
    out.each.set([...box, dx, dy, corner, bend], i * REACH);
    out.dx = Math.max(out.dx, dx);
    out.dy = Math.max(out.dy, dy);
    out.corner = Math.max(out.corner, corner);
    out.bend = Math.max(out.bend, bend);
  }
  return out;
}

/**
 * Segments a draw of these lines needs at most at zoom `k` (device px a world unit): `curve` to the
 * lane or the end, `corner` round into the port, `turn` px high at most.
 */
export function segmentsOf(e: Extent, k: number, turn: number): { curve: number; corner: number } {
  // A pixel or two more than the lines: their ends move to whole pixels.
  const upright = (dx: number, dy: number) => {
    const a = dy / (4 * dx);
    return uprightSegments(dy, spread(1, a));
  };
  let curve = 1;
  if (e.dx > 0 && e.dy > 0) curve = upright(e.dx * k + 2, e.dy * k + 2);
  if (e.bend > 0) curve = Math.max(curve, Math.ceil(Math.sqrt((6 * e.bend * k) / (8 * TOL))));
  const corner = e.lanes
    ? Math.max(upright(e.corner * k + 2, turn + 1), arcSegments(turn, MOST) + 1)
    : 0;
  return { curve: Math.min(MOST, curve), corner: Math.min(MOST, corner) };
}

/**
 * The lines whose box meets the window, packed into `into`, and how wide they go. Deep in the map
 * this is a handful of lines, where the whole set would run thousands of long strips.
 */
export function inSight(
  { data }: Lines,
  reach: Reach,
  eye: readonly number[],
  k: number,
  win: Window,
  into: Float32Array,
): { n: number; extent: Extent } {
  const { each } = reach;
  // The window in world units: most lines are out of it, and four comparisons say so.
  const left = eye[0] + eye[2] - MARGIN / k;
  const top = eye[1] + eye[3] - MARGIN / k;
  const right = eye[0] + eye[2] + (win.w + MARGIN) / k;
  const foot = eye[1] + eye[3] + (win.h + MARGIN) / k;
  const extent = { dx: 0, dy: 0, corner: 0, lanes: reach.lanes, bend: 0 };
  let n = 0;
  for (let i = 0, o = 0; i < each.length; i += REACH, o += LINE_FLOATS) {
    if (each[i] > right || each[i + 1] > foot || each[i + 2] < left || each[i + 3] < top) continue;
    for (let j = 0; j < LINE_FLOATS; j++) into[n * LINE_FLOATS + j] = data[o + j];
    n++;
    if (each[i + 4] > extent.dx) extent.dx = each[i + 4];
    if (each[i + 5] > extent.dy) extent.dy = each[i + 5];
    if (each[i + 6] > extent.corner) extent.corner = each[i + 6];
    if (each[i + 7] > extent.bend) extent.bend = each[i + 7];
  }
  return { n, extent };
}
