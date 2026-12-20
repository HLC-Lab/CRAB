/**
 * The fabric stack at 50 000 nodes: the D8 budgets of plan 162, each asserted at 3x so a loaded
 * machine does not fail them, and each measured as the fastest of five runs (`bestOf`).
 *
 * The machine is the `huge50k` shape of tests/fabric_synth.py, built by `scaleHelpers.ts`; no
 * 50k-node JSON is committed. The layout of 50k nodes is timed by "the 50k budget" in
 * fabricLayout.spec.ts and not repeated here; the layout built below is only the input of the
 * hit-test case. Payload sizes at 50k are exact asserts in tests/test_fabric_scale.py.
 * `CRAB_SCALE_REPORT=1` prints every measured time next to its budget.
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { Fabric, QueueAnswer, QueueJob } from "@/api/types";
import {
  BUCKET_COUNT,
  STATE_ORDER,
  applyStates,
  buildFabricIndex,
  type FabricIndex,
} from "@/lib/fabricIndex";
import { hitTest, layoutFabric, type FabricLayout } from "@/lib/fabricLayout";
import { compressHostlist, expandHostlist } from "@/lib/hostlist";
import { buildJobModel, leafDominance } from "@/lib/jobOverlay";
import { NodeSelection } from "@/lib/selection";
import {
  CELLS,
  HOSTS_PER_LEAF,
  LEAVES,
  NODES,
  RUNS,
  bestOf,
  huge50kFabric,
  scatteredStates,
  seeded,
  span,
} from "./scaleHelpers";

/** The D8 budget and what the assert allows (3x), in milliseconds. */
const PARSE_INDEX = { budget: 150, limit: 450 };
const SELECTION_OP = { budget: 5, limit: 15 };
const COMPRESS = { budget: 50, limit: 150 };
const STATE_APPLY = { budget: 50, limit: 150 };
// The leaf level scans every node for a point in a gap (`looseNodeAt`): it measured 49.7 ms for
// 1 000 points against the 50 ms asked for, so only that level is allowed 3x.
const HIT_TEST = { budget: 50, limit: 50, leafLimit: 150 };
const JOB_OVERLAY = { budget: 100, limit: 300 };

function report(label: string, measured: number, budget: number): void {
  if (process.env.CRAB_SCALE_REPORT === "1") {
    const ratio = (measured / budget).toFixed(2);
    console.log(`scale ${label}: ${measured.toFixed(2)} ms, budget ${budget} ms, ratio ${ratio}`);
  }
}

describe("the huge50k machine", () => {
  const fabric = huge50kFabric();
  let index: FabricIndex;

  beforeAll(() => {
    index = buildFabricIndex(fabric);
  });

  it("has the counts of the shape", () => {
    expect(index.hosts).toHaveLength(NODES);
    expect(NODES).toBe(50000);
    expect(LEAVES).toBe(5000);
    expect(index.groups).toHaveLength(5251);
    expect(index.groups.filter((g) => g.level === 0)).toHaveLength(LEAVES);
    expect(index.groups.filter((g) => g.level === 1)).toHaveLength(CELLS);
    expect(index.roots).toHaveLength(1);
    expect(index.groups[index.groupIndexOf.get("cell250") as number].ranges).toEqual([
      [49800, 50000],
    ]);
    expect(index.indexOf.get("node50000")).toBe(49999);
  });

  it("parses and indexes the JSON answer in under 450 ms (3x the 150 ms budget)", () => {
    const text = JSON.stringify(fabric);
    const best = bestOf(RUNS, () => buildFabricIndex(JSON.parse(text) as Fabric));
    report("parse + index", best, PARSE_INDEX.budget);
    expect(best).toBeLessThan(PARSE_INDEX.limit);
  });

  describe("selection operations", () => {
    const cell = (id: string) => index.groups[index.groupIndexOf.get(id) as number];

    it("selects a cell in under 15 ms (3x the 5 ms budget)", () => {
      const selection = new NodeSelection(NODES);
      const ranges = cell("cell125").ranges;
      const best = bestOf(RUNS, () => {
        selection.clear();
        for (const [start, end] of ranges) selection.addRange(start, end, "select cell");
      });
      report("select a cell", best, SELECTION_OP.budget);
      expect(selection.count()).toBe(200);
      expect(best).toBeLessThan(SELECTION_OP.limit);
    });

    it("subtracts a leaf from a selected cell in under 15 ms", () => {
      const selection = new NodeSelection(NODES);
      for (const [start, end] of cell("cell125").ranges) selection.addRange(start, end);
      const leaf = index.groups[cell("cell125").children[3]];
      const best = bestOf(RUNS, () => {
        for (const [start, end] of leaf.ranges)
          selection.subtractRange(start, end, "subtract leaf");
      });
      report("subtract a leaf", best, SELECTION_OP.budget);
      expect(selection.count()).toBe(200 - HOSTS_PER_LEAF);
      expect(best).toBeLessThan(SELECTION_OP.limit);
    });

    it("inverts within a cell, by ranges and by mask, in under 15 ms each", () => {
      const selection = new NodeSelection(NODES);
      const ranges = cell("cell125").ranges;
      for (const [start, end] of ranges) selection.addRange(start + 50, end);
      const byRanges = bestOf(RUNS, () => selection.invertWithinRanges(ranges));
      report("invert within a cell (ranges)", byRanges, SELECTION_OP.budget);
      expect(byRanges).toBeLessThan(SELECTION_OP.limit);

      const mask = new Uint8Array(NODES);
      for (const [start, end] of ranges) mask.fill(1, start, end);
      const byMask = bestOf(RUNS, () => selection.invertWithin(mask));
      report("invert within a cell (mask)", byMask, SELECTION_OP.budget);
      expect(byMask).toBeLessThan(SELECTION_OP.limit);
      // Ten flips in all (five by ranges, five by mask): an even number leaves the 150 nodes selected.
      expect(selection.count()).toBe(150);
    });
  });

  it("compresses a scattered 10 000-node selection in under 150 ms (3x the 50 ms budget)", () => {
    const rand = seeded(11);
    const picked = new Set<number>();
    while (picked.size < 10_000) picked.add(Math.floor(rand() * NODES));
    const selection = new NodeSelection(NODES);
    selection.add([...picked]);
    expect(selection.count()).toBe(10_000);

    let text = "";
    const best = bestOf(RUNS, () => {
      text = selection.toHostlist(index.hosts);
    });
    report("hostlist compress 10k scattered", best, COMPRESS.budget);
    expect(best).toBeLessThan(COMPRESS.limit);
    // The text lists exactly the selected nodes, and compressing the names directly agrees.
    const names = expandHostlist(text);
    expect(names).toHaveLength(10_000);
    expect(new Set(names.map((name) => index.indexOf.get(name)))).toEqual(picked);
    expect(compressHostlist(names)).toBe(text);
  });

  it("applies a scattered state vector in under 150 ms (3x the 50 ms budget)", () => {
    const states = scatteredStates();
    let applied = applyStates(index, states);
    const best = bestOf(RUNS, () => {
      applied = applyStates(index, states);
    });
    report("apply a state vector", best, STATE_APPLY.budget);
    expect(best).toBeLessThan(STATE_APPLY.limit);

    const top = index.groupIndexOf.get("top") as number;
    const at = (state: string) =>
      applied.counts[top * BUCKET_COUNT + STATE_ORDER.indexOf(state as never)];
    expect(at("drained")).toBe(1500);
    expect(at("down")).toBe(500);
    expect(at("idle") + at("mixed") + at("allocated") + at("drained") + at("down")).toBe(NODES);
  });

  describe("on the laid-out map", () => {
    let layout: FabricLayout;

    beforeAll(() => {
      // Its time is the job of fabricLayout.spec.ts ("the 50k budget"); this is only the input.
      layout = layoutFabric({ index });
    });

    it("answers 1 000 random hit tests in under 50 ms (leaf level: 150 ms)", () => {
      expect(layout.nodeCount).toBe(NODES);
      const rand = seeded(3);
      const points: [number, number][] = [];
      for (let k = 0; k < 1000; k++)
        points.push([rand() * layout.world.w, rand() * layout.world.h]);
      for (const lod of ["machine", "cell", "leaf"] as const) {
        let hits = 0;
        const best = bestOf(RUNS, () => {
          hits = 0;
          for (const [x, y] of points) if (hitTest(layout, x, y, lod) !== null) hits += 1;
        });
        report(`1000 hit tests (${lod})`, best, HIT_TEST.budget);
        expect(hits).toBeGreaterThan(0);
        expect(best).toBeLessThan(lod === "leaf" ? HIT_TEST.leafLimit : HIT_TEST.limit);
      }
    });
  });

  it("builds the job overlay of 2 000 running jobs in under 300 ms (3x the 100 ms budget)", () => {
    // 2 000 jobs of 10 to 40 nodes (25 on average) tile the 50 000 nodes in order.
    const sizes = [10, 20, 25, 30, 40];
    const running: QueueJob[] = [];
    let next = 0;
    for (let j = 0; j < 2000; j++) {
      const size = sizes[j % sizes.length];
      running.push({
        id: String(1_000_001 + j),
        user: j % 7 === 0 ? "alice" : "bob",
        name: `job_${j}`,
        state: "running",
        slurm_state: "RUNNING",
        nodes: span(next, next + size - 1),
        node_count: size,
        reason: "None",
        expected_nodes: "",
        partition: "gpu",
        mine: j % 7 === 0,
        crab: false,
      });
      next += size;
    }
    expect(next).toBe(NODES);
    const queue: QueueAnswer = { schema: 2, running, pending: [], skipped: 0 };

    let model = buildJobModel(index, queue);
    let dominance = leafDominance(index, model);
    const best = bestOf(RUNS, () => {
      model = buildJobModel(index, queue);
      dominance = leafDominance(index, model);
    });
    report("job overlay, 2000 running jobs", best, JOB_OVERLAY.budget);
    expect(best).toBeLessThan(JOB_OVERLAY.limit);

    expect(model.running).toHaveLength(2000);
    expect(model.shared).toBe(0);
    expect(model.owner.every((owner) => owner >= 0)).toBe(true);
    expect(dominance.job).toHaveLength(index.groups.length);
  });
});
