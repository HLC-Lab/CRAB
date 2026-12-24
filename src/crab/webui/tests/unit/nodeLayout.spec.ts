/**
 * The node interior's pure core: the node detail payload to a model of the hardware, and the
 * model to SVG geometry. The fixtures are the committed `crab fabric --node` answers.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { NodeDetailAnswer } from "@/api/types";
import {
  boxesOverlap,
  buildNodeModel,
  fitText,
  gpuDetailLine,
  gpuNameLine,
  layoutNode,
  matrixView,
  nicRateLine,
  nicStatusLine,
  normalizeNoteHosts,
  parseCpuList,
  relatedParts,
  type NodeLayout,
} from "@/lib/nodeLayout";

function fixture(name: string): NodeDetailAnswer {
  const url = new URL(`./../fixtures/fabric/${name}`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), "utf8"));
}

const LIVE = fixture("node-live.json");
const SWITCH = fixture("node-nvswitch.json");
const CPU = fixture("node-cpu.json");
/** Four H100 and six NICs (four InfiniBand on a GPU's switch, one Ethernet, one 40 Gb/s port). */
const HIDDEN = fixture("node-hidden.json");

/** Every box that must not overlap another: parts only, not labels or wires. */
function partBoxes(layout: NodeLayout) {
  return [
    ...layout.nics.map((b) => ({ id: b.id, x: b.x, y: b.y, w: b.w, h: b.h })),
    ...layout.gpus.map((b) => ({ id: b.id, x: b.x, y: b.y, w: b.w, h: b.h })),
    ...layout.domains.map((b) => ({ id: b.id, x: b.x, y: b.y, w: b.w, h: b.h })),
    ...(layout.nvswitch ? [layout.nvswitch] : []),
  ];
}

function noOverlap(layout: NodeLayout) {
  const boxes = partBoxes(layout);
  const hits: string[] = [];
  for (let a = 0; a < boxes.length; a += 1) {
    for (let b = a + 1; b < boxes.length; b += 1) {
      if (boxesOverlap(boxes[a], boxes[b])) hits.push(`${boxes[a].id}/${boxes[b].id}`);
    }
  }
  return hits;
}

describe("parseCpuList", () => {
  it("expands ranges and single cpus", () => {
    expect(parseCpuList("0-3,8,10-11")).toEqual([0, 1, 2, 3, 8, 10, 11]);
    expect(parseCpuList("")).toEqual([]);
  });
});

describe("the 4-GPU node with a live probe", () => {
  const model = buildNodeModel(LIVE, { leaf: "leaf 7.4" });
  const layout = layoutNode(model);

  it("has 4 GPUs with name and memory, 2 NUMA domains of 16 cores, 1 socket", () => {
    expect(model.gpus).toHaveLength(4);
    expect(model.gpus[0].name).toBe("A100-SXM");
    expect(model.gpus[0].memMib).toBe(65536);
    expect(model.domains.map((d) => d.cores)).toEqual([16, 16]);
    expect(model.domains[0].memKb).toBe(263804052);
    expect(model.sockets).toHaveLength(1);
  });

  it("reads which GPUs share a PCIe switch with which NIC from the matrix", () => {
    const byName = Object.fromEntries(model.nics.map((n) => [n.name, n.gpus]));
    expect(byName["mlx5_0"]).toEqual([0]);
    expect(byName["mlx5_3"]).toEqual([3]);
    expect(model.notes.join()).not.toContain("disagree");
  });

  it("trusts the PCI paths over a matrix that says otherwise, and says so", () => {
    const answer = structuredClone(LIVE);
    const links = (
      answer.probe as { gpu_links: { matrix: Record<string, Record<string, string>> } }
    ).gpu_links.matrix;
    links.GPU1.NIC0 = links.NIC0.GPU1 = "PIX";
    const other = buildNodeModel(answer);
    expect(other.nics.find((n) => n.name === "mlx5_0")?.gpus).toEqual([0]);
    expect(other.notes.join()).toContain("disagree on the GPUs behind mlx5_0");
  });

  it("reads the matrix where the node gave no PCI paths", () => {
    const answer = structuredClone(LIVE);
    const probe = answer.probe as { nics: { pci_path?: string[] }[] };
    for (const nic of probe.nics) delete nic.pci_path;
    const other = buildNodeModel(answer);
    expect(other.nics.find((n) => n.name === "mlx5_2")?.gpus).toEqual([2]);
  });

  it("draws 4 GPU boxes and 6 NVLink pairs labelled NV4", () => {
    expect(layout.gpus).toHaveLength(4);
    const nv = layout.links.filter((l) => l.kind === "nvlink");
    expect(nv).toHaveLength(6);
    expect(new Set(nv.map((l) => l.label))).toEqual(new Set(["NV4"]));
    expect(layout.nvswitch).toBeNull();
    // All labels equal: said once, not on every line.
    expect(layout.nvNote).toBe("NV4 between every pair");
    expect(nv.every((l) => l.labelAt === null)).toBe(true);
  });

  it("gives every GPU a PCIe path to its NUMA domain", () => {
    for (const gpu of layout.gpus) {
      const numa = `numa${model.gpus[gpu.index].numa}`;
      const path = layout.links.filter(
        (l) =>
          (l.kind === "switch" || l.kind === "host") &&
          l.ends.includes(numa) &&
          l.ends.some((e) => e.startsWith("grp")),
      );
      expect(path.length).toBeGreaterThan(0);
      const group = layout.groups.find((g) => g.gpus.includes(gpu.index));
      expect(path.some((l) => l.ends.includes(group!.id))).toBe(true);
    }
  });

  it("puts one leaf stub per port and names the leaf once, on the first stub", () => {
    expect(layout.stubs).toHaveLength(4);
    expect(layout.stubs.map((s) => s.label)).toEqual(["→ leaf 7.4", "", "", ""]);
  });

  it("is drawn at the width of the drawer, so the text is not scaled down", () => {
    expect(layout.width).toBe(1000);
    expect(layout.chassis.x + layout.chassis.w).toBeLessThanOrEqual(1000);
  });

  it("without a fabric index the stubs carry no leaf name", () => {
    const bare = layoutNode(buildNodeModel(LIVE));
    expect(bare.stubs.every((s) => s.label === "")).toBe(true);
  });

  it("overlaps nothing", () => {
    expect(noOverlap(layout)).toEqual([]);
  });
});

describe("the 8-GPU NVSwitch node from the cache", () => {
  const model = buildNodeModel(SWITCH);
  const layout = layoutNode(model);

  it("is one switch, not 28 pairs", () => {
    expect(model.nvswitch).toEqual({ label: "NV18" });
    expect(model.nvPairs).toEqual([]);
    expect(layout.gpus).toHaveLength(8);
    expect(layout.nvswitch).not.toBeNull();
    const nv = layout.links.filter((l) => l.kind === "nvlink");
    expect(nv).toHaveLength(8);
    expect(nv.every((l) => l.ends.includes("nvsw"))).toBe(true);
  });

  it("overlaps nothing and fits its own width", () => {
    expect(noOverlap(layout)).toEqual([]);
    for (const box of partBoxes(layout)) {
      expect(box.x).toBeGreaterThanOrEqual(layout.chassis.x);
      expect(box.x + box.w).toBeLessThanOrEqual(layout.chassis.x + layout.chassis.w + 0.5);
    }
  });
});

describe("the CPU-only node with no probe", () => {
  const model = buildNodeModel(CPU);
  const layout = layoutNode(model);

  it("has no GPU area and one domain from the Slurm profile, marked as such", () => {
    expect(model.gpus).toHaveLength(0);
    expect(layout.gpus).toHaveLength(0);
    expect(layout.nvswitch).toBeNull();
    expect(model.domains).toHaveLength(1);
    expect(model.domains[0].cores).toBe(64);
    expect(model.domains[0].source).toBe("slurm");
    expect(model.hasProbe).toBe(false);
    expect(model.missing.join(" ")).toContain("crab probe --save");
  });

  it("lets the cores fill the width", () => {
    const dom = layout.domains[0];
    expect(dom.w).toBeGreaterThan(layout.chassis.w * 0.85);
  });
});

describe("hover relations", () => {
  const layout = layoutNode(buildNodeModel(LIVE, { leaf: "leaf 7.4" }));

  it("GPU0 lights its NUMA domain, its NIC and its NVLinks, not the other group", () => {
    const rel = relatedParts(layout, "gpu0");
    expect(rel.hot.has("gpu0")).toBe(true);
    expect(rel.hot.has("numa0")).toBe(true);
    expect(rel.hot.has("nic0")).toBe(true);
    expect(rel.hot.has("nic1")).toBe(false);
    expect([...rel.soft].sort()).toEqual(["gpu1", "gpu2", "gpu3"]);
    const hotLinks = layout.links.filter((l) => rel.links.has(l.id));
    expect(hotLinks.filter((l) => l.kind === "nvlink")).toHaveLength(3);
    expect(hotLinks.every((l) => !l.ends.includes("nic1"))).toBe(true);
  });

  it("NIC0 lights the GPUs next to it", () => {
    const rel = relatedParts(layout, "nic0");
    expect(rel.hot.has("gpu0")).toBe(true);
    expect(rel.hot.has("gpu1")).toBe(false);
  });

  it("no hover lights nothing", () => {
    const rel = relatedParts(layout, null);
    expect(rel.hot.size).toBe(0);
    expect(rel.links.size).toBe(0);
  });
});

describe("the matrix view", () => {
  it("rows and cells follow nvidia-smi topo -m, with the diagonal as X and the affinities", () => {
    const view = matrixView(buildNodeModel(LIVE));
    expect(view).not.toBeNull();
    expect(view!.labels).toEqual(["GPU0", "GPU1", "GPU2", "GPU3", "NIC0", "NIC1", "NIC2", "NIC3"]);
    expect(view!.rows[0].cells).toEqual(["X", "NV4", "NV4", "NV4", "PXB", "SYS", "SYS", "SYS"]);
    expect(view!.rows[4].cells[0]).toBe("PXB");
    expect(view!.rows[0].cpuAffinity).toBe("0-15");
    expect(view!.rows[2].numaAffinity).toBe("1");
    expect(view!.nicNames).toEqual({
      NIC0: "mlx5_0",
      NIC1: "mlx5_1",
      NIC2: "mlx5_2",
      NIC3: "mlx5_3",
    });
  });

  it("is null for a node with no probe", () => {
    expect(matrixView(buildNodeModel(CPU))).toBeNull();
  });
});

describe("nodes with only part of a probe", () => {
  const probe = SWITCH.probe as Record<string, unknown>;

  it("a CPU-only node with a probe draws its NICs above the NUMA domains on host bridges", () => {
    const detail = {
      ...SWITCH,
      profile: { ...SWITCH.profile!, gpus: 0, gres: "(null)", gpu_type: null },
      probe: { ...probe, gpus: [], gpu_info: [], gpu_links: null },
    } as NodeDetailAnswer;
    const model = buildNodeModel(detail, { leaf: "leaf 3.1" });
    const layout = layoutNode(model);
    expect(model.gpus).toHaveLength(0);
    expect(layout.gpus).toHaveLength(0);
    expect(layout.nics).toHaveLength(4);
    expect(layout.stubs).toHaveLength(4);
    expect(layout.sockets).toHaveLength(2);
    const host = layout.links.filter((l) => l.kind === "host");
    expect(host).toHaveLength(4);
    expect(host.every((l) => l.ends.some((e) => e.startsWith("numa")))).toBe(true);
    expect(noOverlap(layout)).toEqual([]);
  });

  it("GPUs without a topo matrix are drawn with no links, and the model says so", () => {
    const detail = { ...SWITCH, probe: { ...probe, gpu_links: null } } as NodeDetailAnswer;
    const model = buildNodeModel(detail);
    const layout = layoutNode(model);
    expect(model.links).toBeNull();
    expect(model.nvswitch).toBeNull();
    expect(model.missing.join(" ")).toContain("GPU links unknown");
    expect(layout.gpus).toHaveLength(8);
    expect(layout.links.filter((l) => l.kind === "nvlink")).toHaveLength(0);
    expect(matrixView(model)).toBeNull();
  });

  it("a node with a Slurm GPU count and no probe draws the GPUs as unknown, linked to nothing", () => {
    const detail = {
      ...SWITCH,
      probe: null,
      sources: { profile: "slurm", probe: null },
    } as NodeDetailAnswer;
    const model = buildNodeModel(detail);
    const layout = layoutNode(model);
    expect(model.gpus).toHaveLength(8);
    expect(model.gpus.every((g) => g.numa === null && g.source === "slurm")).toBe(true);
    expect(layout.links.filter((l) => l.kind !== "numa")).toHaveLength(0);
    expect(noOverlap(layout)).toEqual([]);
  });
});

describe("the boxes use the room they have (the drawer is 1000 units wide)", () => {
  const probe = SWITCH.probe as Record<string, unknown>;
  const cpuOnly = {
    ...SWITCH,
    profile: { ...SWITCH.profile!, gpus: 0, gres: "(null)", gpu_type: null },
    probe: { ...probe, gpus: [], gpu_info: [], gpu_links: null },
  } as NodeDetailAnswer;
  const cases: [string, NodeDetailAnswer][] = [
    ["node-live", LIVE],
    ["node-nvswitch", SWITCH],
    ["node-cpu", CPU],
    ["node-hidden (four GPUs, six NICs)", HIDDEN],
    ["a CPU-only node with four NICs", cpuOnly],
  ];

  for (const [name, detail] of cases) {
    it(`${name}: no line of a NIC or GPU box is cut, and nothing overlaps`, () => {
      const model = buildNodeModel(detail, { leaf: "leaf 7.4" });
      const layout = layoutNode(model);
      for (const box of layout.nics) {
        const nic = model.nics[box.index];
        for (const line of [nicRateLine(nic), nicStatusLine(nic)]) {
          expect(fitText(line, box.w - 24), `${box.id}: ${line}`).toBe(line);
        }
      }
      for (const box of layout.gpus) {
        const gpu = model.gpus[box.index];
        for (const line of [gpuNameLine(gpu), gpuDetailLine(gpu, model.hasProbe)]) {
          expect(fitText(line, box.w - 24), `${box.id}: ${line}`).toBe(line);
        }
      }
      expect(noOverlap(layout)).toEqual([]);
    });

    it(`${name}: NIC boxes stay apart and inside the chassis`, () => {
      const layout = layoutNode(buildNodeModel(detail, { leaf: "leaf 7.4" }));
      for (const a of layout.nics) {
        expect(a.x).toBeGreaterThanOrEqual(layout.chassis.x);
        expect(a.x + a.w).toBeLessThanOrEqual(layout.chassis.x + layout.chassis.w);
        for (const b of layout.nics) {
          if (a.id < b.id) expect(boxesOverlap(a, b), `${a.id}/${b.id}`).toBe(false);
        }
      }
    });

    it(`${name}: a host-bridge line runs down outside every GPU box`, () => {
      const layout = layoutNode(buildNodeModel(detail, { leaf: "leaf 7.4" }));
      for (const link of layout.links.filter((l) => l.kind === "host")) {
        // M x y L x' y L x' y2: the vertical leg is the second coordinate pair of the path.
        const m = link.path.match(/^M[\d.]+ [\d.]+L([\d.]+) [\d.]+L([\d.]+) ([\d.]+)$/);
        expect(m, link.path).not.toBeNull();
        const x = Number(m![2]);
        for (const gpu of layout.gpus) {
          const inside = x > gpu.x && x < gpu.x + gpu.w;
          expect(inside, `${link.id} crosses ${gpu.id}`).toBe(false);
        }
      }
    });
  }
});

describe("the NVLink mesh of a direct-linked node", () => {
  /** The apex depth and end points of an arc path `M xa y0 C xa y1 xb y1 xb y0`. */
  function arcOf(path: string) {
    const m = /^M([\d.]+) ([\d.]+)C([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+)$/.exec(
      path,
    );
    if (m === null) return null;
    const [xa, y0, , y1, , , xb] = m.slice(1).map(Number);
    return { xa, xb, y0, apex: y0 + 0.75 * (y1 - y0) };
  }

  function meshOf(gpus: number, keep: (a: number, b: number) => boolean) {
    const base = buildNodeModel(LIVE);
    const model = {
      ...base,
      gpus: base.gpus.slice(0, gpus),
      nvPairs: base.nvPairs.filter((p) => p.a < gpus && p.b < gpus && keep(p.a, p.b)),
    };
    const layout = layoutNode(model);
    return { model, layout, nv: layout.links.filter((l) => l.kind === "nvlink") };
  }

  it.each([
    ["2 GPUs", 2, () => true, 1],
    ["4 GPUs, every pair", 4, () => true, 6],
    ["4 GPUs, a ring of four", 4, (a: number, b: number) => b - a === 1 || (a === 0 && b === 3), 4],
  ])("%s: one distinct arc per pair, ends spread on each GPU", (_n, gpus, keep, pairs) => {
    const { nv } = meshOf(gpus, keep);
    expect(nv).toHaveLength(pairs);
    expect(new Set(nv.map((l) => l.path)).size).toBe(pairs);
    const arcs = nv.map((l) => arcOf(l.path));
    expect(arcs.every((a) => a !== null)).toBe(true);
    // Two lines never leave a GPU from the same x, nor within 10 px of each other.
    const ends = new Map<string, number[]>();
    nv.forEach((l, i) => {
      for (const [e, x] of [
        [l.ends[0], arcs[i]!.xa],
        [l.ends[1], arcs[i]!.xb],
      ] as [string, number][]) {
        ends.set(e, [...(ends.get(e) ?? []), x]);
      }
    });
    for (const xs of ends.values()) {
      const sorted = [...xs].sort((p, q) => p - q);
      for (let i = 1; i < sorted.length; i += 1)
        expect(sorted[i] - sorted[i - 1]).toBeGreaterThan(10);
    }
  });

  it("a longer link goes deeper than a shorter one, so the arcs nest", () => {
    const { nv } = meshOf(4, () => true);
    const apex = (a: number, b: number) =>
      arcOf(nv.find((l) => l.ends[0] === `gpu${a}` && l.ends[1] === `gpu${b}`)!.path)!.apex;
    expect(apex(0, 2)).toBeGreaterThan(apex(0, 1) + 10);
    expect(apex(0, 3)).toBeGreaterThan(apex(0, 2) + 10);
    // Equal spans share a depth: the arcs of 0-2 and 1-3 cross once, they do not run side by side.
    expect(apex(1, 3)).toBeCloseTo(apex(0, 2), 5);
  });

  it("says an equal link code once, and puts a label on every arc when the codes differ", () => {
    const equal = meshOf(4, () => true);
    expect(equal.layout.nvNote).toBe("NV4 between every pair");
    expect(equal.nv.every((l) => l.labelAt === null)).toBe(true);

    const base = buildNodeModel(LIVE);
    const mixed = layoutNode({
      ...base,
      nvPairs: base.nvPairs.map((p, i) => (i === 0 ? { ...p, label: "NV2" } : p)),
    });
    const nv = mixed.links.filter((l) => l.kind === "nvlink");
    expect(mixed.nvNote).toBeNull();
    expect(nv.every((l) => l.labelAt !== null && l.labelAt.boxed)).toBe(true);
    // Each label sits on the apex of its own arc, and no two label boxes (34 x 16) touch.
    const boxes = nv.map((l) => ({
      x: l.labelAt!.x - 17,
      y: l.labelAt!.y - 8,
      w: 34,
      h: 16,
      apex: arcOf(l.path)!.apex,
    }));
    for (const b of boxes) expect(b.y + 8).toBeCloseTo(b.apex, 5);
    for (let i = 0; i < boxes.length; i += 1)
      for (let j = i + 1; j < boxes.length; j += 1)
        expect(boxesOverlap(boxes[i], boxes[j])).toBe(false);
  });

  it("the arcs and their labels stay inside the node's height", () => {
    const { layout } = meshOf(4, () => true);
    for (const l of layout.links.filter((x) => x.kind === "nvlink")) {
      expect(arcOf(l.path)!.apex).toBeLessThan(layout.height);
    }
  });
});

describe("notes of a cached kind answer on another host", () => {
  const DOC = fixture("node-documented.json");

  it("rewrites the host named in the backend note to the inspected host", () => {
    const model = buildNodeModel(DOC, {
      host: "node6488",
      hosts: ["node6481", "node6488"],
    });
    expect(model.notes.join(" ")).toContain("no running job on node6488 to probe it");
    expect(model.notes.join(" ")).not.toContain("node6481");
  });

  it("rewrites whole host names only, among very many hosts", () => {
    const hosts = Array.from({ length: 200_000 }, (_, i) => `node${i}`);
    const notes = normalizeNoteHosts(
      ["node1 is not node1x, nor node1-ib; ask (node2)."],
      "here",
      hosts,
    );
    expect(notes).toEqual(["here is not node1x, nor node1-ib; ask (here)."]);
  });

  it("says 'this node' when no inspected host is known", () => {
    const notes = normalizeNoteHosts(DOC.notes, null, ["node6481"]);
    expect(notes.join(" ")).toContain("no running job on this node to probe it");
    expect(notes.join(" ")).not.toContain("node6481");
  });

  it("leaves notes alone when they name no other host", () => {
    const notes = normalizeNoteHosts(["From the preset, not measured."], "node6488", ["node6481"]);
    expect(notes).toEqual(["From the preset, not measured."]);
  });
});
