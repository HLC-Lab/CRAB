/**
 * A documented node as detailed as a probed one: the preset's `topology` carries `cpu`, `memory`,
 * `gpu_info`, `gpu_links` and `disks` in the probe's own keys, so one model reads both. The node
 * level (`compact`) fits the map's area without scrolling at 1440x900.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { NodeDetailAnswer } from "@/api/types";
import { buildNodeModel, gpuDetailLine, layoutNode, type NodeModel } from "@/lib/nodeLayout";

function read(name: string): NodeDetailAnswer {
  const url = new URL(`./../fixtures/fabric/${name}`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), "utf8"));
}

const GPU = read("node-documented.json");
const CPU = read("node-documented-cpu.json");
const LIVE = read("node-live.json");
const SWITCH = read("node-nvswitch.json");

type Obj = Record<string, unknown>;

/** The probed answer that says the same facts as a documented one (what `crab probe` would read). */
function probedLike(doc: NodeDetailAnswer): NodeDetailAnswer {
  const t = doc.topology as Obj;
  const numa = t.numa as Record<string, string>;
  const physical = (t.physical ?? {}) as Record<string, string>;
  const coreThreads: number[][] = [];
  for (const [id, list] of Object.entries(physical)) {
    const [from, to] = list.split("-").map(Number);
    const sibling = numa[id].split(",").pop()!.split("-")[0];
    for (let c = from; c <= to; c += 1) coreThreads.push([c, Number(sibling) + (c - from)]);
  }
  const probe: Obj = {
    cpu: t.cpu,
    memory: t.memory,
    gpu_info: t.gpu_info,
    gpu_links: t.gpu_links,
    disks: t.disks,
    gpus: t.gpus,
    nics: t.nics,
    numa_cpulists: numa,
    core_threads: coreThreads,
  };
  return {
    ...doc,
    probe,
    topology: null,
    sources: { profile: "slurm", probe: "probe-live" },
  } as NodeDetailAnswer;
}

/** The model without what only says where a fact came from. */
function facts(m: NodeModel): unknown {
  const strip = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(strip);
    if (typeof v === "object" && v !== null) {
      return Object.fromEntries(
        Object.entries(v)
          .filter(([k]) => k !== "source")
          .map(([k, x]) => [k, strip(x)]),
      );
    }
    return v;
  };
  const { documented, hasProbe, probeSource, probedAt, missing, notes, ...rest } = m;
  void [documented, hasProbe, probeSource, probedAt, missing, notes];
  return strip(rest);
}

describe("a documented GPU node", () => {
  const model = buildNodeModel(GPU, { leaf: "leaf 4.1" });

  it("reads like the same facts probed", () => {
    expect(facts(model)).toEqual(facts(buildNodeModel(probedLike(GPU), { leaf: "leaf 4.1" })));
  });

  it("has the GPU model and memory, not 'unknown'", () => {
    expect(model.gpus.map((g) => [g.name, g.memMib])).toEqual(Array(4).fill(["H100", 65536]));
    expect(gpuDetailLine(model.gpus[0], model.hasProbe, model.documented)).toBe("64 GB");
    expect(model.missing.join(" ")).not.toContain("not documented");
  });

  it("has the NVLink mesh with its code, and the NIC next to each GPU", () => {
    expect(model.nvPairs).toHaveLength(6);
    expect(new Set(model.nvPairs.map((p) => p.label))).toEqual(new Set(["NV6"]));
    expect(model.nics.filter((c) => c.dist === "PXB").map((c) => c.gpus)).toEqual([
      [0],
      [1],
      [2],
      [3],
    ]);
  });

  it("has two sockets with the CPU model, and the memory of each NUMA domain", () => {
    expect(model.cpuModel).toBe("Intel Xeon Platinum 8460Y+");
    expect(model.sockets.map((s) => [s.id, s.cores])).toEqual([
      [0, 40],
      [1, 40],
    ]);
    expect(model.domains.map((d) => [d.cores, d.memKb])).toEqual(Array(4).fill([20, 134217728]));
    expect(model.totalMemKb).toBe(536870912);
  });

  it("has its disk, on the NUMA domain it hangs off", () => {
    expect(model.disks).toEqual([{ name: "nvme0n1", sizeGb: 480, numa: 3 }]);
  });

  it("is still a documented node, not a probed one", () => {
    expect(model.documented).toBe(true);
    expect(model.hasProbe).toBe(false);
  });

  it("says the links are not documented when the preset has no matrix", () => {
    const bare = structuredClone(GPU);
    delete (bare.topology as Obj).gpu_links;
    const m = buildNodeModel(bare);
    expect(m.nvPairs).toHaveLength(0);
    expect(m.missing.join(" ")).toContain("GPU links");
  });

  it("keeps the old model for a preset that only has the placement keys", () => {
    const bare = structuredClone(GPU);
    for (const k of ["cpu", "memory", "gpu_info", "gpu_links", "disks"]) {
      delete (bare.topology as Obj)[k];
    }
    const m = buildNodeModel(bare);
    expect(m.sockets).toHaveLength(0);
    expect(m.gpus[0].name).toBe("H100");
    expect(m.disks).toEqual([]);
  });
});

describe("a documented CPU node", () => {
  const model = buildNodeModel(CPU, { leaf: "leaf 0.1" });

  it("reads like the same facts probed", () => {
    expect(facts(model)).toEqual(facts(buildNodeModel(probedLike(CPU), { leaf: "leaf 0.1" })));
  });

  it("has two sockets of 56 cores, 128 GB per NUMA domain, one NIC and its disk", () => {
    expect(model.gpus).toHaveLength(0);
    expect(model.sockets.map((s) => s.cores)).toEqual([56, 56]);
    expect(model.domains.map((d) => [d.cores, d.memKb])).toEqual([
      [56, 134217728],
      [56, 134217728],
    ]);
    expect(model.cpuModel).toBe("Intel Xeon Platinum 8480+");
    expect(model.nics.map((c) => c.name)).toEqual(["mlx5_0"]);
    expect(model.disks).toEqual([{ name: "nvme0n1", sizeGb: 960, numa: 1 }]);
    expect(model.missing).toEqual([]);
  });
});

describe("a probed node", () => {
  it("has no disks, since the probe lists none", () => {
    expect(buildNodeModel(LIVE).disks).toEqual([]);
    expect(buildNodeModel(SWITCH).disks).toEqual([]);
  });
});

describe("the node level fits the map's area", () => {
  // The map's area at 1440x900 is about 1070 x 560 px once the header, the strip and the footer
  // are taken; the diagram is 1000 units wide and its text 12 units, so at 11 px the scale is
  // 0.917 and the diagram may be 560 / 0.917 = 610 units tall.
  const BUDGET = 610;

  it("draws the tallest documented node within the budget", () => {
    const level = layoutNode(buildNodeModel(GPU, { leaf: "leaf 4.1" }), {
      leafBar: true,
      compact: true,
    });
    expect(level.height).toBeLessThanOrEqual(BUDGET);
  });

  it("draws the CPU node and a live GPU node within the budget too", () => {
    for (const answer of [CPU, LIVE, SWITCH]) {
      const level = layoutNode(buildNodeModel(answer), { leafBar: true, compact: true });
      expect(level.height).toBeLessThanOrEqual(BUDGET);
    }
  });

  it("keeps the old, taller layout without the option", () => {
    const model = buildNodeModel(GPU);
    expect(layoutNode(model, { leafBar: true }).height).toBeGreaterThan(
      layoutNode(model, { leafBar: true, compact: true }).height,
    );
  });

  it("keeps every part inside the diagram and apart from the others", () => {
    for (const answer of [GPU, CPU, LIVE]) {
      const level = layoutNode(buildNodeModel(answer), { leafBar: true, compact: true });
      const parts = [...level.nics, ...level.gpus, ...level.domains];
      for (const p of parts) {
        expect(p.y + p.h).toBeLessThanOrEqual(level.height);
        expect(p.x).toBeGreaterThanOrEqual(0);
        expect(p.x + p.w).toBeLessThanOrEqual(level.width);
      }
      for (let a = 0; a < parts.length; a += 1) {
        for (let b = a + 1; b < parts.length; b += 1) {
          const [p, q] = [parts[a], parts[b]];
          const hit = p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h;
          expect(hit, `${p.id}/${q.id}`).toBe(false);
        }
      }
    }
  });

  it("puts the disk under the NUMA domain it hangs off", () => {
    const level = layoutNode(buildNodeModel(GPU), { leafBar: true, compact: true });
    expect(level.disks).toHaveLength(1);
    const dom = level.domains.find((d) => d.domain === 3)!;
    const disk = level.disks[0];
    expect(disk.x).toBeGreaterThanOrEqual(dom.x);
    expect(disk.x + disk.w).toBeLessThanOrEqual(dom.x + dom.w);
    expect(disk.y).toBeGreaterThan(dom.y + dom.h - disk.h);
    expect(disk.y + disk.h).toBeLessThanOrEqual(level.height);
  });
});
