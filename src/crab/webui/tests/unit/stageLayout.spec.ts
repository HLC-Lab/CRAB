/**
 * `layoutStage`: the plain geometry of the merged map. Whatever the machine, nothing overlaps, every
 * cable ends on the edge it belongs to, and the trunks count what their cables are.
 */
import { describe, expect, it } from "vitest";
import {
  CABLE_LEAF_SPINE,
  FORM_BOX,
  FORM_BUS,
  TIER_CORE,
  buildScene,
  hasBoxCore,
  type Scene,
} from "@/lib/fabricSceneModel";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { layoutStage } from "@/lib/stage/layout";
import { bestOf, huge50kFabric } from "./scaleHelpers";
import { fixtureFabric, sceneOf } from "./sceneHelpers";
import {
  ASPECT,
  allCases,
  boxesOf,
  dept31,
  overlaps,
  physical,
  physicalBoxes,
  type Case,
} from "./stageHelpers";

const cases = allCases();
const near = (a: number, b: number) => Math.abs(a - b) < 0.02;

/** Every number of the layout that must be one. */
function nanCount({ layout }: Case): number {
  const arrays: Float32Array[] = [
    layout.nodes.x,
    layout.nodes.y,
    ...[layout.switches, layout.leaves, layout.islands, layout.cores, layout.blocks].flatMap(
      (r) => [r.x, r.y, r.w, r.h],
    ),
    ...Object.values(layout.cables.lower),
    ...Object.values(layout.cables.upper),
    ...Object.values(layout.drops),
  ];
  return arrays.reduce((s, a) => s + a.reduce((t, v) => t + (Number.isFinite(v) ? 0 : 1), 0), 0);
}

function tiles({ scene, layout }: Case) {
  return Array.from({ length: scene.nodes.n }, (_, n) => ({
    x: layout.nodes.x[n],
    y: layout.nodes.y[n],
    w: layout.tileW,
    h: layout.tileH,
  }));
}

describe.each(cases)("$name", (c) => {
  const { scene, layout } = c;

  it("has a number for everything", () => {
    expect(nanCount(c)).toBe(0);
    expect(layout.bounds.w).toBeGreaterThan(0);
    expect(layout.bounds.h).toBeGreaterThan(0);
  });

  it("overlaps no tile, switch, leaf, island or block", () => {
    expect(overlaps(tiles(c))).toBe(0);
    expect(overlaps(boxesOf(layout.switches))).toBe(0);
    expect(overlaps(boxesOf(layout.leaves))).toBe(0);
    expect(overlaps(boxesOf(layout.islands))).toBe(0);
    expect(overlaps(boxesOf(layout.blocks))).toBe(0);
    expect(overlaps(boxesOf(layout.cores))).toBe(0);
  });

  it("keeps tiles inside their leaf, leaves and switches inside their island", () => {
    const { leaves, islands, switches } = layout;
    let out = 0;
    for (const leaf of scene.leaves) {
      const i = leaf.index;
      for (let n = leaf.nodeStart; n < leaf.nodeEnd; n++) {
        const x = layout.nodes.x[n];
        const y = layout.nodes.y[n];
        if (x < leaves.x[i] || x + layout.tileW > leaves.x[i] + leaves.w[i] + 1e-3) out += 1;
        if (y < leaves.y[i] || y + layout.tileH > leaves.y[i] + leaves.h[i] + 1e-3) out += 1;
      }
      const isl = leaf.island;
      if (leaves.x[i] < islands.x[isl] - 1e-3) out += 1;
      if (leaves.x[i] + leaves.w[i] > islands.x[isl] + islands.w[isl] + 1e-3) out += 1;
      const s = leaf.switchId;
      if (s >= 0 && (switches.x[s] < leaves.x[i] - 1e-3 || switches.y[s] < leaves.y[i] - 1e-3))
        out += 1;
    }
    expect(out).toBe(0);
    const b = layout.bounds;
    for (const r of [...boxesOf(layout.islands), ...boxesOf(layout.cores)]) {
      expect(r.x).toBeGreaterThanOrEqual(b.x - 1e-2);
      expect(r.x + r.w).toBeLessThanOrEqual(b.x + b.w + 1e-2);
      expect(r.y + r.h).toBeLessThanOrEqual(b.y + b.h + 1e-2);
    }
  });

  it("counts every trunk's cables", () => {
    const sum = new Int32Array(layout.trunks.length);
    let inside = 0;
    for (let i = 0; i < scene.cables.n; i++) {
      const t = layout.cables.trunk[i];
      if (t < 0) inside += scene.cables.kind[i] === CABLE_LEAF_SPINE ? 0 : 1;
      else sum[t] += 1;
    }
    expect(inside).toBe(0);
    expect(layout.trunks.map((t) => t.count)).toEqual(Array.from(sum));
  });

  it("ends every cable on an edge, in all three positions", () => {
    expect(badEnds(c)).toBe(0);
  });

  it("starts every node cable on its leaf switch and ends it on its tile", () => {
    const { drops, switches, nodes } = layout;
    let bad = 0;
    for (let k = 0; k < scene.nodeCables.n; k++) {
      const s = scene.nodeCables.sw[k];
      const n = scene.nodeCables.node[k];
      if (drops.portX[k] < switches.x[s] || drops.portX[k] > switches.x[s] + switches.w[s]) bad++;
      // Upside down, the cable leaves the switch's top.
      const turned = layout.flipped[scene.leaves[scene.nodes.leaf[n]].island] === 1;
      if (!near(drops.portY[k], switches.y[s] + (turned ? 0 : switches.h[s]))) bad++;
      if (!near(drops.tileX[k], nodes.x[n]) || !near(drops.tileY[k], nodes.y[n] + layout.tileH / 2))
        bad++;
      if (drops.laneX[k] >= drops.tileX[k]) bad++;
    }
    expect(bad).toBe(0);
  });
});

it("orders a leaf's ports by column, so no two node cables cross", () => {
  for (const c of cases) {
    const { drops } = c.layout;
    const bySwitch = new Map<number, number[]>();
    c.scene.nodeCables.sw.forEach((s, k) => {
      const list = bySwitch.get(s);
      if (list) list.push(k);
      else bySwitch.set(s, [k]);
    });
    let crossed = 0;
    for (const leaf of c.scene.leaves) {
      const own = bySwitch.get(leaf.switchId);
      if (own === undefined || leaf.blocks.length > 0) continue;
      own.sort((a, b) => drops.portX[a] - drops.portX[b]);
      for (let i = 1; i < own.length; i++) {
        if (drops.laneX[own[i]] < drops.laneX[own[i - 1]] - 0.01) crossed += 1;
      }
      // A card a port: only the two nodes of a tray, on one lane, share one.
      const ports = new Set(own.map((k) => drops.portX[k])).size;
      if (new Set(own.map((k) => `${drops.portX[k]} ${drops.laneX[k]}`)).size !== ports)
        crossed += 1;
    }
    expect(crossed, c.name).toBe(0);
  }
});

/** The ends of the cables that are not where the contract puts them. */
function badEnds({ scene, layout }: Case): number {
  const { cables, switches } = layout;
  const { a, b, kind, island, group } = scene.cables;
  let bad = 0;
  const onTop = (x: number, y: number, s: number) =>
    near(y, switches.y[s]) &&
    x >= switches.x[s] - 0.02 &&
    x <= switches.x[s] + switches.w[s] + 0.02;
  const onFoot = (x: number, y: number, s: number) =>
    near(y, switches.y[s] + switches.h[s]) &&
    x >= switches.x[s] - 0.02 &&
    x <= switches.x[s] + switches.w[s] + 0.02;
  const isRail = (s: number) => near(switches.w[s], layout.bounds.w);
  const boxed = hasBoxCore(scene);
  for (let c = 0; c < scene.cables.n; c++) {
    // In an island drawn upside down a cable leaves from the foot and arrives from below.
    const turned = layout.flipped[island[c]] === 1;
    const [from, to] = turned ? [onFoot, onTop] : [onTop, onFoot];
    for (const [x, y] of [
      [cables.lower.pairX[c], cables.lower.pairY[c]],
      [cables.lower.portX[c], cables.lower.portY[c]],
    ])
      if (!from(x, y, a[c])) bad++;
    for (const [x, y] of [
      [cables.upper.pairX[c], cables.upper.pairY[c]],
      [cables.upper.portX[c], cables.upper.portY[c]],
    ])
      // A core rail takes its cable in its middle, and so does a joint over the groups.
      if (
        !((isRail(b[c]) && scene.switches.form[b[c]] === FORM_BOX) ||
        (kind[c] !== CABLE_LEAF_SPINE && !boxed && scene.switches.form[b[c]] === FORM_BUS)
          ? near(y, switches.y[b[c]] + switches.h[b[c]] / 2)
          : to(x, y, b[c]))
      )
        bad++;
    // The trunk: on the lower switches' top line, and on the bar (or rail group) above.
    const i = island[c];
    const x0 = layout.islands.x[i];
    const x1 = x0 + layout.islands.w[i];
    const tx = cables.lower.trunkX[c];
    const leaves = switches.y[a[c]] + (turned ? switches.h[a[c]] : 0);
    if (!near(cables.lower.trunkY[c], leaves) || tx < x0 || tx > x1) bad++;
    const ux = cables.upper.trunkX[c];
    const uy = cables.upper.trunkY[c];
    const on = layout.bars.filter(
      (bar) =>
        (near(bar.y, uy) || near(bar.y + bar.h, uy)) &&
        ux >= bar.x - 0.02 &&
        ux <= bar.x + bar.w + 0.02 &&
        bar.kind === "spine",
    );
    if (kind[c] === CABLE_LEAF_SPINE) {
      if (on.length !== 1 || on[0].of !== i) bad++;
    } else if (scene.switches.form[scene.coreIds[0]] !== FORM_BOX) {
      // The mesh bar is met on its near edge, a joint on its one line through the middle.
      const joint = scene.switches.form[b[c]] === FORM_BUS;
      if (joint ? !near(uy, switches.y[b[c]] + switches.h[b[c]] / 2) : !to(ux, uy, b[c])) bad++;
    } else {
      const g = group[c];
      const coreBar = layout.bars.find((bar) => bar.kind === "core" && bar.of === g);
      const rails = near(switches.w[scene.coreIds[0]], layout.bounds.w);
      const lowest = switches.y[scene.coreIds[(g + 1) * scene.coreWidth - 1]];
      const lowestFoot = lowest + switches.h[scene.coreIds[g * scene.coreWidth]];
      if (rails ? !near(uy, lowestFoot) : !coreBar || !near(uy, coreBar.y)) bad++;
    }
  }
  return bad;
}

describe("the documented machine with rails", () => {
  const { scene, layout } = physical();
  const { cables, switches } = layout;

  it("draws every core switch as a rail across the whole width", () => {
    let rails = 0;
    for (let s = 0; s < scene.switches.n; s++) {
      if (scene.switches.tier[s] !== TIER_CORE) continue;
      expect(switches.x[s]).toBe(layout.bounds.x);
      expect(switches.w[s]).toBeCloseTo(layout.bounds.w, 1);
      rails += 1;
    }
    expect(rails).toBe(45);
  });

  it("stacks the groups with the first nearest the islands, in at most a quarter of the stage", () => {
    const { y, h } = layout.cores;
    for (let g = 1; g < layout.cores.n; g++) expect(y[g]).toBeLessThan(y[g - 1]);
    const band = Math.max(...Array.from(y, (v, g) => v + h[g])) - layout.bounds.y;
    expect(band / layout.bounds.h).toBeLessThanOrEqual(0.25);
    expect(layout.bounds.h).toBeGreaterThan(layout.bounds.w / (ASPECT * 1.5));
  });

  it("runs every core cable straight up, with the same x at both ends", () => {
    let crooked = 0;
    for (let c = 0; c < scene.cables.n; c++) {
      if (scene.cables.group[c] < 0) continue;
      for (const at of ["trunkX", "pairX", "portX"] as const) {
        if (cables.lower[at][c] !== cables.upper[at][c]) crooked += 1;
      }
    }
    expect(crooked).toBe(0);
  });

  it("keeps the islands in one row, no cable over another island", () => {
    const { y } = layout.islands;
    expect(new Set(y).size).toBe(1);
    for (let c = 0; c < scene.cables.n; c++) {
      const i = scene.cables.island[c];
      const x0 = layout.islands.x[i];
      for (const at of ["trunkX", "pairX", "portX"] as const) {
        expect(cables.lower[at][c]).toBeGreaterThanOrEqual(x0);
        expect(cables.lower[at][c]).toBeLessThanOrEqual(x0 + layout.islands.w[i]);
      }
    }
  });

  it("gives the lower rows of an island a lane, and only them", () => {
    const { laneTrunkX, lanePortX, laneY } = cables;
    let lanes = 0;
    for (let c = 0; c < scene.cables.n; c++) {
      const set = [laneTrunkX[c], lanePortX[c], laneY[c]].map((v) => !Number.isNaN(v));
      expect(set[0]).toBe(set[1]);
      expect(set[0]).toBe(set[2]);
      if (set[0]) lanes += 1;
      if (set[0]) expect(scene.cables.kind[c]).toBe(CABLE_LEAF_SPINE);
    }
    // Every CPU island has leaves in rows under the first.
    expect(lanes).toBeGreaterThan(1000);
  });

  it("is one bar a row of spines and the bars under boxed core groups only", () => {
    expect(layout.bars.filter((b) => b.kind === "spine").length).toBe(10);
    expect(layout.bars.filter((b) => b.kind === "core").length).toBe(0);
    expect(physicalBoxes().layout.bars.filter((b) => b.kind === "core").length).toBe(5);
  });

  it("keeps the two nodes of a tray side by side", () => {
    const leaf = scene.leaves[0];
    const gap = (n: number) => layout.nodes.x[n + 1] - (layout.nodes.x[n] + layout.tileW);
    expect(layout.nodes.y[leaf.nodeStart]).toBe(layout.nodes.y[leaf.nodeStart + 1]);
    expect(gap(leaf.nodeStart)).toBeLessThan(gap(leaf.nodeStart + 1));
  });

  it("shapes the lone leaf like the full leaves with its kind of tray", () => {
    const lone = scene.leaves[scene.leaves.length - 1];
    const width = (li: number) => {
      const l = scene.leaves[li];
      let lo = Infinity;
      let hi = -Infinity;
      for (let n = l.nodeStart; n < l.nodeEnd; n++) {
        lo = Math.min(lo, layout.nodes.x[n]);
        hi = Math.max(hi, layout.nodes.x[n]);
      }
      return hi - lo;
    };
    // No preset kind, so no trays: it reads like a GPU leaf (leaf 91 of the machine).
    expect(width(lone.index)).toBeCloseTo(width(90), 3);
    expect(layout.islands.h[lone.island]).toBeLessThan(layout.islands.h[0]);
  });
});

describe("a small cluster", () => {
  const { scene, layout } = dept31();

  it("is one switch over its hardware blocks, side by side", () => {
    expect(scene.switches.n).toBe(1);
    expect(layout.cores.n).toBe(0);
    expect(layout.blocks.n).toBe(5);
    expect(new Set(layout.blocks.y).size).toBe(1);
    expect(layout.switches.y[0] + layout.switches.h[0]).toBeLessThan(layout.blocks.y[0]);
    expect(layout.switches.w[0]).toBeGreaterThan(layout.blocks.x[4] - layout.blocks.x[0]);
  });

  it("fills a block column by column, in host order", () => {
    const block = scene.leaves[0].blocks[0];
    expect(layout.nodes.x[block.nodeStart]).toBe(layout.nodes.x[block.nodeStart + 1]);
    expect(layout.nodes.y[block.nodeStart]).toBeLessThan(layout.nodes.y[block.nodeStart + 1]);
  });

  it("fits its tiles for cards", () => {
    expect(layout.fitTilePx).toBeGreaterThan(150);
  });
});

it("lays out 50 000 nodes in under 150 ms", () => {
  const fabric = huge50kFabric();
  const scene: Scene = buildScene(fabric, buildFabricIndex(fabric));
  expect(bestOf(5, () => layoutStage(scene, ASPECT))).toBeLessThan(150);
});

describe.each([2.4, 2.5, 2.8])("the documented machine at aspect %s", (aspect) => {
  const scene = sceneOf(fixtureFabric("physical7k"));
  const layout = layoutStage(scene, aspect);

  /** Node columns and rows of a leaf, read from where its tiles stand. */
  const shape = (li: number) => {
    const l = scene.leaves[li];
    const of = (a: Float32Array) => new Set(a.slice(l.nodeStart, l.nodeEnd)).size;
    return [of(layout.nodes.x), of(layout.nodes.y)];
  };

  it("draws CPU leaves as 6 x 12 and GPU leaves as 4 x 4", () => {
    expect(shape(0)).toEqual([6, 12]);
    expect(shape(90)).toEqual([4, 4]);
  });
});

it("puts every switch cable on a port of its own, at both ends", () => {
  for (const c of cases) {
    const { lower, upper } = c.layout.cables;
    const { a, b, group, n } = c.scene.cables;
    // A rail takes each cable where it comes up: its ports are the spines'.
    const rails =
      c.scene.coreIds.length > 0 &&
      near(c.layout.switches.w[c.scene.coreIds[0]], c.layout.bounds.w);
    const ports = new Set<string>();
    let want = 0;
    for (let k = 0; k < n; k++) {
      ports.add(`a${a[k]}:${lower.portX[k].toFixed(3)}`);
      want += 1;
      if (rails && group[k] >= 0) continue;
      ports.add(`b${b[k]}:${upper.portX[k].toFixed(3)}`);
      want += 1;
    }
    expect(ports.size, c.name).toBe(want);
  }
});
