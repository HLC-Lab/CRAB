// Grids on the new map: nodes stand by coordinates, so neighbours touch; neighbours and links come
// from the coordinates, wrap included; the pointer picks a plane, a unit or a node by zoom.

import { describe, expect, it } from "vitest";
import type { Fabric } from "@/api/types";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { layoutInputOf } from "@/lib/fabricMapCard";
import {
  cellNodes,
  gridStep,
  layoutGrid,
  neighbours,
  positionText,
  shapeText,
  unitId,
  unitRect,
} from "@/lib/stage/grid";
import { describeTarget } from "@/lib/stage/card";
import { createLit, litOf } from "@/lib/stage/lit";
import { pickStage, worldRect } from "@/lib/stage/pick";
import { stageScene } from "@/lib/stage/use";
import { PATH, SELF } from "@/lib/stage/types";

const host = (i: number) => `node${String(i + 1).padStart(6, "0")}`;

/** A flat cluster declared as a grid: hosts placed row-major, the last axis fastest. */
function gridFabric(dims: number[], wrap: boolean | boolean[] = true): Fabric {
  const n = dims.reduce((p, v) => p * v, 1);
  const at: Record<string, number[]> = {};
  for (let i = 0; i < n; i++) {
    const c: number[] = [];
    let rest = i;
    for (let d = dims.length - 1; d >= 0; d--) {
      c[d] = rest % dims[d];
      rest = Math.floor(rest / dims[d]);
    }
    at[host(i)] = c;
  }
  const hosts = `node[000001-${String(n).padStart(6, "0")}]`;
  return {
    fabric_version: 1,
    source: "flat",
    layout_hint: "torus",
    levels: [{ index: 0, name: "leaf" }],
    groups: [{ id: "all", level: 0, parent: null, hosts, count: n, switch: null }],
    profiles: [],
    hosts,
    unplaced: "",
    notes: [],
    links: [],
    coords: { dims, wrap, at },
    hash: "g",
  } as unknown as Fabric;
}

function scene(dims: number[], wrap?: boolean | boolean[]) {
  const fabric = gridFabric(dims, wrap);
  const index = buildFabricIndex(fabric);
  const built = stageScene(layoutInputOf(fabric, index));
  return { scene: built, layout: layoutGrid(built, 2.4) };
}

/** The distance between two tiles, in tile widths. */
function apart(layout: ReturnType<typeof scene>["layout"], a: number, b: number): number {
  const { x, y } = layout.nodes;
  return Math.max(Math.abs(x[a] - x[b]) / layout.tileW, Math.abs(y[a] - y[b]) / layout.tileH);
}

const names = (s: ReturnType<typeof scene>["scene"], list: { node: number }[]) =>
  list.map((n) => s.hostOf(n.node)).sort();

describe("a ring of 16", () => {
  const { scene: s, layout } = scene([16]);

  it("folds into two rows where every link but the two ends is between touching tiles", () => {
    expect(s.grid?.loop).toBe(true);
    for (let n = 0; n < 16; n++) {
      for (const nb of neighbours(s, n)) expect(apart(layout, n, nb.node)).toBeLessThan(1.5);
    }
  });

  it("links the last node back to the first", () => {
    expect(names(s, neighbours(s, 0))).toEqual([host(1), host(15)]);
    expect(shapeText(s.grid!)).toBe("ring of 16");
  });
});

describe("an 8 by 8 mesh", () => {
  const { scene: s } = scene([8, 8], false);

  it("has no link round the edges", () => {
    expect(neighbours(s, 0)).toHaveLength(2);
    expect(neighbours(s, 0).some((n) => n.round)).toBe(false);
    expect(gridStep(s, 0, 0, -1)).toBeNull();
    expect(shapeText(s.grid!)).toBe("8 × 8 mesh");
  });
});

describe("a 4 by 4 by 4 torus", () => {
  const { scene: s, layout } = scene([4, 4, 4]);

  it("gives every node six neighbours, round the ends too, and one frame a plane", () => {
    for (let n = 0; n < s.nodes.n; n++) expect(neighbours(s, n)).toHaveLength(6);
    expect(layout.islands.n).toBe(4);
    expect(gridStep(s, 0, 0, -1)).not.toBeNull();
  });

  it("lights a node and the nodes one link away, and nothing else", () => {
    const lit = litOf(s, layout, { kind: "node", node: 0 }, createLit(s));
    const counts = [0, 0, 0, 0, 0];
    for (const v of lit.node) counts[v]++;
    expect(counts[SELF]).toBe(1);
    expect(counts[PATH]).toBe(6);
  });

  it("says where a node stands", () => {
    expect(positionText(s.grid!, 0)).toBe("x 0 · y 0 · z 0");
    const card = describeTarget(s, null, null, { kind: "node", node: 0 });
    expect(card.rows).toContainEqual({ label: "neighbours", value: "6" });
    expect(card.rows.map((r) => r.label)).not.toContain("leaf");
  });

  it("picks a whole plane from far out and the node once tiles are big enough", () => {
    const far = { x: 0, y: 0, k: 0.05 };
    const mid = worldRect(layout, s, { kind: "plane", of: 2 })!;
    const at = (v: typeof far) =>
      pickStage(layout, s, v, (mid.x + mid.w / 2) * v.k, (mid.y + mid.h / 2) * v.k, "machine");
    expect(at(far)).toEqual({ kind: "plane", of: 2 });
    expect(at({ x: 0, y: 0, k: 30 / layout.tileW })?.kind).toBe("node");
    expect(cellNodes(s, { kind: "plane", of: 2 })).toHaveLength(16);
  });
});

describe("a 24 by 23 by 24 torus with units of 12", () => {
  const { scene: s, layout } = scene([24, 23, 24, 2, 3, 2]);

  it("places every one of its 158,976 nodes on a tile of its own", () => {
    expect(s.nodes.n).toBe(158976);
    const seen = new Set<string>();
    for (let n = 0; n < s.nodes.n; n += 97) seen.add(`${layout.nodes.x[n]} ${layout.nodes.y[n]}`);
    expect(seen.size).toBe(Math.ceil(s.nodes.n / 97));
  });

  it("draws the inner axes as a block of twelve and picks it from mid zoom", () => {
    expect([s.grid?.unitCols, s.grid?.unitRows]).toEqual([4, 3]);
    const of = unitId(s.grid!, 1, 3, 2);
    expect(cellNodes(s, { kind: "unit", of })).toHaveLength(12);
    const r = unitRect(layout, s.grid!, 1, 3, 2);
    const k = 40 / r.h;
    const hit = pickStage(layout, s, { x: 0, y: 0, k }, (r.x + 1) * k, (r.y + 1) * k, "machine");
    expect(hit).toEqual({ kind: "unit", of });
  });

  it("computes ten neighbours from the coordinates", () => {
    expect(neighbours(s, 5000)).toHaveLength(10);
  });
});
