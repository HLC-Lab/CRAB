import { describe, expect, it } from "vitest";
import { factGroups } from "@/lib/nodeFacts";
import { buildNodeModel } from "@/lib/nodeLayout";
import { read } from "./nodeWiringCases";

const rows = (name: string) =>
  Object.fromEntries(
    factGroups(buildNodeModel(read(name), { leaf: null })).map((g) => [g.title, g.rows]),
  );

describe("the node panel's facts", () => {
  it("groups a GPU node and says the NVLinks once", () => {
    const facts = rows("node-live.json");
    expect(Object.keys(facts)).toEqual(["CPU", "Memory", "GPUs", "Network"]);
    expect(facts.CPU).toContain("1 socket, 32 cores");
    expect(facts.CPU).toContain("2 NUMA domains, 16 + 16 cores");
    expect(facts.GPUs[0]).toBe("4 × A100-SXM, 64 GB");
    expect(facts.GPUs[1]).toMatch(/^NVLink 4 links.* per pair$/);
    expect(facts.GPUs).toHaveLength(2);
    expect(facts.Network).toHaveLength(4);
    expect(facts.Network[0]).toMatch(/^mlx5_0 · .* · PXB · GPU0 · NUMA 0$/);
  });

  it("has no GPU group on a CPU node", () => {
    expect(rows("node-cpu.json").GPUs).toBeUndefined();
  });
});
