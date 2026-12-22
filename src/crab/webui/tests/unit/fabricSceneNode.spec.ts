/**
 * The node interior inside the scene map: when it shows, what a card says below that, and the hit
 * test and card text of a part, on the committed node fixtures.
 */
import { describe, expect, it } from "vitest";
import { cardLines, hardwareOfModel, hardwareOfProfile } from "@/lib/fabricSceneCards";
import { flightTarget } from "@/lib/fabricSceneFlight";
import { internalsWeight, levelOf, lodWeights, T_CARD, T_E1 } from "@/lib/fabricSceneLod";
import { TILE_H, TILE_W } from "@/lib/fabricSceneLayout";
import {
  ANCHOR,
  buildInterior,
  interiorCard,
  interiorHit,
  type Interior,
} from "@/lib/fabricSceneNode";
import { buildNodeModel } from "@/lib/nodeLayout";
import { gpuTitle } from "@/lib/nodeText";
import { read } from "./nodeWiringCases";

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

describe("the internals weight", () => {
  const stage = { width: 1600, height: 1000 };

  it("comes in when a tile's height is 45% of the stage's, with a short crossfade", () => {
    const tw = (share: number) => (share * stage.height * TILE_W) / TILE_H;
    expect(internalsWeight(tw(0.45), 1600, 1000, "auto")).toBeCloseTo(0.5, 6);
    expect(internalsWeight(tw(0.38), 1600, 1000, "auto")).toBe(0);
    expect(internalsWeight(tw(0.52), 1600, 1000, "auto")).toBe(1);
  });

  it("is a share of the stage, not a pixel width", () => {
    expect(internalsWeight(600, 1600, 1000, "auto")).toBeLessThan(0.5);
    expect(internalsWeight(600, 800, 500, "auto")).toBe(1);
  });

  it("with the switch on, is in by a tile 220 px wide", () => {
    expect(internalsWeight(150, 3840, 1600, "on")).toBe(0);
    expect(internalsWeight(220, 3840, 1600, "on")).toBe(1);
    expect(internalsWeight(220 * 1.3, 3840, 1600, "on")).toBe(1);
    expect(internalsWeight(220 * 1.3, 3840, 1600, "auto")).toBe(0);
  });

  it.each([
    [1600, 1000],
    [1440, 900],
    [390, 700],
  ])("is full where a node opens on a %i x %i stage", (width, height) => {
    const view = flightTarget({ x: 0, y: 0, w: TILE_W, h: TILE_H }, width, height);
    expect(internalsWeight(TILE_W * view.k, width, height, "auto")).toBe(1);
  });

  it("drives level E's weight, and the card gives way to it", () => {
    expect(lodWeights(60, stage).E1).toBe(0);
    expect(lodWeights(180, stage).card).toBe(1);
    expect(lodWeights(180, stage).E1).toBe(0);
    expect(lodWeights(1200, stage).E1).toBe(1);
    expect(lodWeights(1200, stage).E2).toBe(1);
    expect(lodWeights(300, { ...stage, internals: "on" }).E1).toBe(1);
    expect(levelOf(110)).toBe("E");
    expect(T_CARD).toBeLessThan(T_E1);
  });

  it("never swaps: it grows by less than 0.1 per 1% zoom step", () => {
    let last = 0;
    for (let tw = 500; tw <= 1000; tw *= 1.01) {
      const w = internalsWeight(tw, 1600, 1000, "auto");
      expect(w - last).toBeLessThan(0.1);
      last = w;
    }
  });
});

describe("the card's lines", () => {
  it("the name first, then the state, then the hardware", () => {
    expect(cardLines(50)).toEqual({ name: false, state: false, hardware: false });
    expect(cardLines(60)).toEqual({ name: true, state: false, hardware: false });
    expect(cardLines(90)).toEqual({ name: true, state: true, hardware: false });
    expect(cardLines(110)).toEqual({ name: true, state: true, hardware: true });
  });

  it("says GPUs, InfiniBand ports and cores, shorter when the room is short", () => {
    const model = buildNodeModel(read("node-documented.json"), { leaf: null });
    expect(hardwareOfModel(model)).toEqual([
      "4 × H100, 4 × 200G, 80 cores",
      "4 × H100, 80 cores",
      "4 × H100",
    ]);
  });

  it("calls Slurm's logical count CPUs", () => {
    const profile = { gpus: 2, gpu_type: "quadro_rtx_6000", cpus: 64 };
    expect(hardwareOfProfile(profile)[0]).toBe("2 × QUADRO RTX 6000, 64 CPUs");
  });
});

describe.each(FIXTURES)("the interior of %s", (name) => {
  it("draws every GPU, NIC and core the model has, the same every time", () => {
    const it0 = interiorOf(name);
    const model = it0.model;
    expect(it0.gpus).toHaveLength(model.gpus.length);
    expect(it0.nics).toHaveLength(model.nics.length);
    expect(it0.domains.map((d) => d.cores.length)).toEqual(model.domains.map((d) => d.cores));
    expect(JSON.stringify(interiorOf(name).wires)).toBe(JSON.stringify(it0.wires));
  });

  it("ends every cable of the fabric on the tile's left edge, where the leaf's lane arrives", () => {
    const it0 = interiorOf(name);
    for (const w of it0.wires.filter((x) => x.fact.kind === "cable")) {
      expect(w.points[w.points.length - 1][0]).toBe(ANCHOR.x);
    }
    expect(it0.leaf.y).toBeLessThanOrEqual(ANCHOR.y);
    expect(it0.leaf.y + it0.leaf.h).toBeGreaterThanOrEqual(ANCHOR.y);
    for (const w of it0.wires.filter((x) => x.fact.kind === "stub")) {
      expect(w.points[w.points.length - 1][0]).toBeGreaterThan(ANCHOR.x);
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
