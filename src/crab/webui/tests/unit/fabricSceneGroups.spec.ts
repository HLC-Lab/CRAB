/**
 * A small cluster's nodes grouped by hardware: the classes (GPU nodes first, then large memory,
 * then the rest; near-equal memory is one class), the blocks the scene model makes of them, the
 * layout that gives each block a frame, a trunk and a bus, and the switch of a flat cluster that
 * its preset describes. Pure: no canvas, no Vue.
 */
import { T_INTERNALS_ON } from "@/lib/fabricSceneLod";
import { describe, expect, it } from "vitest";
import type { Fabric } from "@/api/types";
import { buildFabricIndex } from "@/lib/fabricIndex";
import {
  gpuName,
  hardwareClasses,
  hardwareParts,
  hardwareTitle,
  memoryGbOf,
  memoryText,
} from "@/lib/fabricSceneGroups";
import { BLOCK_GAP, PITCH_X, TILE_H, TILE_W, layoutTiers } from "@/lib/fabricSceneLayout";
import { blockRows, buildScene } from "@/lib/fabricSceneModel";
import { fixtureFabric, sceneOf } from "./sceneHelpers";

/** The department cluster of the fixture without the description of its switch. */
function bareDept31(): Fabric {
  const fabric = structuredClone(fixtureFabric("dept31")) as Fabric & Record<string, unknown>;
  delete fabric.physical;
  for (const group of fabric.groups) delete (group as { physical?: number }).physical;
  return fabric;
}

const described = sceneOf(fixtureFabric("dept31"));
const bare = sceneOf(bareDept31());

describe("hardware classes", () => {
  it("rounds memory to the size a machine is sold with", () => {
    expect(memoryGbOf(257566)).toBe(256);
    expect(memoryGbOf(257600)).toBe(256);
    expect(memoryGbOf(1027676)).toBe(1024);
    expect(memoryGbOf(1027678)).toBe(1024);
    expect(memoryGbOf(150 * 1024)).toBe(150);
    expect(memoryGbOf(null)).toBeNull();
    expect(memoryText(256)).toBe("256 GB");
    expect(memoryText(1024)).toBe("1 TB");
    expect(memoryText(1536)).toBe("1.5 TB");
  });

  it("names a GPU from its Slurm type", () => {
    expect(gpuName("quadro_rtx_6000")).toBe("Quadro RTX 6000");
    expect(gpuName("tesla_v100")).toBe("Tesla V100");
    expect(gpuName("a100")).toBe("A100");
    expect(gpuName(null)).toBe("GPU");
  });

  it("orders GPU nodes first, then large memory, then the rest, and merges near-equal memory", () => {
    const hw = hardwareClasses(described.index);
    expect(hw.classes.map((c) => [c.gpus, c.memoryGb, c.cpus])).toEqual([
      [2, 256, 64],
      [1, 256, 64],
      [0, 1024, 64],
      [0, 256, 64],
      [0, 256, 32],
    ]);
    // node007 and node024-026 have 1027676 and 1027678 MB: one class of four nodes.
    const large = hw.classOfHost[described.index.indexOf.get("node007")!];
    expect(hw.classOfHost[described.index.indexOf.get("node025")!]).toBe(large);
  });

  it("words a class as a title", () => {
    const hw = hardwareClasses(described.index);
    expect(hardwareTitle(hw.classes[0], 7)).toBe(
      "2× Quadro RTX 6000 · 64 cores · 256 GB · 7 nodes",
    );
    expect(hardwareParts(hw.classes[3], 15)).toEqual(["64 cores", "256 GB", "15 nodes"]);
  });
});

describe("the blocks of a small cluster", () => {
  it("makes one block per hardware class, in order, with the counts of the fixture", () => {
    const leaf = described.leaves[0];
    expect(described.grouped).toBe(true);
    expect(leaf.blocks.map((b) => b.nodeEnd - b.nodeStart)).toEqual([7, 1, 4, 15, 4]);
    expect(leaf.blocks.reduce((s, b) => s + b.cols, 0)).toBe(leaf.cols);
    // The nodes of a block are in host order and carry the block's index.
    for (const block of leaf.blocks) {
      let last = -1;
      for (let n = block.nodeStart; n < block.nodeEnd; n++) {
        expect(described.nodes.block[n]).toBe(block.index);
        expect(described.nodes.host[n]).toBeGreaterThan(last);
        last = described.nodes.host[n];
      }
    }
  });

  it("keeps every node once and gives every column of a block its own lane index", () => {
    const hosts = new Set<number>();
    const cells = new Set<number>();
    for (let n = 0; n < described.nodes.n; n++) {
      hosts.add(described.nodes.host[n]);
      cells.add(described.nodes.col[n] * 1000 + described.nodes.row[n]);
    }
    expect(hosts.size).toBe(31);
    expect(cells.size).toBe(31);
  });

  it("picks the rows whose block row is nearest a wide stage", () => {
    const rows = blockRows([7, 1, 4, 15, 4]);
    expect(rows).toBeGreaterThanOrEqual(3);
    expect(rows).toBeLessThanOrEqual(6);
  });

  it("leaves a cluster of one hardware class as one plain grid", () => {
    const fabric = structuredClone(fixtureFabric("dept31")) as Fabric;
    fabric.profiles = [{ ...fabric.profiles[0], hosts: "node[001-031]" }];
    const scene = sceneOf(fabric);
    expect(scene.grouped).toBe(false);
    expect(scene.leaves[0].blocks).toEqual([]);
  });

  it("does not group a large cluster", () => {
    const phys = sceneOf(fixtureFabric("physical7k"));
    expect(phys.grouped).toBe(false);
    expect(phys.hardware).toBeNull();
    for (const leaf of phys.leaves) expect(leaf.blocks).toEqual([]);
  });

  it("merges two profiles that differ only by near-equal memory into one block", () => {
    const fabric = structuredClone(fixtureFabric("dept31")) as Fabric;
    // p0 (15 nodes, 257566 MB) and a new profile of node028-031 with 257600 MB and 64 cores.
    fabric.profiles = fabric.profiles.map((p) =>
      p.id === "p5" ? { ...p, cpus: 64, memory_mb: 257600 } : p,
    );
    const leaf = sceneOf(fabric).leaves[0];
    expect(leaf.blocks.map((b) => b.nodeEnd - b.nodeStart)).toEqual([7, 1, 4, 19]);
  });
});

describe("the switch of a flat cluster", () => {
  it("draws one switch with a cable per node when the preset describes it", () => {
    expect(described.hasLeafSwitch).toBe(true);
    expect(described.switches.n).toBe(1);
    expect(described.nodeCables.n).toBe(31);
    expect(described.switches.dn[0]).toBe(31);
    expect(described.leaves[0].switchId).toBe(0);
  });

  it("draws no switch and no cable without the description", () => {
    expect(bare.hasLeafSwitch).toBe(false);
    expect(bare.switches.n).toBe(0);
    expect(bare.nodeCables.n).toBe(0);
    expect(bare.flat).toBe(true);
    expect(bare.leaves[0].blocks.length).toBe(5);
  });
});

describe("the layout of hardware blocks", () => {
  const layout = layoutTiers(described);
  const leaf = described.leaves[0];

  it("gives each block a frame that holds its tiles, and the frames do not overlap", () => {
    expect(layout.blocks.length).toBe(5);
    for (const box of layout.blocks) {
      const block = leaf.blocks[box.block];
      for (let n = block.nodeStart; n < block.nodeEnd; n++) {
        expect(layout.nodes.x[n]).toBeGreaterThanOrEqual(box.x);
        expect(layout.nodes.x[n] + TILE_W).toBeLessThanOrEqual(box.x + box.w);
        expect(layout.nodes.y[n]).toBeGreaterThanOrEqual(box.y);
        expect(layout.nodes.y[n] + TILE_H).toBeLessThanOrEqual(box.y + box.h);
      }
    }
    for (let a = 1; a < layout.blocks.length; a++) {
      const left = layout.blocks[a - 1];
      expect(left.x + left.w).toBeLessThanOrEqual(layout.blocks[a].x);
    }
    // The frame of a block is half a unit left of its first column and a unit past its last.
    expect(layout.blocks[1].x - (layout.blocks[0].x + layout.blocks[0].w)).toBeCloseTo(
      BLOCK_GAP - 1.5,
      6,
    );
  });

  it("runs a trunk from the switch bar to the middle of each bus, with no two trunks crossing", () => {
    const bar = {
      x0: layout.sw.x[0],
      x1: layout.sw.x[0] + layout.sw.w[0],
      y1: layout.sw.y[0] + layout.sw.h[0],
    };
    let last = -Infinity;
    for (const box of layout.blocks) {
      expect(box.trunkX).toBeGreaterThanOrEqual(bar.x0);
      expect(box.trunkX).toBeLessThanOrEqual(bar.x1);
      expect(box.trunkY1).toBeCloseTo(bar.y1, 4);
      expect(box.trunkY2).toBe(box.busY);
      // It leaves from a port, so it may stand half a port off the end of a short bus.
      const half = (bar.x1 - bar.x0) / 31 / 2;
      expect(box.trunkX).toBeGreaterThanOrEqual(box.busX1 - half - 1e-6);
      expect(box.trunkX).toBeLessThanOrEqual(box.busX2 + half + 1e-6);
      expect(box.trunkX).toBeGreaterThan(last);
      last = box.trunkX;
    }
  });

  it("hangs every lane from its block's bus, so no cable crosses another", () => {
    const w = layout.nodeWires;
    for (let k = 0; k < described.nodeCables.n; k++) {
      const n = described.nodeCables.node[k];
      const box = layout.blocks.find((b) => b.block === described.nodes.block[n])!;
      expect(w.sx[k]).toBe(w.gx[k]);
      expect(w.sy[k] + 4).toBeCloseTo(box.busY, 4);
      expect(w.gx[k]).toBeGreaterThanOrEqual(box.busX1 - 1e-6);
      expect(w.gx[k]).toBeLessThanOrEqual(box.busX2 + 1e-6);
      expect(w.tx[k]).toBeGreaterThan(w.gx[k]);
    }
  });

  it("fits a hardware map no wider than a card the interior does not replace", () => {
    expect(layout.metrics.fitTilePx).toBeLessThan(T_INTERNALS_ON);
    const width = layout.bounds.x1 - layout.bounds.x0;
    const columns = leaf.cols * PITCH_X + (leaf.blocks.length - 1) * BLOCK_GAP;
    expect(width).toBeGreaterThanOrEqual(columns * 0.95);
    expect(width / (layout.bounds.y1 - layout.bounds.y0)).toBeGreaterThan(1.6);
    expect(width / (layout.bounds.y1 - layout.bounds.y0)).toBeLessThan(3.2);
  });

  it("leaves a map without blocks as it was", () => {
    const phys = layoutTiers(sceneOf(fixtureFabric("physical7k")));
    expect(phys.blocks).toEqual([]);
    expect(phys.metrics.fitTilePx).toBe(150);
  });

  it("builds from the fabric index too", () => {
    const fabric = fixtureFabric("dept31");
    expect(buildScene(fabric, buildFabricIndex(fabric)).leaves[0].blocks.length).toBe(5);
  });
});
