import { describe, expect, it } from "vitest";
import { NodeSelection, rangesFromIndices } from "@/lib/selection";

const SMALL = 10;
const BIG = 50_000;

function names(n: number): string[] {
  const width = String(n - 1).length;
  return Array.from({ length: n }, (_, i) => `node${String(i).padStart(width, "0")}`);
}

function indexOfFor(list: string[]): (name: string) => number | undefined {
  const map = new Map(list.map((name, i) => [name, i]));
  return (name) => map.get(name);
}

function maskOf(n: number, indices: number[]): Uint8Array {
  const mask = new Uint8Array(n);
  for (const i of indices) mask[i] = 1;
  return mask;
}

/** Time one call in milliseconds of CPU time: unlike wall time it does not grow when the gate runs next to other jobs. */
function timed(run: () => void): number {
  const before = process.cpuUsage();
  run();
  const used = process.cpuUsage(before);
  return (used.user + used.system) / 1000;
}

describe.each([SMALL, BIG])("NodeSelection over %i nodes", (n) => {
  const last = n - 1;

  it("starts empty", () => {
    const sel = new NodeSelection(n);
    expect(sel.size).toBe(n);
    expect(sel.count()).toBe(0);
    expect(sel.indices()).toEqual([]);
    expect(sel.has(0)).toBe(false);
  });

  it("adds by index list", () => {
    const sel = new NodeSelection(n);
    sel.add([0, 3, last]);
    expect(sel.indices()).toEqual([0, 3, last]);
    expect(sel.count()).toBe(3);
    expect(sel.has(3)).toBe(true);
    expect(sel.has(4)).toBe(false);
  });

  it("adds by index range", () => {
    const sel = new NodeSelection(n);
    sel.addRange(2, 7);
    expect(sel.indices()).toEqual([2, 3, 4, 5, 6]);
    sel.addRange(0, n);
    expect(sel.count()).toBe(n);
  });

  it("subtracts by index list and by range", () => {
    const sel = new NodeSelection(n);
    sel.addRange(0, 8);
    sel.subtract([1, 2]);
    expect(sel.indices()).toEqual([0, 3, 4, 5, 6, 7]);
    sel.subtractRange(4, 7);
    expect(sel.indices()).toEqual([0, 3, 7]);
  });

  it("toggles by index list and by range", () => {
    const sel = new NodeSelection(n);
    sel.add([1, 2]);
    sel.toggle([2, 3]);
    expect(sel.indices()).toEqual([1, 3]);
    sel.toggleRange(0, 5);
    expect(sel.indices()).toEqual([0, 2, 4]);
  });

  it("keeps bits past the end clear when a range reaches the end", () => {
    const sel = new NodeSelection(n);
    sel.toggleRange(0, n);
    expect(sel.count()).toBe(n);
    sel.toggleRange(0, n);
    expect(sel.count()).toBe(0);
  });

  it("rejects an index or range outside the nodes", () => {
    const sel = new NodeSelection(n);
    expect(() => sel.add([n])).toThrow(RangeError);
    expect(() => sel.add([-1])).toThrow(RangeError);
    expect(() => sel.add([1.5])).toThrow(RangeError);
    expect(() => sel.addRange(0, n + 1)).toThrow(RangeError);
    expect(() => sel.addRange(3, 2)).toThrow(RangeError);
    expect(() => sel.has(n)).toThrow(RangeError);
  });

  it("leaves the selection and history untouched when an add throws midway", () => {
    const sel = new NodeSelection(n);
    sel.add([1]);
    const version = sel.version;
    expect(() => sel.add([2, n])).toThrow(RangeError);
    expect(sel.indices()).toEqual([1]);
    expect(sel.version).toBe(version);
    sel.undo();
    expect(sel.count()).toBe(0);
  });

  it("inverts only inside the scope mask", () => {
    const sel = new NodeSelection(n);
    sel.add([1, 2, 8]);
    sel.invertWithin(maskOf(n, [0, 1, 2, 3]));
    expect(sel.indices()).toEqual([0, 3, 8]);
  });

  it("inverts only inside the scope ranges", () => {
    const sel = new NodeSelection(n);
    sel.add([1, 2, 8]);
    sel.invertWithinRanges([
      [0, 4],
      [8, 9],
    ]);
    expect(sel.indices()).toEqual([0, 3]);
  });

  it("selects matching in add, subtract and replace modes", () => {
    const sel = new NodeSelection(n);
    sel.add([1, 2]);
    sel.selectMatching(maskOf(n, [2, 3]), "add");
    expect(sel.indices()).toEqual([1, 2, 3]);
    sel.selectMatching(maskOf(n, [2, 7]), "subtract");
    expect(sel.indices()).toEqual([1, 3]);
    sel.selectMatching(maskOf(n, [5, 6]), "replace");
    expect(sel.indices()).toEqual([5, 6]);
  });

  it("rejects a mask of the wrong length", () => {
    const sel = new NodeSelection(n);
    expect(() => sel.selectMatching(new Uint8Array(n - 1), "add")).toThrow(RangeError);
    expect(() => sel.invertWithin(new Uint8Array(n + 1))).toThrow(RangeError);
  });

  it("clears and selects all", () => {
    const sel = new NodeSelection(n);
    sel.selectAll();
    expect(sel.count()).toBe(n);
    sel.clear();
    expect(sel.count()).toBe(0);
  });

  it("reports none, partial and all for a group's ranges", () => {
    const sel = new NodeSelection(n);
    const group: Array<[number, number]> = [
      [1, 3],
      [5, 8],
    ];
    expect(sel.groupState(group)).toBe("none");
    expect(sel.countIn(group)).toBe(0);
    sel.add([2]);
    expect(sel.groupState(group)).toBe("partial");
    expect(sel.countIn(group)).toBe(1);
    sel.add([1, 5, 6, 7]);
    expect(sel.groupState(group)).toBe("all");
    expect(sel.countIn(group)).toBe(5);
    sel.add([0, 3, 4]);
    expect(sel.groupState(group)).toBe("all");
    expect(sel.countIn(group)).toBe(5);
    expect(sel.groupState([])).toBe("none");
  });

  it("increments the version on every change and not on a no-op", () => {
    const sel = new NodeSelection(n);
    const v0 = sel.version;
    sel.add([1]);
    const v1 = sel.version;
    expect(v1).toBeGreaterThan(v0);
    sel.add([1]);
    expect(sel.version).toBe(v1);
    sel.subtract([5]);
    expect(sel.version).toBe(v1);
    sel.undo();
    const v2 = sel.version;
    expect(v2).toBeGreaterThan(v1);
    sel.redo();
    expect(sel.version).toBeGreaterThan(v2);
  });

  it("undoes and redoes to the exact sets", () => {
    const sel = new NodeSelection(n);
    sel.add([1, 2], "first");
    sel.addRange(4, 7, "second");
    sel.subtract([5], "third");
    expect(sel.indices()).toEqual([1, 2, 4, 6]);
    expect(sel.undo()).toBe(true);
    expect(sel.indices()).toEqual([1, 2, 4, 5, 6]);
    expect(sel.undo()).toBe(true);
    expect(sel.indices()).toEqual([1, 2]);
    expect(sel.undo()).toBe(true);
    expect(sel.indices()).toEqual([]);
    expect(sel.undo()).toBe(false);
    expect(sel.redo()).toBe(true);
    expect(sel.redo()).toBe(true);
    expect(sel.redo()).toBe(true);
    expect(sel.indices()).toEqual([1, 2, 4, 6]);
    expect(sel.redo()).toBe(false);
  });

  it("carries labels through undo and redo", () => {
    const sel = new NodeSelection(n);
    expect(sel.undoLabel()).toBeNull();
    expect(sel.redoLabel()).toBeNull();
    sel.add([1], "add one");
    sel.add([2], "add two");
    expect(sel.undoLabel()).toBe("add two");
    expect(sel.redoLabel()).toBeNull();
    sel.undo();
    expect(sel.undoLabel()).toBe("add one");
    expect(sel.redoLabel()).toBe("add two");
    sel.redo();
    expect(sel.undoLabel()).toBe("add two");
    expect(sel.redoLabel()).toBeNull();
  });

  it("clears redo when a new op follows an undo", () => {
    const sel = new NodeSelection(n);
    sel.add([1], "a");
    sel.add([2], "b");
    sel.undo();
    expect(sel.redoLabel()).toBe("b");
    sel.add([3], "c");
    expect(sel.redoLabel()).toBeNull();
    expect(sel.redo()).toBe(false);
    expect(sel.indices()).toEqual([1, 3]);
  });

  it("caps the history at 100 steps", () => {
    const sel = new NodeSelection(n);
    for (let i = 0; i < 150; i++) sel.toggle([i % 2 === 0 ? 0 : 1]);
    let steps = 0;
    while (sel.undo()) steps += 1;
    expect(steps).toBe(100);
  });
});

describe("NodeSelection hostlist text", () => {
  it("round-trips through toHostlist and fromHostlist", () => {
    const list = names(SMALL);
    const sel = new NodeSelection(SMALL);
    sel.add([0, 1, 2, 5, 9]);
    const text = sel.toHostlist(list);
    expect(text).toBe("node[0-2,5,9]");
    const other = new NodeSelection(SMALL);
    expect(other.fromHostlist(text, indexOfFor(list))).toEqual([]);
    expect(other.indices()).toEqual([0, 1, 2, 5, 9]);
  });

  it("returns unknown names as a list and still applies the known ones", () => {
    const list = names(SMALL);
    const sel = new NodeSelection(SMALL);
    const unknown = sel.fromHostlist("node[1-2],ghost7,other", indexOfFor(list));
    expect(unknown).toEqual(["ghost7", "other"]);
    expect(sel.indices()).toEqual([1, 2]);
  });

  it("replaces by default and can add or subtract", () => {
    const list = names(SMALL);
    const indexOf = indexOfFor(list);
    const sel = new NodeSelection(SMALL);
    sel.add([0]);
    sel.fromHostlist("node[3-4]", indexOf);
    expect(sel.indices()).toEqual([3, 4]);
    sel.fromHostlist("node7", indexOf, "add");
    expect(sel.indices()).toEqual([3, 4, 7]);
    sel.fromHostlist("node4", indexOf, "subtract");
    expect(sel.indices()).toEqual([3, 7]);
  });

  it("applies a hostlist as one undo step", () => {
    const list = names(SMALL);
    const sel = new NodeSelection(SMALL);
    sel.add([0]);
    sel.fromHostlist("node[3-5]", indexOfFor(list), "replace", "from text");
    expect(sel.undoLabel()).toBe("from text");
    sel.undo();
    expect(sel.indices()).toEqual([0]);
  });

  it("throws on malformed text and leaves the selection alone", () => {
    const list = names(SMALL);
    const sel = new NodeSelection(SMALL);
    sel.add([1]);
    expect(() => sel.fromHostlist("node[3-1]", indexOfFor(list))).toThrow(Error);
    expect(sel.indices()).toEqual([1]);
  });

  it("prints an empty selection as empty text", () => {
    expect(new NodeSelection(SMALL).toHostlist(names(SMALL))).toBe("");
  });

  it("saves and loads named selections as hostlist text", () => {
    const list = names(SMALL);
    const indexOf = indexOfFor(list);
    const sel = new NodeSelection(SMALL);
    sel.add([2, 3, 4, 8]);
    sel.saveNamed("rack a", list);
    expect(sel.namedText("rack a")).toBe("node[2-4,8]");
    expect(sel.namedNames()).toEqual(["rack a"]);
    sel.clear();
    expect(sel.loadNamed("rack a", indexOf)).toEqual([]);
    expect(sel.indices()).toEqual([2, 3, 4, 8]);
    expect(sel.undoLabel()).toBe("load rack a");
  });

  it("reports a missing named selection with null", () => {
    const sel = new NodeSelection(SMALL);
    expect(sel.loadNamed("none", indexOfFor(names(SMALL)))).toBeNull();
    expect(sel.namedText("none")).toBeUndefined();
  });

  it("overwrites and deletes a named selection", () => {
    const list = names(SMALL);
    const sel = new NodeSelection(SMALL);
    sel.add([1]);
    sel.saveNamed("x", list);
    sel.add([2]);
    sel.saveNamed("x", list);
    expect(sel.namedText("x")).toBe("node[1-2]");
    expect(sel.deleteNamed("x")).toBe(true);
    expect(sel.deleteNamed("x")).toBe(false);
    expect(sel.namedNames()).toEqual([]);
  });

  it("round-trips 50 000 nodes through hostlist text", () => {
    const list = names(BIG);
    const sel = new NodeSelection(BIG);
    sel.addRange(10, 40_000);
    sel.toggle([20_000, 49_999]);
    const text = sel.toHostlist(list);
    const other = new NodeSelection(BIG);
    expect(other.fromHostlist(text, indexOfFor(list))).toEqual([]);
    expect(other.indices()).toEqual(sel.indices());
  });
});

describe("rangesFromIndices", () => {
  it("merges neighbours into half-open ranges", () => {
    expect(rangesFromIndices([0, 1, 2, 5, 7, 8])).toEqual([
      [0, 3],
      [5, 6],
      [7, 9],
    ]);
  });

  it("handles empty input and repeated indices", () => {
    expect(rangesFromIndices([])).toEqual([]);
    expect(rangesFromIndices([3, 3, 4])).toEqual([[3, 5]]);
  });
});

describe("NodeSelection speed at 50 000 nodes", () => {
  // Budget is 5 ms per operation; 15 ms leaves room for a slow CI machine.
  const LIMIT_MS = 15;
  const list = names(BIG);
  const everyThird = Array.from({ length: Math.ceil(BIG / 3) }, (_, i) => i * 3);
  const mask = maskOf(BIG, everyThird);

  function ready(): NodeSelection {
    const sel = new NodeSelection(BIG);
    sel.add(everyThird);
    return sel;
  }

  it("adds, subtracts and toggles a full index list", () => {
    const all = Array.from({ length: BIG }, (_, i) => i);
    const sel = new NodeSelection(BIG);
    expect(timed(() => sel.add(all))).toBeLessThan(LIMIT_MS);
    expect(timed(() => sel.toggle(all))).toBeLessThan(LIMIT_MS);
    sel.add(all);
    expect(timed(() => sel.subtract(all))).toBeLessThan(LIMIT_MS);
  });

  it("runs the range, invert and mask operations", () => {
    const sel = ready();
    expect(timed(() => sel.addRange(0, BIG))).toBeLessThan(LIMIT_MS);
    expect(timed(() => sel.toggleRange(0, BIG))).toBeLessThan(LIMIT_MS);
    expect(timed(() => sel.invertWithin(mask))).toBeLessThan(LIMIT_MS);
    expect(timed(() => sel.selectMatching(mask, "add"))).toBeLessThan(LIMIT_MS);
    expect(timed(() => sel.selectMatching(mask, "subtract"))).toBeLessThan(LIMIT_MS);
    expect(timed(() => sel.selectMatching(mask, "replace"))).toBeLessThan(LIMIT_MS);
  });

  it("counts, lists, undoes and redoes", () => {
    const sel = ready();
    sel.invertWithin(mask);
    expect(timed(() => sel.count())).toBeLessThan(LIMIT_MS);
    expect(timed(() => sel.indices())).toBeLessThan(LIMIT_MS);
    expect(timed(() => sel.groupState([[0, BIG]]))).toBeLessThan(LIMIT_MS);
    expect(timed(() => sel.undo())).toBeLessThan(LIMIT_MS);
    expect(timed(() => sel.redo())).toBeLessThan(LIMIT_MS);
  });

  it("prints a hostlist", () => {
    const sel = ready();
    // The hostlist compress budget is 50 ms; 3x for slow CI.
    const best = Math.min(
      timed(() => sel.toHostlist(list)),
      timed(() => sel.toHostlist(list)),
      timed(() => sel.toHostlist(list)),
    );
    expect(best).toBeLessThan(150);
  });
});
