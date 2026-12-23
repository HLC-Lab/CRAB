/**
 * The wiring of a node tells the truth: the facts of the documented nodes, and the affinity letters
 * of `nvidia-smi topo -m` read in their order of closeness.
 */
import { describe, expect, it } from "vitest";
import { buildNodeModel } from "@/lib/nodeLayout";
import { nodeWiring, nvLinkText } from "@/lib/nodeWiring";
import { answer, read } from "./nodeWiringCases";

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
