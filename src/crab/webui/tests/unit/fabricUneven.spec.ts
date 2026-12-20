/**
 * An uneven tree: a real production cluster hangs its 12-host login leaf straight under the top
 * switch, one level above where the other leaves sit (their level-1 switch is missing for it).
 * The fixture `hidden7k` is built like that: 160 leaves under 10 cells, plus one bare leaf whose
 * parent is the top switch. Every consumer of `parent` and `level` must treat it as a small tile
 * beside the cells, not drop it, not draw it inside a cell, not call it a cell's leaf.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Fabric } from "@/api/types";
import { buildFabricIndex, chainOf } from "@/lib/fabricIndex";
import { layoutFabric, nodeRect, type LayoutCable, type Rect } from "@/lib/fabricLayout";
import { summarizeTiers, tierKey, tierLabel } from "@/lib/trafficEstimate";
import { groupLabel, groupTitle } from "@/lib/fabricNames";
import { groupRows, mapSummary } from "@/lib/fabricMapCard";
import { fabricCounts, summaryParts, type SelectionSummary } from "@/lib/fabricFacets";
import { availableForms } from "@/lib/layoutFromSelection";
import { previewLine, type PreviewState } from "@/lib/layoutPicks";

function fixture(name: string): Fabric {
  const url = new URL(`./../fixtures/fabric/${name}`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), "utf8")).fabric as Fabric;
}

const fabric = fixture("hidden7k.json");
const index = buildFabricIndex(fabric);
const layout = layoutFabric({ index, hint: "tree" });
const LOGIN = "sw0161";

function at(id: string): number {
  const found = index.groupIndexOf.get(id);
  if (found === undefined) throw new Error(`no group ${id}`);
  return found;
}

function inside(inner: Rect, outer: Rect, eps = 1e-6): boolean {
  return (
    inner.x >= outer.x - eps &&
    inner.y >= outer.y - eps &&
    inner.x + inner.w <= outer.x + outer.w + eps &&
    inner.y + inner.h <= outer.y + outer.h + eps
  );
}

function disjoint(a: Rect, b: Rect): boolean {
  return (
    a.x + a.w <= b.x + 1e-6 ||
    b.x + b.w <= a.x + 1e-6 ||
    a.y + a.h <= b.y + 1e-6 ||
    b.y + b.h <= a.y + 1e-6
  );
}

describe("the shape of the fixture", () => {
  it("has ten cells, 161 leaves and one top switch; the login leaf is a leaf straight under the top", () => {
    const byLevel = [0, 1, 2].map((l) => index.groups.filter((g) => g.level === l).length);
    expect(byLevel).toEqual([161, 10, 1]);
    const login = index.groups[at(LOGIN)];
    expect(login.level).toBe(0);
    expect(login.count).toBe(12);
    expect(index.groups[login.parent].level).toBe(2);
    expect(index.roots).toEqual([login.parent]);
  });

  it("a node of the login leaf has a two-group chain: the leaf and the top", () => {
    const node = index.indexOf.get("node7601") as number;
    expect(chainOf(index, node)).toEqual([at(LOGIN), index.roots[0]]);
  });
});

describe("names", () => {
  it("the login leaf is 'leaf 0.1': cell 0 stands for 'no cell', and it is the first such leaf", () => {
    expect(groupLabel(index, at(LOGIN), "tree")).toBe("leaf 0.1");
    expect(groupTitle(index, at(LOGIN), "tree")).toBe("leaf 0.1");
  });

  it("the leaves of the cells keep 'leaf cell.position', the cells keep 'cell N'", () => {
    expect(groupLabel(index, at("sw0001"), "tree")).toBe("leaf 1.1");
    expect(groupLabel(index, at("sw0100"), "tree")).toBe("leaf 4.10");
    expect(groupLabel(index, at("cell010"), "tree")).toBe("cell 10");
  });
});

describe("the tree layout", () => {
  const top = layout.groups[index.roots[0]];
  const login = layout.groups[at(LOGIN)];

  it("places the login leaf as a tile beside the ten cells", () => {
    expect(login.placed).toBe(true);
    expect(layout.tiles).toContain(at(LOGIN));
    expect(layout.tiles).toHaveLength(11);
    expect(login.parent).toBe(index.roots[0]);
  });

  it("keeps the login leaf inside the top frame and apart from every cell", () => {
    expect(inside(login, top)).toBe(true);
    for (let c = 1; c <= 10; c++) {
      const cell = layout.groups[at(`cell${String(c).padStart(3, "0")}`)];
      expect(disjoint(login, cell), `cell ${c}`).toBe(true);
    }
  });

  it("puts every node of the login leaf inside the leaf's own rect", () => {
    for (let i = 7600; i < 7612; i++) {
      const r = nodeRect(layout, i);
      expect(inside(r, login, 1e-3), `node ${i}`).toBe(true);
    }
  });

  it("draws one uplink from the login leaf to the top switch, and none to a cell", () => {
    const own = layout.cables.filter((c) => c.from === LOGIN);
    expect(own.map((c) => [c.kind, c.to])).toEqual([["uplink", "top"]]);
    const end = own[0];
    expect(Number.isFinite(end.x1) && Number.isFinite(end.y1)).toBe(true);
    expect(end.y1).toBeGreaterThan(end.y2);
  });

  it("leaves no leaf or cell unplaced", () => {
    expect(layout.groups.every((g) => g.placed)).toBe(true);
  });
});

/** Two cells of two 4-node leaves, then two 2-node leaves straight under the top switch. */
function twoBare(): Fabric {
  const leaf = (id: string, parent: string, first: number, count: number) => ({
    id,
    level: 0,
    parent,
    hosts: `n[${String(first).padStart(3, "0")}-${String(first + count - 1).padStart(3, "0")}]`,
    count,
  });
  const group = (
    id: string,
    level: number,
    parent: string | null,
    first: number,
    last: number,
  ) => ({
    id,
    level,
    parent,
    hosts: `n[${String(first).padStart(3, "0")}-${String(last).padStart(3, "0")}]`,
    count: last - first + 1,
  });
  return {
    fabric_version: 1,
    source: "synthetic",
    levels: [
      { index: 0, name: "leaf" },
      { index: 1, name: "level1" },
      { index: 2, name: "level2" },
    ],
    groups: [
      leaf("l1", "c1", 1, 4),
      leaf("l2", "c1", 5, 4),
      leaf("l3", "c2", 9, 4),
      leaf("l4", "c2", 13, 4),
      leaf("b1", "top", 17, 2),
      leaf("b2", "top", 19, 2),
      group("c1", 1, "top", 1, 8),
      group("c2", 1, "top", 9, 16),
      group("top", 2, null, 1, 20),
    ],
    profiles: [],
    hosts: "n[001-020]",
    unplaced: "",
    notes: [],
    hash: "synthetic",
  } as Fabric;
}

describe("the picker forms", () => {
  const small = buildFabricIndex(twoBare());
  const nodesOf = (...ids: string[]): number[] =>
    ids.flatMap((id) => {
      const g = small.groups[small.groupIndexOf.get(id) as number];
      return g.ranges.flatMap(([a, b]) => Array.from({ length: b - a }, (_, i) => a + i));
    });

  it("two leaves of one cell can be written as 'within one cell'", () => {
    expect(availableForms(small, nodesOf("l1", "l2"))).toEqual(["within", "pin", "count"]);
  });

  it("a leaf under no cell is a leaf, never 'within one cell'", () => {
    expect(availableForms(small, nodesOf("b1"))).toEqual(["leaf", "pin", "count"]);
  });

  it("two leaves that both hang under the top switch are in no cell: no 'within' either", () => {
    expect(availableForms(small, nodesOf("b1", "b2"))).toEqual(["pin", "count"]);
  });

  it("a leaf of a cell and a leaf under no cell are not in one cell", () => {
    expect(availableForms(small, nodesOf("l1", "b1"))).toEqual(["pin", "count"]);
  });

  it("the real fixture's login leaf offers leaf, pin and count", () => {
    const node = index.indexOf.get("node7601") as number;
    expect(availableForms(index, [node])).toEqual(["leaf", "pin", "count"]);
  });

  it("a fabric with one cell and one bare leaf has only one cell: no 'within'", () => {
    const one = twoBare();
    one.groups = one.groups.filter((g) => !["l3", "l4", "c2", "b2"].includes(g.id));
    one.groups = one.groups.map((g) =>
      g.id === "top" ? { ...g, hosts: "n[001-018]", count: 18 } : g,
    );
    one.hosts = "n[001-018]";
    one.groups = one.groups.map((g) => (g.id === "b1" ? { ...g, hosts: "n[009-010]" } : g));
    const sole = buildFabricIndex(one);
    const nodes = [0, 1, 2, 3, 4, 5, 6, 7];
    expect(availableForms(sole, nodes)).toEqual(["pin", "count"]);
  });
});

describe("the order of the top switch's children", () => {
  it("lists the cells first and the bare leaf after them, as the scheduler's own switch list does", () => {
    const top = index.groups[index.roots[0]];
    expect(top.children).toHaveLength(11);
    expect(top.children.slice(0, 10).map((g) => index.groups[g].id)).toEqual(
      Array.from({ length: 10 }, (_, i) => `cell${String(i + 1).padStart(3, "0")}`),
    );
    expect(top.children[10]).toBe(at(LOGIN));
  });

  it("the group list shows the bare leaf as a sibling of the cells, after them", () => {
    const rows = groupRows(index, new Set(index.roots));
    expect(rows).toHaveLength(12);
    expect(rows[0]).toMatchObject({ depth: 0, expandable: true });
    expect(rows.slice(1).every((r) => r.depth === 1)).toBe(true);
    expect(rows[11]).toMatchObject({ group: at(LOGIN), expandable: false });
  });

  it("the map summary counts the ten cells, not the bare leaf tile as an eleventh", () => {
    const states = null;
    expect(mapSummary(index, layout, states)).toBe("10 cells, 161 leaves, 7612 nodes");
  });
});

describe("the picker's preview line", () => {
  const state = (above: string[]): PreviewState =>
    ({
      kind: "answer",
      answer: {
        ok: true,
        errors: [],
        warnings: [],
        layout_pick: {
          met: true,
          unavailable: null,
          reasons: [],
          facts: "preset",
          all_idle: true,
          busy: {},
          expected_start: null,
          groups: [{ name: "A", hosts: "node[7601-7612]", count: 12, leaves: ["sw0161"], above }],
        },
      },
    }) as unknown as PreviewState;
  const cellIds = new Set(index.groups.filter((g) => g.level === 1).map((g) => g.id));
  const ctx = {
    form: "leaf" as const,
    groupName: "A",
    leafName: "leaf",
    unitName: "cell",
    cellIds,
  };

  it("does not say 'in 1 cell' for a leaf whose switch above it is the top switch", () => {
    // The engine answers the switch above the leaf, and for the login leaf that is the top switch.
    expect(previewLine(state(["top"]), ctx)).toBe("Would run on 12 nodes, 1 leaf, all idle");
  });

  it("still counts the cells of leaves that are in cells", () => {
    expect(previewLine(state(["cell001", "cell002"]), ctx)).toBe(
      "Would run on 12 nodes, 1 leaf in 2 cells, all idle",
    );
  });

  it("counts only the cells when the leaves are in a cell and under the top switch", () => {
    expect(previewLine(state(["cell001", "top"]), ctx)).toBe(
      "Would run on 12 nodes, 1 leaf in 1 cell, all idle",
    );
  });

  it("without the cell ids it keeps counting every switch above, as before", () => {
    expect(previewLine(state(["top"]), { ...ctx, cellIds: undefined })).toBe(
      "Would run on 12 nodes, 1 leaf in 1 cell, all idle",
    );
  });
});

describe("the result bar", () => {
  const counts = fabricCounts(index, "tree");
  const summary = (cells: number, leaves: number): SelectionSummary => ({
    nodes: 12,
    cells,
    leaves,
    gpusMin: 0,
    gpusMax: 0,
    gpusUnknown: true,
    states: null,
  });

  it("says no cell count for nodes that are in no cell", () => {
    expect(summaryParts(summary(0, 1), counts)).toEqual(["12 nodes", "1 leaf", "GPUs unknown"]);
  });

  it("counts the cells and leaves of a selection that is partly in cells", () => {
    expect(summaryParts(summary(1, 2), counts)).toEqual([
      "12 nodes",
      "1 cell",
      "2 leaves",
      "GPUs unknown",
    ]);
  });
});

describe("the traffic tiers", () => {
  it("the login leaf's uplink is its own tier ('leaf → top'), not one of the leaf → cell cables", () => {
    const cables = layout.cables;
    const login = cables.find((c) => c.from === LOGIN) as LayoutCable;
    const normal = cables.find((c) => c.from === "sw0001") as LayoutCable;
    expect(tierLabel(index, tierKey(index, normal))).toBe("leaf → cell");
    expect(tierKey(index, login)).not.toBe(tierKey(index, normal));
    expect(tierLabel(index, tierKey(index, login))).toBe("leaf → top");
  });

  it("summarizes one leaf → top cable beside 160 leaf → cell ones, cells to top after them", () => {
    const value = new Float32Array(layout.cables.length).fill(0.5);
    const tiers = summarizeTiers(index, layout, value);
    expect(tiers.map((t) => [t.label, t.cables])).toEqual([
      ["leaf → cell", 160],
      ["leaf → top", 1],
      ["cell → top", 10],
    ]);
  });
});
