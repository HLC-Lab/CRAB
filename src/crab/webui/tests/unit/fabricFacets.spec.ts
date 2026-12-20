/**
 * The fabric view's pure logic: facet masks and counts, the dimmed states the map draws, the
 * hostlist box both ways, the result bar's numbers and the mode in the URL. Expected values are
 * literals worked out from the real cells23 fixture with the Python engine's hostlist code (4248
 * nodes, 3600 gpu nodes and 648 cpu nodes, 1538 idle of which 278 are cpu nodes), never recomputed
 * by the code under test.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import type { Fabric } from "@/api/types";
import {
  FABRIC_MODES,
  NO_FACETS,
  applyHostlistText,
  copyHostlist,
  countMask,
  dimStates,
  facetMask,
  facetOptions,
  facetsActive,
  fabricCounts,
  hasLiveState,
  hostlistText,
  modeFromQuery,
  modeQuery,
  stateCounts,
  summarizeSelection,
  summaryLine,
  summaryParts,
  clockText,
  dateText,
  withMode,
  type Facets,
} from "@/lib/fabricFacets";
import {
  BUCKET_COUNT,
  STATE_ORDER,
  UNKNOWN_BUCKET,
  applyStates,
  buildFabricIndex,
} from "@/lib/fabricIndex";
import { NodeSelection } from "@/lib/selection";

function read(name: string): { fabric: Fabric; states: Record<string, string> } {
  const dir = "./../fixtures/fabric/";
  const parse = (file: string) =>
    JSON.parse(readFileSync(fileURLToPath(new URL(`${dir}${file}`, import.meta.url)), "utf8"));
  return { fabric: parse(`${name}.json`).fabric, states: parse(`${name}.state.json`).states };
}

const cells = read("cells23");
const index = buildFabricIndex(cells.fabric);
const states = applyStates(index, cells.states);
const IDLE = STATE_ORDER.indexOf("idle");

function facets(patch: Partial<Facets>): Facets {
  return { ...NO_FACETS(), ...patch };
}

function count(f: Facets): number {
  return countMask(facetMask(index, states, f), index.hosts.length);
}

describe("facet masks and counts on cells23", () => {
  it("no facet means no mask and every node", () => {
    expect(facetsActive(NO_FACETS())).toBe(false);
    expect(facetMask(index, states, NO_FACETS())).toBeNull();
    expect(countMask(null, index.hosts.length)).toBe(4248);
  });

  it("partition, gpu type and feature each match the nodes of their profiles", () => {
    expect(count(facets({ partitions: ["gpu"] }))).toBe(3600);
    expect(count(facets({ partitions: ["cpu"] }))).toBe(648);
    expect(count(facets({ partitions: ["gpu", "cpu"] }))).toBe(4248);
    expect(count(facets({ gpuTypes: ["a100"] }))).toBe(3600);
    expect(count(facets({ gpuTypes: ["none"] }))).toBe(648);
    expect(count(facets({ features: ["a100"] }))).toBe(3600);
    expect(count(facets({ features: ["gpu"] }))).toBe(3600);
    expect(count(facets({ features: ["nope"] }))).toBe(0);
  });

  it("idle now uses the applied states", () => {
    expect(count(facets({ idleNow: true }))).toBe(1538);
    const mask = facetMask(index, states, facets({ idleNow: true }))!;
    // Node 0001 is allocated, node 0211 is idle.
    expect(mask[index.indexOf.get("node0001")!]).toBe(0);
    expect(mask[index.indexOf.get("node0211")!]).toBe(1);
  });

  it("combining facets is AND", () => {
    expect(count(facets({ partitions: ["cpu"], idleNow: true }))).toBe(278);
    expect(count(facets({ partitions: ["gpu"], idleNow: true }))).toBe(1260);
    expect(count(facets({ partitions: ["cpu"], gpuTypes: ["a100"] }))).toBe(0);
    expect(count(facets({ partitions: ["gpu"], features: ["a100"], gpuTypes: ["a100"] }))).toBe(
      3600,
    );
  });

  it("idle now without live state changes nothing", () => {
    expect(facetMask(index, null, facets({ idleNow: true }))).toBeNull();
    expect(countMask(facetMask(index, null, facets({ partitions: ["cpu"] })), 4248)).toBe(648);
  });

  it("option counts follow the other facets, not their own", () => {
    const all = facetOptions(index, states, NO_FACETS());
    expect(all.partitions).toEqual([
      { value: "cpu", count: 648 },
      { value: "gpu", count: 3600 },
    ]);
    expect(all.gpuTypes).toEqual([
      { value: "a100", count: 3600 },
      { value: "none", count: 648 },
    ]);
    expect(all.features).toEqual([
      { value: "a100", count: 3600 },
      { value: "gpu", count: 3600 },
    ]);
    const idle = facetOptions(index, states, facets({ idleNow: true }));
    expect(idle.partitions).toEqual([
      { value: "cpu", count: 278 },
      { value: "gpu", count: 1260 },
    ]);
    // Picking the cpu partition leaves its own options alone but narrows the others.
    const cpu = facetOptions(index, states, facets({ partitions: ["cpu"] }));
    expect(cpu.partitions).toEqual(all.partitions);
    expect(cpu.gpuTypes).toEqual([
      { value: "a100", count: 0 },
      { value: "none", count: 648 },
    ]);
  });

  it("the dimmed states keep matching nodes and send the rest to no state", () => {
    const mask = facetMask(index, states, facets({ idleNow: true }))!;
    const dim = dimStates(index, states, mask);
    let idle = 0;
    let unknown = 0;
    for (let i = 0; i < dim.codes.length; i++) {
      if (dim.codes[i] === IDLE) idle += 1;
      else if (dim.codes[i] === UNKNOWN_BUCKET) unknown += 1;
    }
    expect(idle).toBe(1538);
    expect(unknown).toBe(2710);
    // The top group's counts were recounted over the whole fabric.
    const top = index.groupIndexOf.get("top")!;
    expect(dim.counts[top * BUCKET_COUNT + IDLE]).toBe(1538);
    expect(dim.counts[top * BUCKET_COUNT + UNKNOWN_BUCKET]).toBe(2710);
    // The real states are untouched.
    expect(states.counts[top * BUCKET_COUNT + IDLE]).toBe(1538);
    expect(states.codes[index.indexOf.get("node0001")!]).toBe(STATE_ORDER.indexOf("allocated"));
  });

  it("state counts cover only the matching nodes", () => {
    const whole = stateCounts(states, null);
    expect(whole[IDLE]).toBe(1538);
    expect(whole[STATE_ORDER.indexOf("allocated")]).toBe(1363);
    expect(whole[STATE_ORDER.indexOf("mixed")]).toBe(1178);
    expect(whole[STATE_ORDER.indexOf("drained")]).toBe(127);
    expect(whole[STATE_ORDER.indexOf("down")]).toBe(42);
    const cpu = stateCounts(states, facetMask(index, states, facets({ partitions: ["cpu"] })));
    expect(cpu[IDLE]).toBe(278);
    expect(cpu[STATE_ORDER.indexOf("allocated")]).toBe(204);
    expect(cpu[STATE_ORDER.indexOf("down")]).toBe(10);
  });
});

describe("live state", () => {
  it("is there when any node has a state, and not for an empty answer or none", () => {
    expect(hasLiveState(states)).toBe(true);
    expect(hasLiveState(null)).toBe(false);
    expect(hasLiveState(applyStates(index, {}))).toBe(false);
  });
});

describe("the fabric's own counts", () => {
  it("cells23 has 23 cells, 396 leaves and 4248 nodes", () => {
    expect(fabricCounts(index, "tree")).toEqual({
      nodes: 4248,
      groups: 23,
      groupNoun: ["cell", "cells"],
      leaves: 396,
    });
  });

  it("a dragonfly calls its cells groups, and a flat fabric has neither", () => {
    const dfly = read("dfly");
    const d = fabricCounts(buildFabricIndex(dfly.fabric), "dragonfly");
    expect(d).toMatchObject({ nodes: 2048, groups: 16, leaves: 128 });
    expect(d.groupNoun).toEqual(["group", "groups"]);
    const lab = read("lab4");
    expect(fabricCounts(buildFabricIndex(lab.fabric), "flat")).toMatchObject({
      nodes: 4,
      groups: 0,
      leaves: 0,
    });
  });
});

describe("the top bar's text", () => {
  it("the summary line counts nodes, cells and leaves with thousands separators", () => {
    expect(summaryLine(fabricCounts(index, "tree"))).toBe("4,248 nodes · 23 cells · 396 leaves");
    const lab = buildFabricIndex(read("lab4").fabric);
    expect(summaryLine(fabricCounts(lab, "flat"))).toBe("4 nodes");
    expect(summaryLine(fabricCounts(buildFabricIndex(read("dfly").fabric), "dragonfly"))).toBe(
      "2,048 nodes · 16 groups · 128 leaves",
    );
  });

  it("times are empty when there is no usable timestamp", () => {
    expect(clockText(null)).toBe("");
    expect(clockText("not a time")).toBe("");
    expect(dateText(undefined)).toBe("");
    expect(clockText("2026-01-01T12:34:00Z")).toMatch(/\d/);
    expect(dateText("2026-01-01T12:34:00Z")).toMatch(/2026/);
  });
});

describe("the hostlist box, both ways", () => {
  it("typing a range selects exactly those nodes and the result bar says so", () => {
    const selection = new NodeSelection(index.hosts.length);
    const result = applyHostlistText(selection, index, "node[0001-0010]");
    expect(result).toEqual({ error: null, unknown: [] });
    expect(selection.count()).toBe(10);
    expect(selection.indices()).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const summary = summarizeSelection(index, states, selection);
    expect(summary.nodes).toBe(10);
    expect(summary.cells).toBe(1);
    expect(summary.leaves).toBe(1);
    expect(summary.gpusMin).toBe(4);
    expect(summary.gpusMax).toBe(4);
    expect(summary.states![STATE_ORDER.indexOf("allocated")]).toBe(10);
    expect(summaryParts(summary, fabricCounts(index, "tree"))).toEqual([
      "10 nodes",
      "1 cell",
      "1 leaf",
      "4 GPUs/node",
    ]);
  });

  it("a selection prints as the compact hostlist, and the text round trips", () => {
    const selection = new NodeSelection(index.hosts.length);
    selection.addRange(0, 10);
    selection.addRange(20, 21);
    expect(hostlistText(selection, index)).toBe("node[0001-0010,0021]");
    const again = new NodeSelection(index.hosts.length);
    applyHostlistText(again, index, hostlistText(selection, index));
    expect(again.indices()).toEqual(selection.indices());
  });

  it("malformed text leaves the selection alone and says why", () => {
    const selection = new NodeSelection(index.hosts.length);
    selection.addRange(0, 3);
    const result = applyHostlistText(selection, index, "node[0001-");
    expect(result.error).not.toBeNull();
    expect(selection.count()).toBe(3);
  });

  it("names that are not nodes are reported and the rest is selected", () => {
    const selection = new NodeSelection(index.hosts.length);
    const result = applyHostlistText(selection, index, "node0001,ghost1,ghost2");
    expect(result.error).toBeNull();
    expect(result.unknown).toEqual(["ghost1", "ghost2"]);
    expect(selection.indices()).toEqual([0]);
  });

  it("empty text clears the selection as one undo step", () => {
    const selection = new NodeSelection(index.hosts.length);
    applyHostlistText(selection, index, "node[0001-0010]");
    expect(applyHostlistText(selection, index, "  ")).toEqual({ error: null, unknown: [] });
    expect(selection.count()).toBe(0);
    selection.undo();
    expect(selection.count()).toBe(10);
  });

  it("copy writes the compact hostlist to the clipboard", async () => {
    const selection = new NodeSelection(index.hosts.length);
    selection.addRange(0, 180);
    const writeText = vi.fn().mockResolvedValue(undefined);
    await expect(copyHostlist({ writeText }, selection, index)).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith("node[0001-0180]");
  });

  it("copy reports a clipboard that refuses, and copies nothing for an empty selection", async () => {
    const selection = new NodeSelection(index.hosts.length);
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    await expect(copyHostlist({ writeText }, selection, index)).resolves.toBe(false);
    expect(writeText).not.toHaveBeenCalled();
    selection.addRange(0, 1);
    await expect(copyHostlist({ writeText }, selection, index)).resolves.toBe(false);
    expect(writeText).toHaveBeenCalledWith("node0001");
    await expect(copyHostlist(undefined, selection, index)).resolves.toBe(false);
  });
});

describe("the result bar's numbers", () => {
  it("20 nodes across two cells count both cells and every leaf", () => {
    const selection = new NodeSelection(index.hosts.length);
    applyHostlistText(selection, index, "node[0001-0200]");
    const summary = summarizeSelection(index, states, selection);
    expect(summary).toMatchObject({ nodes: 200, cells: 2, leaves: 20 });
    expect(summary.states![STATE_ORDER.indexOf("allocated")]).toBe(199);
    expect(summary.states![STATE_ORDER.indexOf("drained")]).toBe(1);
  });

  it("a selection over gpu and cpu nodes shows the range of GPUs per node", () => {
    const selection = new NodeSelection(index.hosts.length);
    applyHostlistText(selection, index, "node[3595-3610]");
    const summary = summarizeSelection(index, states, selection);
    expect(summary).toMatchObject({ nodes: 16, gpusMin: 0, gpusMax: 4 });
    expect(summaryParts(summary, fabricCounts(index, "tree"))).toContain("0 to 4 GPUs/node");
  });

  it("without live state there is no state mix, and an empty selection says 0 nodes", () => {
    const selection = new NodeSelection(index.hosts.length);
    expect(summarizeSelection(index, null, selection).states).toBeNull();
    expect(
      summaryParts(summarizeSelection(index, states, selection), fabricCounts(index, "tree")),
    ).toEqual(["0 nodes"]);
  });

  it("a cpu-only selection says no GPUs", () => {
    const selection = new NodeSelection(index.hosts.length);
    applyHostlistText(selection, index, "node[3601-3604]");
    const parts = summaryParts(
      summarizeSelection(index, states, selection),
      fabricCounts(index, "tree"),
    );
    expect(parts).toContain("no GPUs");
  });
});

describe("the mode in the URL", () => {
  it("knows three modes and defaults to state", () => {
    expect(FABRIC_MODES).toEqual(["state", "jobs", "traffic"]);
    expect(modeFromQuery(undefined)).toBe("state");
    expect(modeFromQuery("jobs")).toBe("jobs");
    expect(modeFromQuery(["traffic", "jobs"])).toBe("traffic");
    expect(modeFromQuery("bogus")).toBe("state");
    expect(modeFromQuery(null)).toBe("state");
  });

  it("the default mode leaves the URL clean", () => {
    expect(modeQuery("state")).toBeUndefined();
    expect(modeQuery("jobs")).toBe("jobs");
    expect(modeFromQuery(modeQuery("traffic"))).toBe("traffic");
  });

  it("switching mode rewrites only ?mode= and keeps the other keys", () => {
    expect(withMode({}, "jobs")).toEqual({ mode: "jobs" });
    expect(withMode({ mode: "jobs", x: "1" }, "traffic")).toEqual({ mode: "traffic", x: "1" });
    expect(withMode({ mode: "jobs", x: "1" }, "state")).toEqual({ x: "1" });
  });
});

// A site that hides node details (Slurm PrivateData=nodes): the fabric is the switch tree with one
// profile whose source is "unknown", and only the nodes of the user's own jobs have a state.
describe("a fabric whose node facts are hidden", () => {
  const hidden = read("hidden7k");
  const hiddenIndex = buildFabricIndex(hidden.fabric);
  const hiddenStates = applyStates(hiddenIndex, hidden.states);
  const counts = fabricCounts(hiddenIndex, "tree");

  it("a node with no state is unknown, never idle", () => {
    expect(hiddenIndex.hosts).toHaveLength(7612);
    const mix = stateCounts(hiddenStates, null);
    expect(mix[STATE_ORDER.indexOf("allocated")]).toBe(2);
    expect(mix[STATE_ORDER.indexOf("idle")]).toBe(0);
    expect(mix[UNKNOWN_BUCKET]).toBe(7610);
    expect(hasLiveState(hiddenStates)).toBe(true);
  });

  it("a selection says GPUs are unknown, not that there are none", () => {
    const selection = new NodeSelection(hiddenIndex.hosts.length);
    applyHostlistText(selection, hiddenIndex, "node[0001-0010]");
    const summary = summarizeSelection(hiddenIndex, hiddenStates, selection);
    expect(summary.states![STATE_ORDER.indexOf("allocated")]).toBe(2);
    expect(summary.states![UNKNOWN_BUCKET]).toBe(8);
    expect(summary.gpusUnknown).toBe(true);
    const parts = summaryParts(summary, counts);
    expect(parts).toContain("GPUs unknown");
    expect(parts).not.toContain("no GPUs");
  });

  it("a selection of known profiles keeps its GPU text", () => {
    const selection = new NodeSelection(index.hosts.length);
    applyHostlistText(selection, index, "node[0001-0010]");
    const summary = summarizeSelection(index, states, selection);
    expect(summary.gpusUnknown).toBe(false);
    expect(summaryParts(summary, fabricCounts(index, "tree"))).toContain("4 GPUs/node");
  });

  it("the facets have nothing to filter: one profile, no partitions, no features", () => {
    const options = facetOptions(hiddenIndex, hiddenStates, NO_FACETS());
    expect(options.partitions).toEqual([]);
    expect(options.features).toEqual([]);
    expect(options.gpuTypes.map((o) => o.value)).toEqual(["none"]);
  });
});
