/**
 * A small cluster's nodes grouped by hardware: the classes (GPU nodes first, then large memory,
 * then the rest; near-equal memory is one class), the blocks the scene model makes of them, the
 * layout that gives each block a frame, a trunk and a bus, and the switch of a flat cluster that
 * its preset describes. Pure: no canvas, no Vue.
 */
import { describe, expect, it } from "vitest";
import type { Fabric } from "@/api/types";
import {
  gpuName,
  hardwareClasses,
  hardwareParts,
  hardwareTitle,
  memoryGbOf,
  memoryText,
} from "@/lib/fabricSceneGroups";
import { blockRows } from "@/lib/fabricSceneModel";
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
