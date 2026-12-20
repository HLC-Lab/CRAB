/**
 * Picks written into the layout draft: how a node set chosen on the map becomes the fields of one
 * group, how several picks share labels and `switches` rules, and when the author's own edits end
 * a pick. The vectors of `layoutFromSelection.spec.ts` already pin what `layoutFromSets` writes;
 * these tests pin what the Layout pane does around it. Pure: no Vue, no store, no fetch.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Fabric } from "@/api/types";
import { fromLayout, type LayoutDraft } from "@/lib/config";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { expandHostlist } from "@/lib/hostlist";
import { PickMemory, applyPick, previewLayout, type PickArgs } from "@/lib/layoutPicks";

function loadFabric(name: string): Fabric {
  const url = new URL(`./../fixtures/fabric/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), "utf8")).fabric as Fabric;
}

const index = buildFabricIndex(loadFabric("cells23"));

// Leaves of cells23 used below: node[0001-0004] and node[0005-0006] are one leaf, node[0011-0014]
// another leaf of the same cell (one hop away), node[0181-0184] a leaf of the next cell (far).
const LEAF_1 = "node[0001-0004]";
const LEAF_2 = "node[0011-0014]";
const CELL_1 = "node[0001-0004,0011-0014]";

function draft(groups: Record<string, unknown>, extra: Record<string, unknown> = {}): LayoutDraft {
  return fromLayout({ groups, ...extra });
}

interface Pick {
  at: number;
  hostlist: string;
  form: PickArgs["form"];
  remote?: string;
}

/** Apply picks in order, as the dialog would, on one layout and one memory. */
function pickAll(layout: LayoutDraft, memory: PickMemory, picks: Pick[]) {
  let last: ReturnType<typeof applyPick> | undefined;
  for (const p of picks) {
    last = applyPick({
      index,
      remote: p.remote ?? "lab",
      layout,
      memory,
      target: p.at,
      nodes: expandHostlist(p.hostlist),
      form: p.form,
    });
  }
  return last!;
}

describe("one pick", () => {
  it("a leaf pick writes switch1, the node count, and no rule", () => {
    const layout = draft({ A: { nodes: 2 } });
    const memory = new PickMemory();
    pickAll(layout, memory, [{ at: 0, hostlist: LEAF_1, form: "leaf" }]);
    const a = layout.groups[0];
    expect(a).toMatchObject({
      measure: "nodes",
      nodes: "4",
      share: "",
      switch: "switch1",
      within: "",
      hosts: "",
    });
    expect(layout.switches).toBeUndefined();
  });

  it("turns a percentage group into a node count", () => {
    const layout = draft({ A: { share: 50 } });
    pickAll(layout, new PickMemory(), [{ at: 0, hostlist: LEAF_1, form: "leaf" }]);
    expect(layout.groups[0]).toMatchObject({ measure: "nodes", nodes: "4", share: "" });
  });

  it("pin writes the hosts joined with a comma and keeps a note, count drops the placement", () => {
    const layout = draft({ A: { nodes: 1 }, B: { nodes: 1 } });
    const memory = new PickMemory();
    pickAll(layout, memory, [
      { at: 0, hostlist: "node[0001-0002]", form: "pin" },
      { at: 1, hostlist: "node[0011-0012]", form: "count" },
    ]);
    expect(layout.groups[0]).toMatchObject({
      nodes: "2",
      switch: "",
      within: "",
      hosts: "node0001, node0002",
    });
    expect(memory.notesOf(layout.groups[0])).toEqual([
      'Group "A" pins these hosts, so the file only works on this cluster.',
    ]);
    expect(layout.groups[1]).toMatchObject({ nodes: "2", switch: "", within: "", hosts: "" });
    expect(memory.notesOf(layout.groups[1])).toEqual([
      'Group "B" keeps only the node count: its placement is dropped.',
    ]);
  });

  it("keeps the group's other keys and leaves groups without a pick alone", () => {
    const layout = draft({ A: { nodes: 1, extra: 7 }, B: { nodes: 5, switch: "mine" } });
    pickAll(layout, new PickMemory(), [{ at: 0, hostlist: CELL_1, form: "within" }]);
    expect(layout.groups[0].rest).toEqual({ extra: 7 });
    expect(layout.groups[0]).toMatchObject({ within: "near", switch: "", nodes: "8" });
    expect(layout.groups[1]).toMatchObject({ nodes: "5", switch: "mine" });
  });

  it("refuses a group without a name", () => {
    const layout = draft({ A: { nodes: 1 } });
    layout.groups[0].name = "  ";
    expect(() =>
      pickAll(layout, new PickMemory(), [{ at: 0, hostlist: LEAF_1, form: "leaf" }]),
    ).toThrow(/name/i);
  });
});

describe("two picks", () => {
  it("leaves one hop apart get switch1, switch2 and a near rule", () => {
    const layout = draft({ A: { nodes: 1 }, B: { nodes: 1 } });
    pickAll(layout, new PickMemory(), [
      { at: 0, hostlist: LEAF_1, form: "leaf" },
      { at: 1, hostlist: LEAF_2, form: "leaf" },
    ]);
    expect(layout.groups[0].switch).toBe("switch1");
    expect(layout.groups[1].switch).toBe("switch2");
    expect(layout.switches).toEqual({ switch2: { from: "switch1", distance: "near" } });
  });

  it("picking the first group again keeps the second group's pick", () => {
    const layout = draft({ A: { nodes: 1 }, B: { nodes: 1 } });
    const memory = new PickMemory();
    pickAll(layout, memory, [
      { at: 0, hostlist: LEAF_1, form: "leaf" },
      { at: 1, hostlist: LEAF_2, form: "leaf" },
      { at: 0, hostlist: "node[0181-0184]", form: "leaf" },
    ]);
    expect(layout.groups[0].switch).toBe("switch1");
    expect(layout.groups[1].switch).toBe("switch2");
    expect(layout.switches).toEqual({ switch2: { from: "switch1", distance: "far" } });
  });

  it("two groups on one leaf share the label", () => {
    const layout = draft({ A: { nodes: 1 }, B: { nodes: 1 } });
    pickAll(layout, new PickMemory(), [
      { at: 0, hostlist: "node[0001-0002]", form: "leaf" },
      { at: 1, hostlist: "node[0005-0006]", form: "leaf" },
    ]);
    expect(layout.groups.map((g) => g.switch)).toEqual(["switch1", "switch1"]);
    expect(layout.switches).toBeUndefined();
  });

  it("renames a label that a group without a pick already uses", () => {
    const layout = draft({ A: { nodes: 1 }, C: { nodes: 3, switch: "switch1" } });
    pickAll(layout, new PickMemory(), [{ at: 0, hostlist: LEAF_1, form: "leaf" }]);
    expect(layout.groups[0].switch).toBe("switch2");
    expect(layout.groups[1].switch).toBe("switch1");
  });

  it("renames inside the rules too, and never onto another generated label", () => {
    const layout = draft({
      A: { nodes: 1 },
      B: { nodes: 1 },
      C: { nodes: 3, switch: "switch1" },
    });
    pickAll(layout, new PickMemory(), [
      { at: 0, hostlist: LEAF_1, form: "leaf" },
      { at: 1, hostlist: LEAF_2, form: "leaf" },
    ]);
    expect(layout.groups[0].switch).toBe("switch3");
    expect(layout.groups[1].switch).toBe("switch2");
    expect(layout.groups[2].switch).toBe("switch1");
    expect(layout.switches).toEqual({ switch2: { from: "switch3", distance: "near" } });
  });
});

describe("what the author's own edits do", () => {
  it("a hand edit of a picked group ends its pick, so a later pick ignores it", () => {
    const layout = draft({ A: { nodes: 1 }, B: { nodes: 1 } });
    const memory = new PickMemory();
    pickAll(layout, memory, [{ at: 0, hostlist: LEAF_1, form: "leaf" }]);
    layout.groups[0].switch = "mine";
    expect(memory.recordOf(layout.groups[0], "lab")).toBeUndefined();
    expect(memory.notesOf(layout.groups[0])).toEqual([]);
    pickAll(layout, memory, [{ at: 1, hostlist: LEAF_2, form: "leaf" }]);
    // A is no longer part of the picks: B starts at switch1 and A is not touched.
    expect(layout.groups[1].switch).toBe("switch1");
    expect(layout.groups[0].switch).toBe("mine");
  });

  it("a pick on another cluster is ignored", () => {
    const layout = draft({ A: { nodes: 1 }, B: { nodes: 1 } });
    const memory = new PickMemory();
    pickAll(layout, memory, [{ at: 0, hostlist: "node[0001-0004]", form: "pin", remote: "x" }]);
    // The same nodes on another remote do not overlap with a pick made on x.
    expect(() =>
      pickAll(layout, memory, [{ at: 1, hostlist: "node[0003-0006]", form: "pin", remote: "y" }]),
    ).not.toThrow();
    expect(layout.groups[0].hosts).toBe("node0001, node0002, node0003, node0004");
  });

  it("picking the same group again in another form clears the old fields", () => {
    const layout = draft({ A: { nodes: 1 } });
    const memory = new PickMemory();
    pickAll(layout, memory, [
      { at: 0, hostlist: LEAF_1, form: "leaf" },
      { at: 0, hostlist: CELL_1, form: "within" },
    ]);
    expect(layout.groups[0]).toMatchObject({ switch: "", within: "near", hosts: "", nodes: "8" });
    expect(memory.notesOf(layout.groups[0])).toEqual([]);
  });

  it("clears the rules the picker wrote once no rule is left", () => {
    const layout = draft({ A: { nodes: 1 }, B: { nodes: 1 } });
    const memory = new PickMemory();
    pickAll(layout, memory, [
      { at: 0, hostlist: LEAF_1, form: "leaf" },
      { at: 1, hostlist: LEAF_2, form: "leaf" },
    ]);
    expect(layout.switches).toBeDefined();
    pickAll(layout, memory, [{ at: 1, hostlist: "node[0005-0006]", form: "leaf" }]);
    expect(layout.groups.map((g) => g.switch)).toEqual(["switch1", "switch1"]);
    expect(layout.switches).toBeUndefined();
  });

  it("keeps rules loaded from a file when no leaf pick writes any", () => {
    const loaded = { switch2: { from: "switch1", distance: "far" } };
    const layout = draft({ A: { nodes: 1 } }, { switches: loaded });
    pickAll(layout, new PickMemory(), [{ at: 0, hostlist: CELL_1, form: "within" }]);
    expect(layout.switches).toEqual(loaded);
    pickAll(layout, new PickMemory(), [{ at: 0, hostlist: LEAF_1, form: "leaf" }]);
    // One leaf pick makes no rule: the loaded ones are still not the picker's to remove.
    expect(layout.switches).toEqual(loaded);
  });

  it("a hand edit of the rules after the picker wrote them keeps the edit", () => {
    const layout = draft({ A: { nodes: 1 }, B: { nodes: 1 } });
    const memory = new PickMemory();
    pickAll(layout, memory, [
      { at: 0, hostlist: LEAF_1, form: "leaf" },
      { at: 1, hostlist: LEAF_2, form: "leaf" },
    ]);
    layout.switches = { switch2: { from: "switch1", distance: "far" } };
    pickAll(layout, memory, [{ at: 1, hostlist: "node[0005-0006]", form: "leaf" }]);
    expect(layout.switches).toEqual({ switch2: { from: "switch1", distance: "far" } });
  });
});

describe("overlap and preview", () => {
  it("throws layoutFromSets' message when two picks share a node, and changes nothing", () => {
    const layout = draft({ A: { nodes: 1 }, B: { nodes: 1 } });
    const memory = new PickMemory();
    pickAll(layout, memory, [{ at: 0, hostlist: LEAF_1, form: "leaf" }]);
    const before = JSON.stringify(layout);
    expect(() =>
      pickAll(layout, memory, [{ at: 1, hostlist: "node[0003-0006]", form: "pin" }]),
    ).toThrow('sets "A" and "B" share node node0003');
    expect(JSON.stringify(layout)).toBe(before);
    expect(memory.recordOf(layout.groups[1], "lab")).toBeUndefined();
  });

  it("two groups with the same name are refused", () => {
    const layout = draft({ A: { nodes: 1 }, B: { nodes: 1 } });
    layout.groups[1].name = "A";
    const memory = new PickMemory();
    pickAll(layout, memory, [{ at: 0, hostlist: LEAF_1, form: "leaf" }]);
    expect(() => pickAll(layout, memory, [{ at: 1, hostlist: LEAF_2, form: "leaf" }])).toThrow(
      /same name/i,
    );
  });

  it("the preview is a copy: the draft and the memory stay as they were", () => {
    const layout = draft({ A: { nodes: 1 } });
    const memory = new PickMemory();
    const before = JSON.stringify(layout);
    const copy = previewLayout({
      index,
      remote: "lab",
      layout,
      memory,
      target: 0,
      nodes: expandHostlist(LEAF_1),
      form: "leaf",
    });
    expect(copy.groups[0].switch).toBe("switch1");
    expect(JSON.stringify(layout)).toBe(before);
    expect(memory.recordOf(layout.groups[0], "lab")).toBeUndefined();
  });
});
