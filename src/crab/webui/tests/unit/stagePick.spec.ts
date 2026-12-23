/**
 * The picker: arithmetic on the layout's grids. Inside an island or a core group every point is
 * something, whatever the tier, and a tile's own points are its node.
 */
import { describe, expect, it } from "vitest";
import { pickStage, rectNodes, targetRect, tierOf, type StageTarget } from "@/lib/stage/pick";
import type { StageView } from "@/lib/stage/gl/types";
import type { Tier } from "@/lib/stage/types";
import { TIER_CORE } from "@/lib/fabricSceneModel";
import { bestOf } from "./scaleHelpers";
import { allCases, dept31, physical, physicalBoxes, random, type Case } from "./stageHelpers";

/** World units are the css px: points can be given in world coordinates. */
const flat: StageView = { x: 0, y: 0, k: 1 };
const TIERS: Tier[] = ["machine", "island", "node", "part"];

const pick = (c: Case, x: number, y: number, tier: Tier, deep = false): StageTarget | null =>
  pickStage(c.layout, c.scene, flat, x, y, tier, { deep });

/** The points of the islands and core groups that answer with nothing. */
function holes(c: Case, tier: Tier, n = 4000): number {
  const rand = random(7);
  const { islands, cores } = c.layout;
  const boxes = [
    ...Array.from({ length: islands.n }, (_, i) => [islands, i] as const),
    ...Array.from({ length: cores.n }, (_, i) => [cores, i] as const),
  ];
  let bad = 0;
  for (let p = 0; p < n; p++) {
    const [r, i] = boxes[Math.floor(rand() * boxes.length)];
    const x = r.x[i] + rand() * r.w[i] * 0.999;
    const y = r.y[i] + rand() * r.h[i] * 0.999;
    if (pick(c, x, y, tier) === null) bad += 1;
  }
  return bad;
}

describe.each(allCases())("$name", (c) => {
  it("leaves no hole in an island or a core group, at any tier", () => {
    for (const tier of TIERS) expect(holes(c, tier, 1000)).toBe(0);
  });

  it("finds every node at the middle of its tile", () => {
    const { layout, scene } = c;
    const step = Math.max(1, Math.floor(scene.nodes.n / 3000));
    let bad = 0;
    for (let n = 0; n < scene.nodes.n; n += step) {
      const t = pick(
        c,
        layout.nodes.x[n] + layout.tileW / 2,
        layout.nodes.y[n] + layout.tileH / 2,
        "node",
      );
      if (t?.kind !== "node" || t.node !== scene.nodes.host[n]) bad += 1;
    }
    expect(bad).toBe(0);
  });
});

describe("the documented machine", () => {
  const c = physical();
  const { scene, layout } = c;
  const centre = (r: typeof layout.switches, i: number) => ({
    x: r.x[i] + r.w[i] / 2,
    y: r.y[i] + r.h[i] / 2,
  });

  it("picks islands and core groups from far out", () => {
    const island = centre(layout.islands, 3);
    expect(pick(c, island.x, island.y, "machine")).toEqual({
      kind: "group",
      group: scene.islands[3].group,
    });
    const core = centre(layout.cores, 2);
    expect(pick(c, core.x, core.y, "machine")).toEqual({ kind: "cores", of: 2 });
    const lone = centre(layout.islands, scene.islands.length - 1);
    expect(pick(c, lone.x, lone.y, "machine")?.kind).toBe("leaf");
  });

  it("picks switches and leaves inside an island", () => {
    let bad = 0;
    for (let s = 0; s < scene.switches.n; s++) {
      const at = centre(layout.switches, s);
      const t = pick(c, at.x, at.y, "island");
      const leaf = scene.leaves.find((l) => l.switchId === s);
      if (leaf !== undefined) {
        if (t?.kind !== "leaf" || t.group !== leaf.group) bad += 1;
      } else if (t?.kind !== "switch" || t.sw !== s) bad += 1;
    }
    expect(bad).toBe(0);
  });

  it("answers for a rail anywhere along its lane", () => {
    const rail = scene.coreIds[13];
    const y = layout.switches.y[rail] + layout.switches.h[rail] / 2;
    for (const x of [1, layout.bounds.w / 3, layout.bounds.w - 1]) {
      expect(pick(c, x, y, "island")).toEqual({ kind: "switch", sw: rail });
      expect(pick(c, x, y, "part")).toEqual({ kind: "switch", sw: rail });
    }
    // The space over a rail belongs to it: between two rails there is nothing else.
    expect(pick(c, 5, layout.switches.y[rail] - 0.1, "node")?.kind).toBe("switch");
  });

  it("picks boxed core switches by their place in the group", () => {
    const boxes = physicalBoxes();
    let bad = 0;
    for (let s = 0; s < boxes.scene.switches.n; s++) {
      if (boxes.scene.switches.tier[s] !== TIER_CORE) continue;
      const r = boxes.layout.switches;
      const t = pick(boxes, r.x[s] + r.w[s] / 2, r.y[s] + r.h[s] / 2, "node");
      if (t?.kind !== "switch" || t.sw !== s) bad += 1;
    }
    expect(bad).toBe(0);
  });

  it("gives the gap between two tiles to one of them", () => {
    const leaf = scene.leaves[0];
    const y = layout.nodes.y[leaf.nodeStart] + 1;
    const left = layout.nodes.x[leaf.nodeStart] + layout.tileW;
    const right = layout.nodes.x[leaf.nodeStart + 1];
    for (const x of [left + 0.1, (left + right) / 2, right - 0.1]) {
      expect(pick(c, x, y, "node")?.kind).toBe("node");
    }
  });

  it("goes deeper with a held key than the zoom does", () => {
    const n = 100;
    const x = layout.nodes.x[n] + 1;
    const y = layout.nodes.y[n] + 1;
    expect(pick(c, x, y, "machine")?.kind).toBe("group");
    expect(pick(c, x, y, "machine", true)).toEqual({ kind: "node", node: scene.nodes.host[n] });
  });

  it("answers nothing outside the map", () => {
    expect(pick(c, -5, 5, "node")).toBeNull();
    expect(pick(c, 5, layout.bounds.h + 5, "node")).toBeNull();
  });

  it("frames a target in css px", () => {
    const view = { x: 10, y: 20, k: 2 };
    const t = { kind: "switch", sw: scene.islands[0].spines[0] } as const;
    const r = targetRect(layout, scene, view, t)!;
    expect(r.x).toBeCloseTo(layout.switches.x[t.sw] * 2 + 10, 3);
    expect(r.w).toBeCloseTo(layout.switches.w[t.sw] * 2, 3);
    expect(targetRect(layout, scene, view, { kind: "cores", of: 0 })).not.toBeNull();
    const node = targetRect(layout, scene, view, { kind: "node", node: scene.nodes.host[0] })!;
    expect(node.w).toBeCloseTo(layout.tileW * 2, 3);
  });

  it("boxes the nodes a rectangle meets, drawn either way round", () => {
    const leaf = scene.leaves[4];
    const last = leaf.nodeEnd - 1;
    const box = {
      x: layout.nodes.x[leaf.nodeStart] + 1,
      y: layout.nodes.y[leaf.nodeStart] + 1,
      w: layout.nodes.x[last] - layout.nodes.x[leaf.nodeStart],
      h: layout.nodes.y[last] - layout.nodes.y[leaf.nodeStart],
    };
    const hosts = Array.from(scene.nodes.host.slice(leaf.nodeStart, leaf.nodeEnd)).sort(
      (a, b) => a - b,
    );
    expect(rectNodes(layout, scene, box)).toEqual(hosts);
    const reversed = { x: box.x + box.w, y: box.y + box.h, w: -box.w, h: -box.h };
    expect(rectNodes(layout, scene, reversed)).toEqual(hosts);
  });
});

describe("a small cluster", () => {
  const c = dept31();

  it("picks the switch over the blocks and the nodes in them", () => {
    const sw = c.layout.switches;
    expect(pick(c, sw.x[0] + 3, sw.y[0] + 1, "node")).toEqual({
      kind: "leaf",
      group: c.scene.leaves[0].group,
    });
    // Between two hardware blocks a node still answers, level with the tiles.
    const [a, b] = c.scene.leaves[0].blocks;
    const gap =
      (c.layout.nodes.x[a.nodeStart] + c.layout.tileW + c.layout.nodes.x[b.nodeStart]) / 2;
    expect(pick(c, gap, c.layout.nodes.y[b.nodeStart] + 1, "node")?.kind).toBe("node");
  });
});

describe("tiers", () => {
  it("climbs with the tile's width on screen", () => {
    expect(tierOf(10)).toBe("machine");
    expect(tierOf(40)).toBe("island");
    expect(tierOf(150)).toBe("node");
    expect(tierOf(500)).toBe("part");
  });

  it("holds the tier it has a little past the limit", () => {
    expect(tierOf(21.5, "machine")).toBe("machine");
    expect(tierOf(22, "machine")).toBe("island");
    expect(tierOf(20.5, "island")).toBe("island");
    expect(tierOf(20, "island")).toBe("machine");
    expect(tierOf(900, "machine")).toBe("part");
  });
});

it("picks among 50 000 nodes in under 5 microseconds", () => {
  const c = allCases().find((x) => x.name === "made-up 50k")!;
  const rand = random(3);
  const points = Array.from({ length: 20000 }, () => [
    rand() * c.layout.bounds.w,
    rand() * c.layout.bounds.h,
    Math.floor(rand() * 4),
  ]);
  const ms = bestOf(5, () => {
    for (const [x, y, t] of points) pickStage(c.layout, c.scene, flat, x, y, TIERS[t]);
  });
  expect((ms * 1000) / points.length).toBeLessThan(5);
});
