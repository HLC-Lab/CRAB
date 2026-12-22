// Every link of the scene map ends on a port of what it names, and none runs behind a cell of
// another row. Checked over every fixture the scene draws.

import { describe, expect, it } from "vitest";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { layoutInputOf } from "@/lib/fabricMapCard";
import { litOfHover } from "@/lib/fabricSceneFocus";
import {
  LANE,
  gutterSpan,
  laneBundle,
  linkPieces,
  pieceTone,
  type Cubic,
  type Route,
} from "@/lib/fabricSceneLink";
import { buildSceneBundle, type SceneBundle } from "@/lib/fabricSceneUse";
import { deptFabric, fixtureFabric } from "./sceneHelpers";

const fabrics = [
  ...["cells23", "dept31", "hidden7k", "lab4", "physical7k"].map(
    (name) => [name, fixtureFabric(name)] as const,
  ),
  ["two leaves", deptFabric(8, 2)] as const,
];

const bundles = fabrics.map(([name, fabric]) => {
  const index = buildFabricIndex(fabric);
  return [name, buildSceneBundle(layoutInputOf(fabric, index))!] as const;
});

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const EPS = 0.02;
const on = (x: number, y: number, b: Box) =>
  x >= b.x - EPS && x <= b.x + b.w + EPS && y >= b.y - EPS && y <= b.y + b.h + EPS;

function switchBox({ layout }: SceneBundle, s: number): Box {
  return { x: layout.sw.x[s], y: layout.sw.y[s], w: layout.sw.w[s], h: layout.sw.h[s] };
}

/** Points along a link, without its two ends. */
function samples(pieces: Cubic[]): [number, number][] {
  const out: [number, number][] = [];
  for (const [ax, ay, bx, by, cx, cy, dx, dy] of pieces) {
    for (let s = 1; s < 40; s++) {
      const t = s / 40;
      const u = 1 - t;
      const [a, b, c, d] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
      out.push([a * ax + b * bx + c * cx + d * dx, a * ay + b * by + c * cy + d * dy]);
    }
  }
  return out;
}

interface Link {
  name: string;
  ends: [number, number, number, number];
  lower: Box;
  upper: Box;
  island: number;
  route: Route | null;
}

function linksOf(b: SceneBundle): Link[] {
  const { scene, layout, geo } = b;
  const out: Link[] = [];
  const c = layout.cables;
  for (let i = 0; i < scene.cables.n; i++)
    out.push({
      name: `cable ${i}`,
      ends: [c.x1[i], c.y1[i], c.x2[i], c.y2[i]],
      lower: switchBox(b, scene.cables.a[i]),
      upper: switchBox(b, scene.cables.b[i]),
      island: scene.cables.island[i],
      route: layout.cableRoute[i],
    });
  const p = geo.pair;
  for (let i = 0; i < scene.pairs.n; i++)
    out.push({
      name: `pair ${i}`,
      ends: [p.x1[i], p.y1[i], p.x2[i], p.y2[i]],
      lower: switchBox(b, scene.pairs.a[i]),
      upper: switchBox(b, scene.pairs.b[i]),
      island: scene.pairs.island[i],
      route: p.route[i],
    });
  for (const r of layout.ribbons) {
    const frame = layout.frames.find((f) => f.island === r.island)!;
    // With one top switch there is no box round it: the switch itself is the end.
    const core = layout.coreBoxes.find((box) => box.group === r.group);
    out.push({
      name: `ribbon ${r.island}-${r.group}`,
      ends: [r.x1, r.y1, r.x2, r.y2],
      lower: frame,
      upper: core ?? switchBox(b, scene.coreIds[0]),
      island: r.island,
      route: r.route,
    });
  }
  return out;
}

describe.each(bundles)("the links of %s", (_name, bundle) => {
  it("start and end on what they name", () => {
    const off = linksOf(bundle).filter(
      (l) => !on(l.ends[0], l.ends[1], l.lower) || !on(l.ends[2], l.ends[3], l.upper),
    );
    expect(off.map((l) => l.name)).toEqual([]);
  });

  it("never run behind another cell", () => {
    const frames = bundle.layout.frames;
    const behind = linksOf(bundle).filter((l) =>
      samples(linkPieces(...l.ends, l.route)).some(([x, y]) =>
        frames.some((f) => f.island !== l.island && on(x, y, f)),
      ),
    );
    expect(behind.map((l) => l.name)).toEqual([]);
  });
});

describe("the gutter of a row", () => {
  const above: [number, number][] = [
    [0, 100],
    [130, 230],
  ];

  it("is in the gap nearest to the cell, else beside the row", () => {
    expect(gutterSpan(above, 90, 30)).toEqual([100, 130]);
    expect(gutterSpan(above, -40, 30)).toEqual([-30, 0]);
    expect(gutterSpan(above, 300, 30)).toEqual([230, 260]);
  });

  const bundle = (level: number, deepest: number, centre = 180) =>
    laneBundle({ span: [100, 130], centre, top: 500, high: 100, level, deepest, n: 5 });

  it("gives each link a lane of its own, a constant step apart", () => {
    const lanes = bundle(1, 1);
    const step = (v: number[]) => v.slice(1).map((x, i) => +(x - v[i]).toFixed(3));
    const gap = step(lanes.map((l) => l.route.x))[0];
    expect(gap).toBeGreaterThan(0);
    expect(gap).toBeLessThanOrEqual(LANE);
    expect(step(lanes.map((l) => l.route.x))).toEqual([gap, gap, gap, gap]);
    expect(step(lanes.map((l) => l.port))).toEqual([gap, gap, gap, gap]);
    expect(lanes.every((l) => l.route.x > 100 && l.route.x < 130)).toBe(true);
  });

  it("nests the corners: the outer lane runs lowest, in either direction", () => {
    for (const centre of [180, 40]) {
      const lanes = bundle(1, 1, centre);
      const outer = centre > 115 ? lanes : [...lanes].reverse();
      const runs = outer.map((l) => l.route.run);
      expect(runs).toEqual([...runs].sort((a, b) => b - a));
      // Concentric: the centre of each turn is the same for every lane.
      const d = centre > 115 ? -1 : 1;
      const into = lanes.map((l) => +(l.port + d * l.route.turn).toFixed(3));
      expect(new Set(into).size).toBe(1);
      expect(new Set(lanes.map((l) => l.route.run + l.route.turn)).size).toBe(1);
    }
  });

  it("keeps the lanes of two rows apart, the upper one nearer to its cell", () => {
    const upper = bundle(1, 2).map((l) => l.route.x);
    const lower = bundle(2, 2).map((l) => l.route.x);
    expect(Math.max(...lower)).toBeLessThan(Math.min(...upper));
  });

  it("is quiet along the lane and ends at full strength", () => {
    const [{ port, route }] = bundle(1, 1);
    const pieces = linkPieces(port, 500, 300, 0, route);
    const tones = pieces.map((_, i) => pieceTone(i, pieces.length));
    expect(pieceTone(0, 1)).toBe(0);
    expect(tones.slice(0, -1).every((t) => t > 0)).toBe(true);
    expect(tones[tones.length - 1]).toBeLessThan(0);
    // One unbroken path from the port to the core.
    pieces.slice(1).forEach((p, i) => {
      expect([p[0], p[1]]).toEqual([pieces[i][6], pieces[i][7]]);
    });
    expect([pieces[0][0], pieces[0][1]]).toEqual([port, 500]);
    expect([pieces[pieces.length - 1][6], pieces[pieces.length - 1][7]]).toEqual([300, 0]);
  });
});

describe("what a hover on a group lights", () => {
  const fabric = fixtureFabric("cells23");
  const index = buildFabricIndex(fabric);
  const b = buildSceneBundle(layoutInputOf(fabric, index))!;
  const island = b.scene.islands[0];
  const leaf = b.scene.leaves[island.leaves[0]];
  const hover = (target: Parameters<typeof litOfHover>[3]) =>
    litOfHover(b.scene, b.geo, index, target);
  const count = (a: Uint8Array) => a.reduce((n, v) => n + v, 0);

  it("is the uplinks of a leaf block, nothing inside it", () => {
    const lit = hover({ kind: "leaf", group: leaf.group });
    expect(count(lit.cable)).toBe(b.scene.switches.up[leaf.switchId]);
    expect([count(lit.node), count(lit.lane)]).toEqual([0, 0]);
  });

  it("is the uplinks of an island's spines", () => {
    const lit = hover({ kind: "group", group: island.group });
    const up = island.spines.reduce((n, s) => n + b.scene.switches.up[s], 0);
    expect(count(lit.cable)).toBe(up);
    expect(count(lit.node)).toBe(0);
  });
});
