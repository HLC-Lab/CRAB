// Trees deeper than core, islands and leaves: nested frames, one pick step per level, the way up lit
// to the top, and frames only where the wiring is not known.

import { describe, expect, it } from "vitest";
import type { Fabric } from "@/api/types";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { layoutInputOf } from "@/lib/fabricMapCard";
import { createLit, litOf } from "@/lib/stage/lit";
import { layoutStage } from "@/lib/stage/layout";
import { pickStage, worldRect } from "@/lib/stage/pick";
import { stageScene } from "@/lib/stage/use";
import { PATH } from "@/lib/stage/types";

/** A list is a group of those children, a number a leaf of that many nodes. */
type Spec = number | Spec[];

function treeFabric(spec: Spec, hint = "tree"): Fabric {
  const groups: Record<string, unknown>[] = [];
  let host = 0;
  let serial = 0;
  const name = (a: number, b: number) =>
    `node[${String(a).padStart(6, "0")}-${String(b).padStart(6, "0")}]`;
  const walk = (node: Spec, parent: string | null): number => {
    const id = `sw${String(++serial).padStart(3, "0")}`;
    const g: Record<string, unknown> = { id, parent, level: 0, switch: null };
    groups.push(g);
    const from = host;
    if (typeof node === "number") {
      host += node;
      g.switch = true;
    } else g.level = 1 + Math.max(...node.map((k) => walk(k, id)));
    g.hosts = name(from + 1, host);
    g.count = host - from;
    return g.level as number;
  };
  const top = walk(spec, null);
  const end = (set: string, level: number | null) => ({ set, level });
  const join = (from: unknown, to: unknown, level: number) => ({
    from,
    to,
    scope: "in",
    level,
    pattern: "every",
    links: null,
    total: null,
    gbps: null,
    net: "fabric",
    source: "scheduler",
    kind: null,
  });
  const joins = [join(end("nodes", null), end("switches", 0), 0)];
  for (let l = 1; l <= top; l++) {
    for (let m = 0; m < l; m++) joins.push(join(end("switches", m), end("switches", l), l));
  }
  return {
    fabric_version: 1,
    source: "slurm-topology",
    layout_hint: hint,
    levels: Array.from({ length: top + 1 }, (_, i) => ({ index: i, name: `level${i}` })),
    groups,
    joins,
    profiles: [],
    hosts: name(1, host),
    unplaced: "",
    notes: [],
    links: [],
    coords: null,
    hash: "t",
  } as unknown as Fabric;
}

function built(spec: Spec, hint?: string) {
  const fabric = treeFabric(spec, hint);
  const scene = stageScene(layoutInputOf(fabric, buildFabricIndex(fabric)));
  return { scene, layout: layoutStage(scene, 2.4) };
}

const times = (n: number, spec: Spec): Spec[] => Array.from({ length: n }, () => spec);
const inside = (a: { x: number; y: number; w: number; h: number }, b: typeof a) =>
  a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w + 0.5 && a.y + a.h <= b.y + b.h + 0.5;

describe("a four level tree", () => {
  const { scene, layout } = built(times(3, times(4, times(6, 16))));

  it("frames each group above the cells, the cells inside", () => {
    expect([scene.frames.length, scene.islands.length]).toEqual([3, 12]);
    const frame = worldRect(layout, scene, { kind: "group", group: scene.frames[0].group })!;
    const cell = worldRect(layout, scene, { kind: "group", group: scene.islands[0].group })!;
    expect(inside(cell, frame)).toBe(true);
  });

  it("picks the frame from far out and steps in once its cells are big", () => {
    const cell = worldRect(layout, scene, { kind: "group", group: scene.islands[0].group })!;
    const at = (k: number) =>
      pickStage(
        layout,
        scene,
        { x: 0, y: 0, k },
        (cell.x + cell.w / 2) * k,
        (cell.y + cell.h - 1) * k,
        "machine",
      );
    expect(at(60 / cell.h)).toEqual({ kind: "group", group: scene.frames[0].group });
    expect(at(240 / cell.h)).toEqual({ kind: "group", group: scene.islands[0].group });
  });

  it("lights the way from a node to the top", () => {
    const lit = litOf(scene, layout, { kind: "node", node: 0 }, createLit(scene));
    expect(lit.sw[scene.coreIds[0]]).toBe(PATH);
    expect(lit.sw[scene.frames[0].switches[0]]).toBe(PATH);
  });
});

describe("five levels and uneven depth", () => {
  it("nests frames two deep", () => {
    const { scene } = built(times(2, times(3, times(3, times(4, 12)))));
    expect(Math.max(...scene.frames.map((f) => f.depth))).toBe(1);
    expect(scene.frames).toHaveLength(8);
    expect(scene.nodes.n).toBe(864);
  });

  it("takes a leaf straight under the top beside the frames", () => {
    const { scene, layout } = built([times(3, times(5, 16)), times(6, 16), 24]);
    expect(scene.islands.filter((i) => i.short)).toHaveLength(1);
    for (let n = 0; n < scene.nodes.n; n++) expect(Number.isFinite(layout.nodes.x[n])).toBe(true);
  });
});

describe("a fabric with nothing known", () => {
  it("draws frames for an unknown hint and no link for a flat cluster", () => {
    expect(built(times(4, times(6, 16)), "hypercube").scene.nodes.n).toBe(384);
    const fabric = treeFabric(200);
    const flat = { ...fabric, layout_hint: "flat", source: "flat", joins: [] };
    flat.groups[0].switch = null;
    const scene = stageScene(layoutInputOf(flat, buildFabricIndex(flat)));
    expect([scene.cables.n, scene.nodeCables.n]).toEqual([0, 0]);
  });
});
