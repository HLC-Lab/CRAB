import { describe, expect, it } from "vitest";
import type { components } from "@/api/generated";
import { fabricFacts, type FactOrigin } from "@/lib/fabricSources";

type Fabric = components["schemas"]["Fabric"];

const bare: Fabric = {
  fabric_version: 1,
  source: "slurm-topology",
  layout_hint: "tree",
  levels: [],
  groups: [],
  profiles: [{ id: "p", hosts: "node[1-4]", gpus: 0, source: "scheduler" }],
  hosts: "node[1-4]",
  unplaced: "",
  hash: "x",
};

const origins = (fabric: Fabric): Record<string, FactOrigin> =>
  Object.fromEntries(fabricFacts(fabric).map((r) => [r.what.split(" ")[0], r.from]));

describe("fabricFacts", () => {
  it("is the scheduler's for a plain tree, with the cables not known", () => {
    expect(origins(bare)).toEqual({
      Which: "scheduler",
      Shape: "scheduler",
      Node: "scheduler",
      Inside: "unknown",
      Number: "scheduler",
      Cables: "unknown",
    });
  });

  it("is the documentation's where the site describes the network", () => {
    const fabric: Fabric = {
      ...bare,
      physical: {
        source: "vendor sheet",
        kinds: [
          {
            name: "leaf",
            level: 0,
            switches: 1,
            node_links: { count: 1, gbps: 100 },
            topology: { numa: { "0": "0-3" } },
          },
        ],
      },
    };
    const out = origins(fabric);
    expect(out.Inside).toBe("documentation");
    expect(out.Number).toBe("documentation");
    expect(out.Cables).toBe("documentation");
    expect(out.Which).toBe("scheduler");
  });

  it("says nothing is known of a flat list of nodes", () => {
    const out = origins({ ...bare, source: "flat", layout_hint: "flat" });
    expect([out.Which, out.Shape, out.Number]).toEqual(["unknown", "unknown", "unknown"]);
  });

  it("takes the payload's own statement over anything worked out here", () => {
    const said = (source: "scheduler" | "measured" | "preset" | "none") => ({
      source,
      detail: `said by ${source}`,
    });
    const rows = fabricFacts({
      ...bare,
      facts: {
        tree: said("scheduler"),
        shape: said("scheduler"),
        node_kinds: said("scheduler"),
        node_internals: { ...said("measured"), measured: 1, total: 2 },
        switch_counts: said("preset"),
        link_counts: said("none"),
        link_speeds: said("measured"),
      },
    });
    expect(rows.map((r) => r.from)).toEqual([
      "scheduler",
      "scheduler",
      "scheduler",
      "measured",
      "documentation",
      "unknown",
      "measured",
    ]);
    expect(rows[3].note).toBe("said by measured");
  });
});
