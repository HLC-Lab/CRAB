/**
 * Estimated traffic: the load of each cable worked out from the running jobs of the queue. Pure
 * logic over the real cells23 (tree) and dfly (dragonfly) fixtures and a small inline torus. The
 * expectations are literal numbers worked out by hand from the model in the module's header.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Fabric, QueueAnswer, QueueJob } from "@/api/types";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { layoutFabric, type FabricLayout } from "@/lib/fabricLayout";
import { layoutInputOf } from "@/lib/fabricMapCard";
import { buildJobModel } from "@/lib/jobOverlay";
import { estimateLine, estimateTraffic, levelWord, percent } from "@/lib/trafficEstimate";
import { withGlobalLinks } from "./globalLinks";

function fixture(name: string): Fabric {
  const url = new URL(`./../fixtures/fabric/${name}`, import.meta.url);
  return withGlobalLinks(JSON.parse(readFileSync(fileURLToPath(url), "utf8")).fabric as Fabric);
}

/** With `older`, the answer of a CRAB that says no joins: the layout's cables are all there is. */
function setup(name: string, older = false) {
  const fabric = fixture(name);
  if (older) delete fabric.joins;
  const index = buildFabricIndex(fabric);
  const layout = layoutFabric(layoutInputOf(fabric, index));
  return { index, layout };
}

function job(id: string, nodes: string): QueueJob {
  const count = nodes.split(/[[\],]/).length;
  return {
    id,
    user: "alice",
    name: "j" + id,
    state: "RUNNING",
    slurm_state: "RUNNING",
    nodes,
    node_count: count,
    reason: "None",
    expected_nodes: "",
    partition: "cpu",
    mine: false,
    crab: false,
  };
}

function queueOf(...jobs: QueueJob[]): QueueAnswer {
  return {
    schema: 2,
    queue_version: 1,
    visibility: "all",
    running: jobs,
    pending: [],
  } as unknown as QueueAnswer;
}

/** The cables that carry load, as "from>to": value. */
function loaded(layout: FabricLayout, value: Float32Array): Record<string, number> {
  const out: Record<string, number> = {};
  layout.cables.forEach((c, i) => {
    if (value[i] > 0) out[`${c.from}>${c.to}`] = Math.round(value[i] * 1000) / 1000;
  });
  return out;
}

describe("a tree (cells23)", () => {
  const { index, layout } = setup("cells23.json");

  function estimate(...jobs: QueueJob[]) {
    return estimateTraffic(index, layout, buildJobModel(index, queueOf(...jobs)));
  }

  it("a job inside one leaf adds nothing to any uplink", () => {
    const e = estimate(job("1", "node[0001-0010]"));
    expect(e.available).toBe(true);
    expect(e.peak).toBe(0);
    expect(loaded(layout, e.load.value)).toEqual({});
    expect(e.note).toContain("no uplink carries job traffic");
  });

  it("a job over two leaves of one cell loads those two leaf uplinks and nothing above", () => {
    // Leaves sw0001 (nodes 1-10) and sw0002 (11-20) of cell001: 10 nodes each, N = 20.
    const e = estimate(job("1", "node[0001-0020]"));
    expect(loaded(layout, e.load.value)).toEqual({ "sw0001>cell001": 1, "sw0002>cell001": 1 });
    expect(e.peak).toBe(5);
    expect(e.jobs).toBe(1);
  });

  it("a job over two cells loads the leaf uplinks and both cells' uplinks", () => {
    // sw0018 (171-180) is the last leaf of cell001, sw0019 (181-190) the first of cell002.
    const e = estimate(job("1", "node[0171-0190]"));
    expect(loaded(layout, e.load.value)).toEqual({
      "sw0018>cell001": 1,
      "sw0019>cell002": 1,
      "cell001>top": 1,
      "cell002>top": 1,
    });
  });

  it("an uneven job loads the smaller side less: n * (N - n) / N, then divided by the peak", () => {
    // 15 nodes in sw0018's last... take 175-180 (6 in cell001) and 181-190 (10 in cell002), N = 16.
    const e = estimate(job("1", "node[0175-0190]"));
    const l = loaded(layout, e.load.value);
    // Leaf sw0018 holds 6, sw0019 holds 10: raw 6*10/16 = 3.75 each; cells hold the same.
    expect(l["sw0018>cell001"]).toBe(1);
    expect(l["sw0019>cell002"]).toBe(1);
    expect(e.peak).toBeCloseTo(3.75, 6);
  });

  it("adds up several jobs and normalises by the busiest cable, which reads 100 %", () => {
    const e = estimate(
      job("1", "node[0001-0020]"), // 10 + 10: raw 5 on two leaf uplinks
      job("2", "node[0001-0004,0011-0012]"), // 4 + 2: raw 4*2/6 = 1.333 on the same two
      job("3", "node[0171-0190]"), // raw 5 on two leaf uplinks and two cell uplinks
    );
    const l = loaded(layout, e.load.value);
    // sw0001: 5 + 4/3 = 6.333, sw0002 the same, cells: 5 each.
    expect(e.peak).toBeCloseTo(5 + 4 / 3, 5);
    expect(l["sw0001>cell001"]).toBe(1);
    expect(l["cell001>top"]).toBeCloseTo(5 / (5 + 4 / 3), 3);
    expect(percent(e.load.value[e.busiest])).toBe(100);
    expect(estimateLine(layout, e, e.busiest)).toMatch(/^sw000[12] → cell001: 100 % · estimated$/);
  });

  it("is deterministic: the same queue gives the same numbers", () => {
    const jobs = [job("1", "node[0001-0020]"), job("2", "node[0171-0190]")];
    const a = estimate(...jobs);
    const b = estimate(...jobs);
    expect(Array.from(a.load.value)).toEqual(Array.from(b.load.value));
    expect(a.busiest).toBe(b.busiest);
  });

  it("estimates every cable: nothing is dashed", () => {
    const e = estimate(job("1", "node[0171-0190]"));
    expect(e.load.dashed.every((d) => d === 0)).toBe(true);
    expect(e.load.value).toHaveLength(layout.cables.length);
  });

  it("says plainly there is nothing to estimate without running jobs, and with no model", () => {
    const none = estimate();
    expect(none.available).toBe(false);
    expect(none.note).toBe("No running jobs to estimate from.");
    const missing = estimateTraffic(index, layout, null);
    expect(missing.available).toBe(false);
  });

  it("sums the load per tier and names the tiers from the fabric: leaf → cell, cell → top", () => {
    const e = estimate(job("1", "node[0171-0190]"));
    expect(e.tiers.map((t) => t.label)).toEqual(["leaf → cell", "cell → top"]);
    const [leaf, cell] = e.tiers;
    expect(leaf.cables).toBe(396);
    expect(leaf.loaded).toBe(2);
    expect(cell.cables).toBe(23);
    expect(cell.loaded).toBe(2);
    expect(leaf.peak).toBe(1);
    expect(leaf.share + cell.share).toBeCloseTo(1, 6);
  });

  it("names a level by its stem when the fabric calls it levelN", () => {
    expect(levelWord(index, 0)).toBe("leaf");
    expect(levelWord(index, 1)).toBe("cell");
    expect(levelWord(index, 2)).toBe("top");
    expect(levelWord(index, 7)).toBe("level 7");
  });
});

describe("a dragonfly (dfly)", () => {
  const { index, layout } = setup("dfly.json", true);

  it("a job over two groups loads the global link between them and no other", () => {
    // cell001 holds nodes 1-128, cell002 129-256. Nodes 120-140: 9 in cell001, 12 in cell002.
    const model = buildJobModel(index, queueOf(job("1", "node[0120-0140]")));
    const e = estimateTraffic(index, layout, model);
    expect(loaded(layout, e.load.value)).toEqual({ "cell001>cell002": 1 });
    expect(e.peak).toBeCloseTo((9 * 12) / 21, 6);
    expect(e.tiers.map((t) => t.label)).toEqual(["global"]);
    expect(e.tiers[0].loaded).toBe(1);
    expect(e.tiers[0].cables).toBe(120);
  });

  it("a job inside one group loads no global link", () => {
    const model = buildJobModel(index, queueOf(job("1", "node[0001-0100]")));
    const e = estimateTraffic(index, layout, model);
    expect(e.peak).toBe(0);
  });
});

describe("a torus", () => {
  it("has no estimate yet and says so", () => {
    const { index, layout } = setup("torus.json");
    expect(layout.strategy).toBe("lattice");
    const model = buildJobModel(index, queueOf(job("1", "tor[001-004]")));
    const e = estimateTraffic(index, layout, model);
    expect(e.available).toBe(false);
    expect(e.note).toBe("No traffic estimate for a torus yet.");
  });
});

describe("groups linked directly", () => {
  const across = (links: number | null): NonNullable<Fabric["joins"]>[number] => ({
    from: { set: "groups", level: 1 },
    to: { set: "groups", level: 1 },
    scope: "across",
    level: 1,
    pattern: "every",
    links,
    net: "fabric",
    source: "preset",
  });

  function estimate(links: number | null) {
    const fabric = fixture("dfly.json");
    fabric.joins = [across(links)];
    const index = buildFabricIndex(fabric);
    const layout = layoutFabric(layoutInputOf(fabric, index));
    const model = buildJobModel(index, queueOf(job("1", "node[0120-0140]")));
    return estimateTraffic(index, layout, model);
  }

  it("shares two groups' traffic between the links the join counts", () => {
    const e = estimate(18);
    // 9 nodes in one cell, 12 in the other: 9 * 12 / 21 over 18 links, the only load there is.
    expect([...e.load.across!.value.values()]).toEqual([1]);
    expect(e.peak).toBeCloseTo((9 * 12) / 21 / 18, 6);
    expect(e.tiers.find((t) => t.key === "global")).toMatchObject({ loaded: 1, peak: 1 });
  });

  it("says no share when the join gives no count", () => {
    expect(estimate(null).load.across).toBeUndefined();
  });
});
