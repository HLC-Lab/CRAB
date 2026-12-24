/**
 * The twins of the shaders' geometry: at every zoom the polyline stays within 0.1 device px of the
 * curve it stands for, its ends sit on their box edges, and projection in float32 loses nothing.
 */
import { describe, expect, it } from "vitest";
import {
  at,
  cableWidth,
  edge,
  extentOf,
  eyeOf,
  inSight,
  mid,
  MOST,
  pathPoints,
  scr,
  segmentsOf,
  upright,
  wholeWidth,
  type CablePath,
  type Cubic,
  type Point,
} from "@/lib/stage/gl/curve";
import { bundlesOf, dropLines, LINE_FLOATS, NO_LANE, SIDE_ENTRY } from "@/lib/stage/gl/bundles";
import { cableVertices } from "@/lib/stage/gl/shaders";
import { layoutStage } from "@/lib/stage/layout";
import { fixtureFabric, sceneOf } from "./sceneHelpers";

/** The largest window the tests draw in. */
const WIN = { w: 3840, h: 1600 };
/** A very large machine, world units. */
const WORLD = { w: 20000, h: 6000 };
/** The deepest zoom a camera allows: a tile (16 by 10) just past the window. */
const MAX_K = Math.min(400, (WIN.w * 1.2) / 16, (WIN.h * 1.3) / 10);
const FIT_K = WIN.w / WORLD.w;
const ZOOMS = Array.from({ length: 40 }, (_, i) => FIT_K * (MAX_K / FIT_K) ** (i / 39));

function random(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 48271) % 2147483647) / 2147483647;
}

/** Points of the true curve inside the window, at most `step` px apart. */
function inside(c: Cubic, step = 6): Point[] {
  const out: Point[] = [];
  const near = (p: Point) => p[0] >= 0 && p[0] <= WIN.w && p[1] >= 0 && p[1] <= WIN.h;
  const walk = (s: number, e: number, deep: number) => {
    const a = at(c, s);
    const m = at(c, (s + e) / 2);
    const b = at(c, e);
    const xs = [a[0], m[0], b[0]];
    const ys = [a[1], m[1], b[1]];
    const span = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const far = span + 4;
    if (Math.max(...xs) < -far || Math.min(...xs) > WIN.w + far) return;
    if (Math.max(...ys) < -far || Math.min(...ys) > WIN.h + far) return;
    if (deep < 40 && (span > step || deep < 6)) {
      walk(s, (s + e) / 2, deep + 1);
      walk((s + e) / 2, e, deep + 1);
    } else if (near(a)) out.push(a);
  };
  walk(0, 1, 0);
  return out;
}

function distance(p: Point, line: { p: Point; hidden: boolean }[]): number {
  let best = Infinity;
  for (let i = 0; i + 1 < line.length; i++) {
    if (line[i].hidden || line[i + 1].hidden) continue;
    const [x, y] = line[i].p;
    const dx = line[i + 1].p[0] - x;
    const dy = line[i + 1].p[1] - y;
    const l = dx * dx + dy * dy;
    const t = l === 0 ? 0 : Math.min(1, Math.max(0, ((p[0] - x) * dx + (p[1] - y) * dy) / l));
    best = Math.min(best, Math.hypot(p[0] - x - t * dx, p[1] - y - t * dy));
  }
  return best;
}

/** A cable's world ends, and the screen path at a view looking at one of its points. */
interface World {
  a: Point;
  b: Point;
  lane: { x: number; y: number; sideways: boolean } | null;
  bend?: [number, number, number, number];
}

function screen(world: World, k: number, look: Point): CablePath {
  const eye = eyeOf(WIN.w / 2 - look[0] * k, WIN.h / 2 - look[1] * k, k);
  const x = (v: number) => scr(Math.fround(v), eye[0], eye[2], k);
  const y = (v: number) => scr(Math.fround(v), eye[1], eye[3], k);
  const w = 1.2;
  const { lane } = world;
  const bent = world.bend !== undefined;
  const a: Point = [mid(x(world.a[0]), w), edge(y(world.a[1]))];
  const b: Point = lane?.sideways
    ? [edge(x(world.b[0])), mid(y(world.b[1]), w)]
    : [mid(x(world.b[0]), w), edge(y(world.b[1]))];
  const bend = bent ? (world.bend!.map((v) => v * k) as CablePath["bend"]) : undefined;
  if (!lane) return { a, b, lane: null, bend };
  const laneY = y(lane.y);
  const turn = Math.min(Math.min(6 * k, 28), Math.abs(b[1] - laneY)) * Math.sign(b[1] - laneY);
  return { a, b, bend, lane: { x: mid(x(lane.x), w), y: laneY, turn, sideways: lane.sideways } };
}

/** The true pieces of a screen path: the shapes the polyline must follow. */
function truth(path: CablePath): Point[] {
  const { a, b, lane, bend, stub = 0 } = path;
  const end: Point = lane ? [lane.x, lane.y] : b;
  // The straight pieces at the ports: a share of the run at most, none on a free or level curve.
  const flat = !lane && a[1] === b[1];
  const piece = (dy: number, share: number) =>
    bend || flat ? 0 : Math.sign(dy) * Math.min(stub, share * Math.abs(dy));
  const sa = piece(end[1] - a[1], 0.35);
  const sb = lane ? (lane.sideways ? 0 : piece(b[1] - end[1], 0.5)) : piece(b[1] - a[1], 0.35);
  const straight = (p: Point, dy: number): Point[] =>
    Array.from({ length: 41 }, (_, j): Point => [p[0], p[1] + (dy * j) / 40]).filter(
      (q) => q[0] >= 0 && q[0] <= WIN.w && q[1] >= 0 && q[1] <= WIN.h,
    );
  const first: Cubic = bend
    ? {
        p0: a,
        c1: [a[0] + bend[0], a[1] + bend[1]],
        c2: [end[0] + bend[2], end[1] + bend[3]],
        p3: end,
        bent: true,
      }
    : upright([a[0], a[1] + sa], lane ? end : [b[0], b[1] - sb]);
  const out = [...inside(first), ...straight(a, sa), ...straight(b, -sb)];
  if (!lane) return out;
  if (lane.sideways) {
    const r = Math.min(Math.abs(lane.turn), 0.6 * Math.abs(b[0] - lane.x));
    const sx = Math.sign(b[0] - lane.x);
    const sy = Math.sign(lane.turn);
    for (let j = 0; j <= 90; j++) {
      const q = (j / 90) * (Math.PI / 2);
      out.push([lane.x + sx * r * (1 - Math.cos(q)), b[1] - sy * r + sy * r * Math.sin(q)]);
    }
  } else {
    const room = Math.abs(b[1] - sb - end[1]);
    const turn = Math.sign(lane.turn) * Math.min(Math.abs(lane.turn), room);
    out.push(...inside(upright([lane.x, b[1] - sb - turn], [b[0], b[1] - sb])));
  }
  return out.filter((p) => p[0] >= 0 && p[0] <= WIN.w && p[1] >= 0 && p[1] <= WIN.h);
}

function cables(seed: number, n: number): World[] {
  const r = random(seed);
  return Array.from({ length: n }, (_, i): World => {
    const a: Point = [r() * WORLD.w, r() * WORLD.h];
    // Spans from a few units to most of the machine, flat ones too.
    const dx = (r() - 0.5) * 2 * 10 ** (r() * 4);
    const dy = (r() < 0.5 ? -1 : 1) * 10 ** (r() * 3);
    const b: Point = [a[0] + dx, a[1] + dy];
    const kind = i % 4;
    if (kind === 0 || kind === 3) {
      const bend: World["bend"] =
        kind === 3
          ? [(r() - 0.5) * 60, (r() - 0.5) * 60, (r() - 0.5) * 60, (r() - 0.5) * 60]
          : undefined;
      return { a, b, lane: null, bend };
    }
    const sideways = kind === 2;
    const x = b[0] + (r() - 0.5) * (sideways ? 4 : 200);
    return { a, b, lane: { x, y: b[1] - dy * r() * 0.5, sideways } };
  });
}

describe("cable geometry", () => {
  it("stays within 0.1 px of the curve at forty zooms, ends and lane included", () => {
    const r = random(11);
    let worst = 0;
    let most = 0;
    for (const world of cables(7, 60)) {
      for (const k of ZOOMS) {
        // Look at an end, at the middle or anywhere along it.
        const s = r() < 0.3 ? Math.round(r()) : r();
        const end: Point = world.lane ? [world.lane.x, world.lane.y] : world.b;
        const look = at(upright(world.a, end), s);
        const path = { ...screen(world, k, look), stub: s < 0.5 ? 9 * k : 0 };
        const points = pathPoints(path, WIN);
        most = Math.max(most, points.length);
        for (const p of truth(path)) worst = Math.max(worst, distance(p, points));
      }
    }
    console.log("worst", worst, "most points", most);
    expect(worst).toBeLessThan(0.1);
    expect(most).toBeLessThan(2 * MOST);
  });

  it("ends on the box edges, within half a pixel of the port, at every zoom", () => {
    for (const world of cables(5, 80)) {
      for (const k of ZOOMS) {
        for (const look of [world.a, world.b]) {
          const eye = eyeOf(WIN.w / 2 - look[0] * k, WIN.h / 2 - look[1] * k, k);
          const exact = (v: number, o: 0 | 1) => (Math.fround(v) - (eye[o] + eye[o + 2])) * k;
          const path = screen(world, k, look);
          const points = pathPoints(path, WIN);
          const end = look === world.a ? points[0].p : points[points.length - 1].p;
          const port = look === world.a ? world.a : world.b;
          expect(Math.abs(end[0] - exact(port[0], 0))).toBeLessThanOrEqual(0.51);
          expect(Math.abs(end[1] - exact(port[1], 1))).toBeLessThanOrEqual(0.51);
          // The same rule as the box's edge: the coordinate along the line is a whole pixel.
          const sideways = look === world.b && world.lane?.sideways;
          const along = end[sideways ? 0 : 1];
          expect(Math.abs(along - Math.round(along))).toBeLessThan(1e-6);
        }
      }
    }
  });

  it("projects in float32 as exactly as in float64, far from the origin and at the deepest zoom", () => {
    const k = 400;
    for (const world of [3.25, 812.4, 19999.7, 65000.1]) {
      for (const off of [-4, -0.01, 0, 2.5, 9]) {
        const x = WIN.w / 2 - (world + off) * k;
        const eye = eyeOf(x, 0, k);
        const got = scr(Math.fround(world), eye[0], eye[2], k);
        expect(Math.abs(got - (Math.fround(world) * k + x))).toBeLessThan(0.02);
      }
    }
  });

  it("snaps widths and node cables without a step", () => {
    for (let h = 10; h < 700; h += 0.5) {
      expect(Math.abs(cableWidth(h + 0.5) - cableWidth(h))).toBeLessThan(0.01);
      expect(cableWidth(h)).toBeGreaterThanOrEqual(1);
    }
    for (let w = 1; w < 6; w += 0.01)
      expect(Math.abs(wholeWidth(w + 0.01) - wholeWidth(w))).toBeLessThan(0.04);
    expect([wholeWidth(1.2), wholeWidth(2.9), wholeWidth(0.4)]).toEqual([1, 3, 0.4]);
  });
});

describe("vertex counts", () => {
  const scene = sceneOf(fixtureFabric("physical7k"));
  const layout = layoutStage(scene, 2.4);
  const bundles = bundlesOf(scene, layout);
  const sets = [
    bundles.core.trunk,
    bundles.core.pair,
    bundles.core.port,
    bundles.local.trunk,
    bundles.local.pair,
    bundles.local.port,
    dropLines(scene, layout),
  ];

  it("hold every line of a set at any zoom", () => {
    const zooms = Array.from({ length: 12 }, (_, i) => 0.2 * 1.8 ** i);
    for (const lines of sets) {
      const extent = extentOf(lines);
      for (const k of zooms) {
        const turn = Math.min(layout.tileH * 0.6 * k, 28);
        const { curve, corner } = segmentsOf(extent, k, turn);
        const drawn = cableVertices(curve, corner, extent.lanes) / 2;
        for (let i = 0; i < lines.n; i += Math.ceil(lines.n / 60)) {
          const d = lines.data.subarray(i * LINE_FLOATS, (i + 1) * LINE_FLOATS);
          const a: Point = [d[4] * k, d[5] * k];
          const b: Point = [d[6] * k, d[7] * k];
          // Looked at from its own end, so the part in sight is the widest.
          const shift = (p: Point): Point => [p[0] - b[0] + WIN.w / 2, p[1] - b[1] + WIN.h / 2];
          let lane: CablePath["lane"] = null;
          if (d[10] > NO_LANE) {
            const at = shift([d[9] * k, d[10] * k]);
            const [, by] = shift(b);
            const high = Math.min(turn, Math.abs(by - at[1])) * Math.sign(by - at[1]);
            lane = { x: at[0], y: at[1], turn: high, sideways: d[13] === SIDE_ENTRY };
          }
          const path = { a: shift(a), b: shift(b), lane, stub: layout.tileH * 0.13 * k };
          const points = pathPoints(path, WIN, curve, corner);
          const full = pathPoints(path, WIN);
          expect(points.length).toBe(full.length);
          expect(points.length).toBeLessThanOrEqual(drawn);
        }
      }
    }
  });

  it("send only the lines in sight when deep in, with strips long enough for each", () => {
    const k = 60;
    for (const lines of sets) {
      const at = Math.floor(lines.n / 3) * LINE_FLOATS;
      // Looking at one line's lower end.
      const [x, y] = [lines.data[at + 6], lines.data[at + 7]];
      const eye = [x - WIN.w / 2 / k, y - WIN.h / 2 / k, 0, 0];
      const into = new Float32Array(lines.data.length);
      const seen = inSight(lines, extentOf(lines), eye, k, WIN, into);
      expect(seen.n).toBeGreaterThan(0);
      expect(seen.n).toBeLessThan(lines.n / 2);
      const { curve, corner } = segmentsOf(seen.extent, k, 28);
      const drawn = cableVertices(curve, corner, seen.extent.lanes) / 2;
      for (let i = 0; i < seen.n; i++) {
        const d = into.subarray(i * LINE_FLOATS, (i + 1) * LINE_FLOATS);
        const p = (wx: number, wy: number): Point => [(wx - eye[0]) * k, (wy - eye[1]) * k];
        const b = p(d[6], d[7]);
        let lane: CablePath["lane"] = null;
        if (d[10] > NO_LANE) {
          const [lx, ly] = p(d[9], d[10]);
          const turn = Math.min(28, Math.abs(b[1] - ly)) * Math.sign(b[1] - ly);
          lane = { x: lx, y: ly, turn, sideways: d[13] === SIDE_ENTRY };
        }
        const path = { a: p(d[4], d[5]), b, lane, stub: layout.tileH * 0.13 * k };
        const short = pathPoints(path, WIN, curve, corner);
        expect(short.length).toBe(pathPoints(path, WIN).length);
        expect(short.length).toBeLessThanOrEqual(drawn);
      }
    }
  });

  it("draw no more vertices than one fixed cut of every curve did, on the whole machine", () => {
    const k = 3440 / layout.bounds.w;
    const before = (lanes: boolean, straight: boolean) =>
      // And the two straight pieces at the ports.
      4 + (lanes ? 2 * (14 + 1 + 8 + 1) : straight ? 6 : 44);
    for (const lines of [bundles.core.trunk, bundles.local.trunk]) {
      const extent = extentOf(lines);
      const { curve, corner } = segmentsOf(extent, k, Math.min(layout.tileH * 0.6 * k, 28));
      const straight = extent.dx === 0 && !extent.lanes;
      expect(cableVertices(curve, corner, extent.lanes)).toBeLessThanOrEqual(
        before(extent.lanes, straight),
      );
    }
  });
});
