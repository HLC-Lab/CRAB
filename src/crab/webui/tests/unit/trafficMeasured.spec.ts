/**
 * Measured traffic: the `crab traffic` answer (the real fixture cells23.traffic.json, plus small
 * edits of it) turned into per-node NIC loads and per-cable link loads over the cells23 and dfly
 * layouts. Literal expectations come from reading the fixture's numbers by hand.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Fabric, TrafficAnswer } from "@/api/types";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { layoutFabric } from "@/lib/fabricLayout";
import { layoutInputOf } from "@/lib/fabricMapCard";
import {
  HIGH_WAIT_FLOOR,
  measureTraffic,
  measuredCableLine,
  measuredNodeLines,
  pickSource,
} from "@/lib/trafficMeasured";

function read<T>(name: string): T {
  const url = new URL(`./../fixtures/fabric/${name}`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), "utf8")) as T;
}

const fabric = read<{ fabric: Fabric }>("cells23.json").fabric;
const index = buildFabricIndex(fabric);
const layout = layoutFabric(layoutInputOf(fabric, index));
const answer = read<TrafficAnswer>("cells23.traffic.json");

function cableOf(from: string, to: string): number {
  return layout.cables.findIndex((c) => c.from === from && c.to === to);
}

describe("node NIC rates", () => {
  const m = measureTraffic(index, layout, answer);

  it("is available and counts the 12 measured nodes", () => {
    expect(m.available).toBe(true);
    expect(m.reason).toBeNull();
    expect(m.nodes).toBe(12);
  });

  it("scales a node by its busiest NIC direction over the busiest of the answer (11 Gb/s)", () => {
    expect(m.peakGbps).toBe(11);
    const at = (host: string) => index.indexOf.get(host)!;
    expect(m.load.node![at("node4204")]).toBe(1);
    expect(m.load.node![at("node4201")]).toBeCloseTo(1 / 11, 6);
    expect(m.load.node![at("node0281")]).toBeCloseTo(9 / 11, 6);
    expect(m.load.nodeKnown![at("node4204")]).toBe(1);
  });

  it("leaves every node of nobody's job unknown, so its cable is dashed", () => {
    const at = index.indexOf.get("node0001")!;
    expect(m.load.nodeKnown![at]).toBe(0);
    const known = Array.from(m.load.nodeKnown!).reduce((s, v) => s + v, 0);
    expect(known).toBe(12);
  });

  it("calls a wait high from half the busiest port on, and from 50 ticks a second", () => {
    const at = (host: string) => index.indexOf.get(host)!;
    // The busiest port waits 755/s: 331/s is below half of it, 424/s above.
    expect(m.nics.get(at("node4200"))![0].waitHigh).toBe(false);
    expect(m.nics.get(at("node4203"))![0].waitHigh).toBe(true);
    expect(m.nics.get(at("node4204"))![0].waitHigh).toBe(true);
    expect(m.nics.get(at("node4199"))![0].waitHigh).toBe(false);
    expect(HIGH_WAIT_FLOOR).toBe(50);
  });

  it("does not call a quiet cluster congested: a lone port at 3/s is not high", () => {
    const quiet: TrafficAnswer = {
      ...answer,
      hosts: {
        node0001: {
          job: "1",
          nics: [
            { name: "mlx5_0:1", kind: "infiniband", gbps_out: 1, gbps_in: 0, xmit_wait_per_s: 3 },
          ],
        },
      },
      links: [],
    };
    const q = measureTraffic(index, layout, quiet);
    expect(q.nics.get(index.indexOf.get("node0001")!)![0].waitHigh).toBe(false);
  });

  it("writes the hover lines per NIC, with the host, the rates and the source", () => {
    const at = index.indexOf.get("node4204")!;
    expect(measuredNodeLines(index, m, at)).toEqual([
      "node4204 mlx5_0:1: 11.0 Gb/s out, 1.0 in · xmit_wait high · measured",
      "node4204 mlx5_1:1: 11.0 Gb/s out, 1.0 in · xmit_wait high · measured",
    ]);
    const mild = index.indexOf.get("node4200")!;
    expect(measuredNodeLines(index, m, mild)[0]).toBe(
      "node4200 mlx5_0:1: 5.0 Gb/s out, 1.0 in · xmit_wait 331/s · measured",
    );
    expect(measuredNodeLines(index, m, index.indexOf.get("node0001")!)).toEqual([]);
  });

  it("keeps a rate that is null as unknown and says so", () => {
    const odd: TrafficAnswer = {
      ...answer,
      hosts: {
        node0001: {
          job: "1",
          nics: [
            { name: "cxi0", kind: "cxi", gbps_out: null, gbps_in: null, xmit_wait_per_s: null },
          ],
        },
      },
      links: [],
    };
    const o = measureTraffic(index, layout, odd);
    expect(o.nodes).toBe(0);
    expect(o.available).toBe(false);
    expect(measuredNodeLines(index, o, index.indexOf.get("node0001")!)).toEqual([
      "node0001 cxi0: no rate · measured",
    ]);
  });
});

describe("admin link loads", () => {
  const m = measureTraffic(index, layout, answer);

  it("maps a link to the cable between the same two groups, in either order", () => {
    const up = cableOf("cell001", "top");
    expect(m.load.value[up]).toBeCloseTo(0.62, 6);
    expect(m.load.dashed[up]).toBe(0);
    expect(m.load.value[cableOf("cell023", "top")]).toBeCloseTo(0.91, 6);
    expect(m.load.value[cableOf("cell002", "top")]).toBeCloseTo(0.08, 6);
    expect(m.cableWait[cableOf("cell023", "top")]).toBe(15400);
    expect(m.cableWaitHigh[cableOf("cell023", "top")]).toBe(1);
    expect(m.cableWaitHigh[cableOf("cell001", "top")]).toBe(0);
    expect(Number.isNaN(m.cableWait[cableOf("cell002", "top")])).toBe(true);
  });

  it("matches a link given the other way round", () => {
    const swapped: TrafficAnswer = {
      ...answer,
      links: [{ a: "top", b: "cell005", load: 0.4, xmit_wait: null }],
    };
    const s = measureTraffic(index, layout, swapped);
    expect(s.load.value[cableOf("cell005", "top")]).toBeCloseTo(0.4, 6);
    expect(s.matched).toBe(1);
  });

  it("lists links the map has no cable for as unmatched, and does not draw them", () => {
    // sw0029 hangs under cell002 in this fabric, so "sw0029 ↔ cell001" is no cable.
    expect(m.matched).toBe(3);
    // Switches the map knows are named as the map names them; "nowhere" keeps its raw id.
    expect(m.unmatched).toEqual(["leaf 2.11 ↔ cell 1"]);
    const unknown: TrafficAnswer = {
      ...answer,
      links: [{ a: "nowhere", b: "cell001", load: 0.5, xmit_wait: null }],
    };
    const u = measureTraffic(index, layout, unknown);
    expect(u.unmatched).toEqual(["nowhere ↔ cell 1"]);
    expect(u.load.dashed.every((d) => d === 1)).toBe(true);
  });

  it("dashes the cables nobody reported, never draws them as idle", () => {
    expect(m.load.dashed[cableOf("cell003", "top")]).toBe(1);
    expect(m.load.value[cableOf("cell003", "top")]).toBe(0);
  });

  it("clamps a load to 0..1", () => {
    const wild: TrafficAnswer = {
      ...answer,
      links: [{ a: "cell001", b: "top", load: 1.7, xmit_wait: null }],
    };
    expect(measureTraffic(index, layout, wild).load.value[cableOf("cell001", "top")]).toBe(1);
  });

  it("writes the cable line with the names of the map and the source", () => {
    expect(measuredCableLine(layout, m, cableOf("cell023", "top"))).toBe(
      "cell023 → top: 91 % of link rate · xmit_wait high · measured",
    );
    expect(measuredCableLine(layout, m, cableOf("cell001", "top"))).toBe(
      "cell001 → top: 62 % of link rate · xmit_wait 880/s · measured",
    );
    expect(measuredCableLine(layout, m, cableOf("cell003", "top"))).toBe(
      "cell003 → top: no counter · measured",
    );
  });

  it("sums the matched links per tier", () => {
    expect(m.tiers.map((t) => [t.label, t.cables, t.loaded])).toEqual([["cell → top", 3, 3]]);
  });
});

describe("nothing measured", () => {
  it("falls back with the reason: measured false and a note", () => {
    const empty: TrafficAnswer = {
      schema: 2,
      measured: false,
      links_stale: false,
      skipped_jobs: 0,
      hosts: {},
      links: [],
      notes: ["No measurement: no running job of yours."],
    };
    const m = measureTraffic(index, layout, empty);
    expect(m.available).toBe(false);
    expect(m.reason).toBe("No measurement: no running job of yours.");
    expect(m.nodes).toBe(0);
  });

  it("reads available: false (a local preset) as its note", () => {
    const local = {
      schema: 2,
      measured: false,
      links_stale: false,
      skipped_jobs: 0,
      available: false,
      note: "A local preset has no jobs to measure.",
    } as TrafficAnswer;
    const m = measureTraffic(index, layout, local);
    expect(m.available).toBe(false);
    expect(m.reason).toBe("A local preset has no jobs to measure.");
  });

  it("is not available before the first answer", () => {
    expect(measureTraffic(index, layout, null).available).toBe(false);
  });
});

describe("which source the map draws", () => {
  it("prefers measured, then estimated, then none", () => {
    expect(pickSource(true, true, null)).toEqual({ source: "measured", both: true });
    expect(pickSource(true, false, null)).toEqual({ source: "estimated", both: false });
    expect(pickSource(false, true, null)).toEqual({ source: "measured", both: false });
    expect(pickSource(false, false, null)).toEqual({ source: "none", both: false });
  });

  it("honours the user's pick only when that source has data", () => {
    expect(pickSource(true, true, "estimated").source).toBe("estimated");
    expect(pickSource(true, false, "measured").source).toBe("estimated");
    expect(pickSource(false, true, "estimated").source).toBe("measured");
  });
});
