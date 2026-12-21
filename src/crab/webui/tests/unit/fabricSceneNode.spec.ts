/**
 * The node interior inside the scene map (LOD E): the level weights, the geometry of one node's
 * interior in its tile (positions inside the tile, no overlapping GPU boxes, NIC wires that end on the
 * leaf anchor), the hit test and the card text, on the committed node fixtures.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { NodeDetailAnswer } from "@/api/types";
import { T_E1, T_E2, fade, levelOf, lodWeights } from "@/lib/fabricSceneLod";
import { TILE_H, TILE_W } from "@/lib/fabricSceneLayout";
import {
  ANCHOR,
  NAME_BAND,
  buildInterior,
  interiorCard,
  interiorHit,
  interiorWeights,
  type Interior,
} from "@/lib/fabricSceneNode";
import { boxesOverlap, buildNodeModel } from "@/lib/nodeLayout";
import { gpuTitle } from "@/lib/nodeText";

function read(name: string): NodeDetailAnswer {
  const url = new URL(`./../fixtures/fabric/${name}`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), "utf8"));
}

const FIXTURES = [
  "node-live.json",
  "node-nvswitch.json",
  "node-cpu.json",
  "node-hidden.json",
  "node-documented.json",
  "node-documented-cpu.json",
];

function interiorOf(name: string, sharedBy: number | null = null): Interior {
  return buildInterior(buildNodeModel(read(name), { leaf: null }), { sharedBy });
}

describe("LOD E weights", () => {
  it("level E starts at a tile 110 px wide, D below it", () => {
    expect(T_E1).toBe(110);
    expect(T_E2).toBe(240);
    expect(levelOf(109.9)).toBe("D");
    expect(levelOf(110)).toBe("E");
    expect(levelOf(900)).toBe("E");
  });

  it("the sockets, GPUs and NICs fade in around 110 px, the cores, text and wires around 240 px", () => {
    expect(lodWeights(60).E1).toBe(0);
    expect(lodWeights(60).E2).toBe(0);
    expect(lodWeights(110).E1).toBeCloseTo(0.5, 6);
    expect(lodWeights(110 * 1.3).E1).toBe(1);
    expect(lodWeights(240).E2).toBeCloseTo(0.5, 6);
    expect(lodWeights(240 / 1.3).E2).toBe(0);
    expect(lodWeights(240 * 1.3).E2).toBe(1);
    expect(lodWeights(1000).E1).toBe(1);
    expect(lodWeights(1000).E2).toBe(1);
  });

  it("never swaps: each weight grows by less than 0.1 per 1% zoom step", () => {
    for (const edge of [T_E1, T_E2]) {
      let last = 0;
      for (let tw = edge / 1.3; tw <= edge * 1.3; tw *= 1.01) {
        const w = fade(tw, edge);
        expect(w - last).toBeLessThan(0.1);
        last = w;
      }
    }
  });

  it("the state glyph of level D gives way to the interior", () => {
    expect(lodWeights(60).stateGlyph).toBeCloseTo(lodWeights(60).D, 6);
    expect(lodWeights(110).stateGlyph).toBeCloseTo(lodWeights(110).D * 0.5, 6);
    expect(lodWeights(300).stateGlyph).toBe(0);
  });

  it("text fades in with its size on screen, never below 7 px", () => {
    const small = interiorWeights(120);
    const big = interiorWeights(1000);
    expect(small.text).toBe(0);
    expect(big.text).toBe(1);
    expect(interiorWeights(300).text).toBeLessThan(0.5);
  });
});

describe.each(FIXTURES)("the interior of %s inside its tile", (name) => {
  const it0 = interiorOf(name);
  const model = it0.model;
  const inside = (r: { x: number; y: number; w: number; h: number }) => {
    expect(r.x).toBeGreaterThanOrEqual(0);
    expect(r.y).toBeGreaterThanOrEqual(0);
    expect(r.x + r.w).toBeLessThanOrEqual(TILE_W + 1e-9);
    expect(r.y + r.h).toBeLessThanOrEqual(TILE_H - NAME_BAND + 1e-9);
  };

  it("every box sits inside the tile above the name band, the chassis inset from its edges", () => {
    inside(it0.chassis);
    expect(it0.chassis.x).toBeGreaterThan(0.1);
    expect(it0.chassis.x + it0.chassis.w).toBeLessThan(TILE_W - 0.1);
    for (const g of it0.gpus) inside(g);
    for (const n of it0.nics) inside(n);
    for (const d of it0.domains) {
      inside(d);
      inside(d.mem);
      for (const c of d.cores) inside(c);
    }
    for (const d of it0.disks) inside(d);
    if (it0.nvswitch !== null) inside(it0.nvswitch);
  });

  it("draws every GPU, NIC and core the model has, and no two GPU boxes overlap", () => {
    expect(it0.gpus).toHaveLength(model.gpus.length);
    expect(it0.nics).toHaveLength(model.nics.length);
    expect(it0.domains.map((d) => d.cores.length)).toEqual(model.domains.map((d) => d.cores));
    for (let i = 0; i < it0.gpus.length; i++) {
      for (let j = i + 1; j < it0.gpus.length; j++) {
        expect(boxesOverlap(it0.gpus[i], it0.gpus[j])).toBe(false);
      }
    }
  });

  it("every InfiniBand port has a wire that ends exactly on the leaf anchor", () => {
    const ib = it0.wires.filter((w) => w.layer === "ib");
    const ports = model.nics.flatMap((c) => c.ports).filter((p) => p.layer === "InfiniBand");
    expect(ib).toHaveLength(ports.length);
    for (const w of ib) {
      const end = w.points[w.points.length - 1];
      expect(end).toEqual([ANCHOR.x, ANCHOR.y]);
      for (const [x, y] of w.points) {
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(TILE_W);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThanOrEqual(TILE_H);
      }
    }
    // An Ethernet port never ends on the leaf anchor.
    for (const w of it0.wires.filter((x) => x.layer !== "ib")) {
      expect(w.points[w.points.length - 1]).not.toEqual([ANCHOR.x, ANCHOR.y]);
    }
  });

  it("is a pure function of the model: the same model gives the same interior", () => {
    expect(JSON.stringify(interiorOf(name).gpus)).toBe(JSON.stringify(it0.gpus));
  });
});

describe("the parts of an interior", () => {
  const gpu = interiorOf("node-live.json");
  const sw = interiorOf("node-nvswitch.json");
  const cpu = interiorOf("node-cpu.json");

  it("a GPU node has GPUs with NVLink, a CPU node has none", () => {
    expect(gpu.gpus.length).toBeGreaterThan(0);
    expect(gpu.links.some((l) => l.kind === "nvlink")).toBe(true);
    expect(cpu.gpus).toHaveLength(0);
    expect(cpu.links.some((l) => l.kind === "nvlink")).toBe(false);
  });

  it("an NVSwitch node draws the switch bar and one NVLink per GPU to it", () => {
    expect(sw.nvswitch).not.toBeNull();
    const nv = sw.links.filter((l) => l.kind === "nvlink");
    expect(nv).toHaveLength(sw.gpus.length);
  });

  it("the NIC wires leave the NIC's top edge", () => {
    for (const w of gpu.wires.filter((x) => x.layer === "ib")) {
      const [x0, y0] = w.points[0];
      const nic = gpu.nics.find((n) => x0 >= n.x - 1e-9 && x0 <= n.x + n.w + 1e-9);
      expect(nic).toBeDefined();
      expect(y0).toBeCloseTo(nic!.y, 6);
    }
  });

  it("the interior stays inside its chassis: wires and links are in the tile", () => {
    for (const l of gpu.links) {
      for (const s of l.segs) {
        for (let i = 1; i < s.length; i += 2) {
          expect(s[i] as number).toBeGreaterThanOrEqual(0);
          expect(s[i] as number).toBeLessThanOrEqual(TILE_W);
        }
      }
    }
  });
});

describe("the hit test and the card of a part", () => {
  const gpu = interiorOf("node-live.json");
  const model = gpu.model;
  const mid = (r: { x: number; y: number; w: number; h: number }): [number, number] => [
    r.x + r.w / 2,
    r.y + r.h / 2,
  ];

  it("finds a GPU, a NIC and a NUMA domain under a point", () => {
    expect(interiorHit(gpu, ...mid(gpu.gpus[1]))).toMatchObject({ id: "gpu1", kind: "gpu" });
    expect(interiorHit(gpu, ...mid(gpu.nics[0]))).toMatchObject({ id: "nic0", kind: "nic" });
    const d = gpu.domains[0];
    // The top-left corner of a domain box is empty (the GPUs sit lower in it).
    expect(interiorHit(gpu, d.x + 0.02, d.y + 0.02)).toMatchObject({ kind: "numa" });
  });

  it("finds nothing outside the chassis", () => {
    expect(interiorHit(gpu, 0.01, TILE_H - 0.01)).toBeNull();
  });

  it("the card of a GPU says what the old node view's tooltip says", () => {
    const card = interiorCard(gpu, "gpu0", null);
    expect(card).not.toBeNull();
    const lines = gpuTitle(model.gpus[0]).split("\n");
    expect(card!.title).toBe(lines[0]);
    // A row is "label: value" when it has a label, else the line as the old view says it.
    const all = [
      card!.title,
      ...card!.rows.map((r) => (r.label ? `${r.label}: ${r.value}` : r.value)),
    ];
    for (const line of lines.slice(1)) expect(all).toContain(line);
  });

  it("the card of a NIC carries the shared-by note when the preset says so", () => {
    const shared = interiorOf("node-live.json", 2);
    const text = JSON.stringify(interiorCard(shared, "nic0", 2));
    expect(text).toContain("shared by 2 nodes");
  });

  it("an unknown part has no card", () => {
    expect(interiorCard(gpu, "gpu99", null)).toBeNull();
  });
});
