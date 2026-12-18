/**
 * Selection to layout: which forms a node selection allows and the `layout` block written for it.
 * The vectors are shared with the engine (tests/test_layout_from_selection_vectors.py parses and
 * resolves every one), so the two sides cannot drift. Expected values are the vector literals.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Fabric } from "@/api/types";
import { buildFabricIndex, type FabricIndex } from "@/lib/fabricIndex";
import { expandHostlist } from "@/lib/hostlist";
import { availableForms, layoutFromSets, type Form } from "@/lib/layoutFromSelection";

interface Vector {
  name: string;
  fabric: string;
  sets: Array<{ name: string; hostlist: string; form: Form }>;
  forms: Form[][];
  layout: Record<string, unknown>;
  notes: string[];
}

const VECTOR_FILE = fileURLToPath(
  new URL("../../../../../tests/fixtures/layout_from_selection.json", import.meta.url),
);
const VECTORS: Vector[] = JSON.parse(readFileSync(VECTOR_FILE, "utf8")).cases;

function loadFabric(name: string): Fabric {
  const url = new URL(`./../fixtures/fabric/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), "utf8")).fabric as Fabric;
}

const INDEXES: Record<string, FabricIndex> = {
  cells23: buildFabricIndex(loadFabric("cells23")),
  lab4: buildFabricIndex(loadFabric("lab4")),
};

function nodesOf(index: FabricIndex, hostlist: string): number[] {
  return expandHostlist(hostlist).map((name) => {
    const node = index.indexOf.get(name);
    if (node === undefined) throw new Error(`${name} is not in the fabric`);
    return node;
  });
}

describe("layout_from_selection vectors", () => {
  it("has vectors to check", () => {
    expect(VECTORS.length).toBeGreaterThanOrEqual(10);
  });

  for (const vector of VECTORS) {
    describe(vector.name, () => {
      const index = INDEXES[vector.fabric];
      const sets = vector.sets.map((item) => ({
        name: item.name,
        nodes: nodesOf(index, item.hostlist),
        form: item.form,
      }));

      it("offers the forms the vector lists, strongest first", () => {
        expect(sets.map((item) => availableForms(index, item.nodes))).toEqual(vector.forms);
      });

      it("writes the vector's layout and notes", () => {
        const out = layoutFromSets(index, sets);
        expect(out.layout).toEqual(vector.layout);
        expect(out.notes).toEqual(vector.notes);
        expect(Object.keys((out.layout as { groups: object }).groups)).toEqual(
          vector.sets.map((item) => item.name),
        );
      });
    });
  }
});

describe("availableForms", () => {
  const cells = INDEXES.cells23;
  const lab = INDEXES.lab4;

  it("offers only pin and count to a set that spans two cells", () => {
    expect(availableForms(cells, nodesOf(cells, "node[0001-0004,0181-0184]"))).toEqual([
      "pin",
      "count",
    ]);
  });

  it("offers within, not leaf, to a set that spans leaves of one cell", () => {
    expect(availableForms(cells, nodesOf(cells, "node[0010-0011]"))).toEqual([
      "within",
      "pin",
      "count",
    ]);
  });

  it("offers leaf, not within, to a set on one leaf", () => {
    expect(availableForms(cells, nodesOf(cells, "node[0010]"))).toEqual(["leaf", "pin", "count"]);
  });

  it("never offers within on a fabric with one level-1 group", () => {
    // A copy of the 23-cell fabric cut down to two leaves under one cell.
    const fabric: Fabric = {
      ...loadFabric("cells23"),
      hosts: "node[0001-0020]",
      groups: [
        { id: "sw1", level: 0, parent: "cell", hosts: "node[0001-0010]", count: 10 },
        { id: "sw2", level: 0, parent: "cell", hosts: "node[0011-0020]", count: 10 },
        { id: "cell", level: 1, parent: null, hosts: "node[0001-0020]", count: 20 },
      ],
      profiles: [],
    };
    const index = buildFabricIndex(fabric);
    expect(availableForms(index, nodesOf(index, "node[0001-0002,0011-0012]"))).toEqual([
      "pin",
      "count",
    ]);
  });

  it("gives a flat fabric a label, a pin and a count", () => {
    expect(availableForms(lab, nodesOf(lab, "lab[01-04]"))).toEqual(["leaf", "pin", "count"]);
  });

  it("offers nothing for an empty set", () => {
    expect(availableForms(cells, [])).toEqual([]);
  });
});

describe("layoutFromSets", () => {
  const cells = INDEXES.cells23;

  it("refuses two sets that share a node", () => {
    expect(() =>
      layoutFromSets(cells, [
        { name: "A", nodes: nodesOf(cells, "node[0001-0004]"), form: "leaf" },
        { name: "B", nodes: nodesOf(cells, "node[0004-0006]"), form: "leaf" },
      ]),
    ).toThrow('sets "A" and "B" share node node0004');
  });

  it("refuses a form the set does not allow", () => {
    expect(() =>
      layoutFromSets(cells, [
        { name: "A", nodes: nodesOf(cells, "node[0001-0004,0181-0184]"), form: "within" },
      ]),
    ).toThrow('set "A" cannot use within');
  });

  it("refuses an empty set", () => {
    expect(() => layoutFromSets(cells, [{ name: "A", nodes: [], form: "count" }])).toThrow(
      'set "A" has no nodes',
    );
  });

  it("writes the pinned hosts in node order whatever order the nodes come in", () => {
    const out = layoutFromSets(cells, [{ name: "A", nodes: [5, 2, 3], form: "pin" }]);
    expect(out.layout).toEqual({
      groups: { A: { nodes: 3, hosts: ["node0003", "node0004", "node0006"] } },
    });
  });

  it("writes no rule between labels whose distance is neither near nor far", () => {
    // Four levels: leaf, cell, row, top. Leaves under different cells of one row are 2 apart,
    // leaves under different rows are 3 apart (the largest), so a rule needs 1 or 3.
    const fabric: Fabric = {
      ...loadFabric("cells23"),
      hosts: "node[0001-0040]",
      levels: [
        { index: 0, name: "leaf" },
        { index: 1, name: "cell" },
        { index: 2, name: "row" },
        { index: 3, name: "top" },
      ],
      groups: [
        { id: "l1", level: 0, parent: "c1", hosts: "node[0001-0010]", count: 10 },
        { id: "l2", level: 0, parent: "c1", hosts: "node[0011-0020]", count: 10 },
        { id: "l3", level: 0, parent: "c2", hosts: "node[0021-0030]", count: 10 },
        { id: "l4", level: 0, parent: "c3", hosts: "node[0031-0040]", count: 10 },
        { id: "c1", level: 1, parent: "r1", hosts: "node[0001-0020]", count: 20 },
        { id: "c2", level: 1, parent: "r1", hosts: "node[0021-0030]", count: 10 },
        { id: "c3", level: 1, parent: "r2", hosts: "node[0031-0040]", count: 10 },
        { id: "r1", level: 2, parent: "top", hosts: "node[0001-0030]", count: 30 },
        { id: "r2", level: 2, parent: "top", hosts: "node[0031-0040]", count: 10 },
        { id: "top", level: 3, parent: null, hosts: "node[0001-0040]", count: 40 },
      ],
      profiles: [],
    };
    const index = buildFabricIndex(fabric);
    const out = layoutFromSets(index, [
      { name: "A", nodes: nodesOf(index, "node[0001-0002]"), form: "leaf" },
      { name: "B", nodes: nodesOf(index, "node[0011-0012]"), form: "leaf" },
      { name: "C", nodes: nodesOf(index, "node[0021-0022]"), form: "leaf" },
      { name: "D", nodes: nodesOf(index, "node[0031-0032]"), form: "leaf" },
    ]);
    expect(out.layout).toEqual({
      groups: {
        A: { nodes: 2, switch: "switch1" },
        B: { nodes: 2, switch: "switch2" },
        C: { nodes: 2, switch: "switch3" },
        D: { nodes: 2, switch: "switch4" },
      },
      switches: {
        switch2: { from: "switch1", distance: "near" },
        switch4: { from: "switch1", distance: "far" },
      },
    });
    expect(out.notes).toEqual([
      "The distance between switch1 and switch3 cannot be written as near or far, so no rule is written for it.",
    ]);
  });
});
