/**
 * The wiring diagram of a node tells the truth: one wire per fact of `nodeWiring`, both ends on the
 * boxes they name, no wire through a part it does not belong to, no overlapping boxes or words, and
 * the affinity letters of `nvidia-smi topo -m` read in their order of closeness.
 */
import { describe, expect, it } from "vitest";
import { NAME_BAND, buildInterior, type Interior, type NodeBox } from "@/lib/fabricSceneNode";
import { TILE_W } from "@/lib/fabricSceneLayout";
import { boxesOverlap, buildNodeModel } from "@/lib/nodeLayout";
import { nodeWiring, nvLinkText } from "@/lib/nodeWiring";
import { answer, CASES, read } from "./nodeWiringCases";

const EPS = 1e-6;

function parts(i: Interior): [string, NodeBox][] {
  return [
    ...i.gpus.map((b, n): [string, NodeBox] => [`gpu${n}`, b]),
    ...i.nics.map((b, n): [string, NodeBox] => [`nic${n}`, b]),
    ...i.disks.map((b, n): [string, NodeBox] => [`disk${n}`, b]),
    ...i.domains.map((d): [string, NodeBox] => [`numa${d.id}`, d]),
    ...i.switches.map((s): [string, NodeBox] => [s.id, s]),
    ...(i.nvswitch ? [["nvsw", i.nvswitch] as [string, NodeBox]] : []),
  ];
}

const boxesOf = (i: Interior, id: string): NodeBox[] => {
  if (id === "leaf") return [i.leaf];
  if (id.startsWith("socket")) return i.sockets.filter((s) => `socket${s.id}` === id);
  return parts(i)
    .filter(([n]) => n === id)
    .map(([, b]) => b);
};

const touches = (b: NodeBox, [x, y]: [number, number]) =>
  x >= b.x - EPS && x <= b.x + b.w + EPS && y >= b.y - EPS && y <= b.y + b.h + EPS;

/** Whether an axis-parallel segment runs through the inside of a box. */
function through([x0, y0]: [number, number], [x1, y1]: [number, number], b: NodeBox): boolean {
  const d = 0.005;
  return (
    Math.max(x0, x1) > b.x + d &&
    Math.min(x0, x1) < b.x + b.w - d &&
    Math.max(y0, y1) > b.y + d &&
    Math.min(y0, y1) < b.y + b.h - d
  );
}

describe.each(CASES)("the drawing of the %s", (_, detail, sharedBy) => {
  const model = buildNodeModel(detail, { leaf: null });
  const it0 = buildInterior(model, { sharedBy });
  const facts = nodeWiring(model).facts;

  it("has one wire per fact and no other wire", () => {
    const key = (f: (typeof facts)[number]) => `${f.from} ${f.to} ${f.kind} ${f.port ?? ""}`;
    expect(it0.wires.map((w) => key(w.fact)).sort()).toEqual(facts.map(key).sort());
    expect(new Set(facts.map(key)).size).toBe(facts.length);
  });

  it("starts and ends every wire on the boxes it names, at right angles", () => {
    for (const { fact, points } of it0.wires) {
      const first = points[0];
      const last = points[points.length - 1];
      expect(boxesOf(it0, fact.from).some((b) => touches(b, first))).toBe(true);
      if (fact.to === "off") expect(last[0]).toBeGreaterThan(0.3 - EPS);
      else expect(boxesOf(it0, fact.to).some((b) => touches(b, last))).toBe(true);
      for (let n = 1; n < points.length; n++) {
        const [ax, ay] = points[n - 1];
        const [bx, by] = points[n];
        expect(Math.abs(ax - bx) < EPS || Math.abs(ay - by) < EPS).toBe(true);
      }
    }
  });

  it("runs no wire through a part it does not belong to", () => {
    for (const { fact, points } of it0.wires) {
      for (let n = 1; n < points.length; n++) {
        for (const [id, box] of parts(it0)) {
          if (id === fact.from || id === fact.to) continue;
          // A thin line passes the NVSwitch bar through a gap drawn for it.
          if (id === "nvsw" && fact.kind === "pcie") continue;
          expect(
            through(points[n - 1], points[n], box),
            `${fact.from} to ${fact.to} crosses ${id}`,
          ).toBe(false);
        }
      }
    }
  });

  it("overlaps no two parts and keeps everything under the title strip", () => {
    const all = parts(it0);
    for (let a = 0; a < all.length; a++) {
      const [id, box] = all[a];
      expect(box.x, id).toBeGreaterThanOrEqual(0);
      expect(box.x + box.w, id).toBeLessThanOrEqual(TILE_W + EPS);
      expect(box.y, id).toBeGreaterThanOrEqual(NAME_BAND);
      expect(box.y + box.h, id).toBeLessThanOrEqual(it0.chassis.h + EPS);
      expect(box.h, id).toBeGreaterThan(0);
      for (let b = a + 1; b < all.length; b++) {
        expect(boxesOverlap(box, all[b][1]), `${id} over ${all[b][0]}`).toBe(false);
      }
    }
  });

  it("puts no words over a wire, another part or other words", () => {
    for (let a = 0; a < it0.labels.length; a++) {
      const l = it0.labels[a];
      for (const [id, box] of parts(it0)) {
        // A domain's words are inside its own box; a part's words inside the part.
        if (id !== l.owner)
          expect(boxesOverlap(l.box, box), `${l.options[0]} on ${id}`).toBe(false);
      }
      for (const { fact, points } of it0.wires) {
        for (let n = 1; n < points.length; n++) {
          expect(
            through(points[n - 1], points[n], l.box),
            `${l.options[0]} on ${fact.from} to ${fact.to}`,
          ).toBe(false);
        }
      }
      for (let b = a + 1; b < it0.labels.length; b++) {
        expect(
          boxesOverlap(l.box, it0.labels[b].box),
          `${l.options[0]} on ${it0.labels[b].options[0]}`,
        ).toBe(false);
      }
      expect([11, 12, 14]).toContain(l.size);
    }
  });
});

const of = (name: string) => buildNodeModel(read(name), { leaf: null });
const wires = (name: string) =>
  nodeWiring(of(name)).facts.map((f) => `${f.kind} ${f.from}>${f.to}`);

describe("the documented nodes", () => {
  it("the GPU node: one HCA behind one switch with one GPU per NUMA domain, NV6 on each pair", () => {
    const w = wires("node-documented.json");
    for (const [nic, gpu, numa] of [
      [0, 0, 0],
      [1, 1, 1],
      [3, 2, 2],
      [4, 3, 3],
    ]) {
      const sw = nodeWiring(of("node-documented.json")).switches[gpu].id;
      expect(w).toContain(`pcie nic${nic}>${sw}`);
      expect(w).toContain(`pcie gpu${gpu}>${sw}`);
      expect(w).toContain(`pcie gpu${gpu}>numa${numa}`);
      expect(w).toContain(`cable nic${nic}>leaf`);
    }
    // The Ethernet card has only NODE affinity: its own domain, and a stub.
    expect(w).toContain("pcie nic2>numa1");
    expect(w).toContain("stub nic2>off");
    expect(w.filter((x) => x.startsWith("nvlink"))).toHaveLength(6);
    expect(w).toContain("socket socket0>socket1");
    expect(w).toContain("disk disk0>numa3");
    const nv = nodeWiring(of("node-documented.json")).facts.find((f) => f.kind === "nvlink");
    expect(nv?.detail).toBe("6 links, 300 GB/s per pair");
  });

  it("the CPU node: one card on socket 0, a disk on socket 1", () => {
    expect(wires("node-documented-cpu.json").sort()).toEqual([
      "cable nic0>leaf",
      "disk disk0>numa1",
      "pcie nic0>numa0",
      "socket socket0>socket1",
    ]);
  });

  it("claims no NVLink bandwidth for a generation it does not know", () => {
    const model = of("node-documented.json");
    model.gpus[0].name = "B200";
    expect(nvLinkText(model, 4)).toBe("4 links");
  });
});

/** Two GPUs and one card with the matrix cells given in one direction only. */
function matrix(toGpu0: string, toGpu1: string, fromCard: boolean) {
  const cells: Record<string, Record<string, string>> = fromCard
    ? { NIC0: { GPU0: toGpu0, GPU1: toGpu1 } }
    : { GPU0: { NIC0: toGpu0 }, GPU1: { NIC0: toGpu1 } };
  return nodeWiring(
    buildNodeModel(
      answer({
        numa: { "0": "0-63" },
        gpus: [{ numa: 0 }, { numa: 0 }],
        nics: [{ dev: "mlx5_0:1", numa: 0, rate_mbps: 100000, link_layer: "InfiniBand" }],
        gpu_links: {
          gpus: ["GPU0", "GPU1"],
          nics: ["NIC0"],
          nic_names: { NIC0: "mlx5_0" },
          matrix: cells,
        },
      }),
      { leaf: null },
    ),
  );
}

describe.each([true, false])("the affinity letters (read from the card: %s)", (fromCard) => {
  const joined = (a: string, b: string) => matrix(a, b, fromCard).switches.flatMap((s) => s.gpus);

  it("join the closest GPUs only: PIX before PXB", () => {
    expect(joined("PXB", "PIX")).toEqual([1]);
    expect(joined("PIX", "PXB")).toEqual([0]);
    expect(joined("PXB", "PXB")).toEqual([0, 1]);
    expect(joined("PXB", "SYS")).toEqual([0]);
  });

  it("join no GPU for PHB, NODE or SYS: the card hangs off its domain", () => {
    for (const far of ["PHB", "NODE", "SYS"]) {
      const w = matrix(far, far, fromCard);
      expect(w.switches).toEqual([]);
      expect(w.facts).toContainEqual(expect.objectContaining({ from: "nic0", to: "numa0" }));
    }
  });
});

describe("what is not known", () => {
  it("draws no wire for it and marks the part", () => {
    const i = buildInterior(buildNodeModel(CASES[7][1], { leaf: null }));
    expect(i.wiring.unlinked).toEqual(new Set(["gpu1", "nic2"]));
    expect(i.wiring.facts.some((f) => f.from === "gpu1")).toBe(false);
    expect(i.labels.filter((l) => l.options[0] === "link not known")).toHaveLength(2);
  });

  it("wires nothing on a node Slurm alone describes", () => {
    const i = buildInterior(buildNodeModel(CASES[9][1], { leaf: null }));
    expect(i.wires).toEqual([]);
    expect(i.wiring.unlinked).toEqual(new Set(["gpu0", "gpu1"]));
  });
});
