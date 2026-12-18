/**
 * The fabric index: node order, group ranges, parents, profile per node, and the polled node
 * states as typed arrays with per-group counts. Pure logic, no Vue. The real `crab fabric`
 * output of two clusters (tests/fixtures/fabric) is the ground truth; expected values are
 * literals taken from those files or recomputed from the raw hostlist text, never from the index.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Fabric } from "@/api/types";
import {
  BUCKET_COUNT,
  STATE_ORDER,
  UNKNOWN_BUCKET,
  applyStates,
  buildFabricIndex,
  chainOf,
} from "@/lib/fabricIndex";
import { expandHostlist } from "@/lib/hostlist";

function fixture(name: string): Record<string, unknown> {
  const url = new URL(`./../fixtures/fabric/${name}`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), "utf8"));
}

const CELLS = fixture("cells23.json").fabric as Fabric;
const CELLS_STATE = (fixture("cells23.state.json") as { states: Record<string, string> }).states;
const LAB = fixture("lab4.json").fabric as Fabric;

describe("buildFabricIndex on the 23-cell fixture", () => {
  const index = buildFabricIndex(CELLS);

  it("keeps the node order of the fabric's hostlist", () => {
    expect(index.hosts).toEqual(expandHostlist(CELLS.hosts));
    expect(index.hosts).toHaveLength(4248);
    expect(index.indexOf.get("node0001")).toBe(0);
    expect(index.indexOf.get("node3601")).toBe(3600);
    expect(index.indexOf.get("node4248")).toBe(4247);
    expect(index.indexOf.get("nosuchnode")).toBeUndefined();
    expect(index.hash).toBe(CELLS.hash);
  });

  it("gives every group its merged half-open ranges and its count", () => {
    expect(index.groups).toHaveLength(420);
    const cell2 = index.groups[index.groupIndexOf.get("cell002") as number];
    expect(cell2.ranges).toEqual([[180, 360]]);
    expect(cell2.count).toBe(180);
    expect(cell2.level).toBe(1);
    const top = index.groups[index.groupIndexOf.get("top") as number];
    expect(top.ranges).toEqual([[0, 4248]]);
    expect(top.count).toBe(4248);
    index.groups.forEach((group, i) => {
      expect(group.count).toBe(CELLS.groups[i].count);
      expect(group.id).toBe(CELLS.groups[i].id);
    });
  });

  it("lists the children of a level-1 group in order: 18 or 12 leaves", () => {
    const cell1 = index.groups[index.groupIndexOf.get("cell001") as number];
    expect(cell1.children).toHaveLength(18);
    expect(cell1.children.every((c) => index.groups[c].level === 0)).toBe(true);
    expect(index.groups[cell1.children[0]].ranges).toEqual([[0, 10]]);
    expect(index.groups[cell1.children[17]].ranges).toEqual([[170, 180]]);
    const sizes = new Set<number>();
    for (const group of index.groups) {
      if (group.level !== 1) continue;
      sizes.add(group.children.length);
      expect(group.children.length).toBe(group.count === 180 ? 18 : 12);
    }
    expect([...sizes].sort()).toEqual([12, 18]);
    const [first, last] = [index.groups[cell1.children[0]], index.groups[cell1.children[17]]];
    expect(first.id).toBe("sw0001");
    expect(first.parent).toBe(index.groupIndexOf.get("cell001"));
    expect(last.parent).toBe(first.parent);
  });

  it("maps a node to its leaf and up the chain to the top", () => {
    const leaf = index.leafOf[0];
    expect(index.groups[leaf].id).toBe("sw0001");
    expect(index.groups[index.leafOf[4247]].level).toBe(0);
    const chain = chainOf(index, 185);
    expect(chain.map((g) => index.groups[g].level)).toEqual([0, 1, 2]);
    expect(index.groups[chain[1]].id).toBe("cell002");
    expect(index.groups[chain[2]].id).toBe("top");
  });

  it("gives the profile of each node", () => {
    const gpus = (node: number) => CELLS.profiles[index.profileOf[node]].gpus;
    expect(index.profileOf).toBeInstanceOf(Uint16Array);
    expect(gpus(0)).toBe(4);
    expect(gpus(3599)).toBe(4);
    expect(gpus(3600)).toBe(0);
    expect(gpus(4247)).toBe(0);
  });

  it("has one root: the group without a parent", () => {
    expect(index.roots.map((g) => index.groups[g].id)).toEqual(["top"]);
    expect(index.levels.map((l) => l.name)).toEqual(["leaf", "level1", "level2"]);
  });
});

describe("buildFabricIndex on a flat fabric", () => {
  it("gives one group of 4 nodes", () => {
    const index = buildFabricIndex(LAB);
    expect(index.hosts).toEqual(["lab01", "lab02", "lab03", "lab04"]);
    expect(index.groups).toHaveLength(1);
    expect(index.groups[0].ranges).toEqual([[0, 4]]);
    expect(index.groups[0].parent).toBe(-1);
    expect(index.roots).toEqual([0]);
    expect(Array.from(index.leafOf)).toEqual([0, 0, 0, 0]);
    expect(Array.from(index.profileOf)).toEqual([0, 0, 0, 0]);
  });
});

describe("buildFabricIndex edge cases", () => {
  function tiny(hosts: string, groups: Fabric["groups"]): Fabric {
    return {
      fabric_version: 1,
      source: "test",
      levels: [{ index: 0, name: "leaf" }],
      groups,
      profiles: [{ id: "p0", hosts, gpus: 0, source: "test" }],
      hosts,
      unplaced: "",
      hash: "h",
    };
  }

  it("merges a group's hosts into ranges and ignores names that are not nodes", () => {
    const index = buildFabricIndex(
      tiny("n[1-6]", [
        { id: "a", level: 0, parent: null, hosts: "n[1-2,4-5]", count: 4 },
        { id: "b", level: 0, parent: "missing", hosts: "n[3,6,9]", count: 3 },
      ]),
    );
    expect(index.groups[0].ranges).toEqual([
      [0, 2],
      [3, 5],
    ]);
    expect(index.groups[1].ranges).toEqual([
      [2, 3],
      [5, 6],
    ]);
    expect(index.groups[1].count).toBe(2);
    // An unknown parent id is no parent: the group is a root.
    expect(index.groups[1].parent).toBe(-1);
    expect(index.roots).toEqual([0, 1]);
  });

  it("marks a node in no leaf group with -1", () => {
    const index = buildFabricIndex(
      tiny("n[1-3]", [{ id: "a", level: 0, parent: null, hosts: "n[1-2]", count: 2 }]),
    );
    expect(Array.from(index.leafOf)).toEqual([0, 0, -1]);
  });
});

describe("applyStates", () => {
  const index = buildFabricIndex(CELLS);
  const applied = applyStates(index, CELLS_STATE);
  const code = (state: string) => STATE_ORDER.indexOf(state as (typeof STATE_ORDER)[number]);
  const at = (group: number, bucket: number) => applied.counts[group * BUCKET_COUNT + bucket];

  it("orders the buckets", () => {
    expect([...STATE_ORDER]).toEqual([
      "idle",
      "mixed",
      "allocated",
      "reserved",
      "drained",
      "down",
      "off",
      "other",
    ]);
    expect(UNKNOWN_BUCKET).toBe(8);
    expect(BUCKET_COUNT).toBe(9);
  });

  it("gives each node the bucket code of its state", () => {
    expect(applied.codes).toBeInstanceOf(Uint8Array);
    expect(applied.codes).toHaveLength(4248);
    for (const [state, text] of Object.entries(CELLS_STATE)) {
      const first = index.indexOf.get(expandHostlist(text)[0]) as number;
      expect(applied.codes[first]).toBe(code(state));
    }
  });

  it("counts a bucket as many times as the state text lists nodes", () => {
    const top = index.groupIndexOf.get("top") as number;
    for (const [state, text] of Object.entries(CELLS_STATE)) {
      expect(at(top, code(state))).toBe(expandHostlist(text).length);
    }
    let total = 0;
    for (let b = 0; b < BUCKET_COUNT; b++) total += at(top, b);
    expect(total).toBe(4248);
    expect(at(top, UNKNOWN_BUCKET)).toBe(
      4248 - Object.values(CELLS_STATE).reduce((n, t) => n + expandHostlist(t).length, 0),
    );
  });

  it("makes a level-1 group's counts the sum of its leaves' counts", () => {
    expect(applied.counts).toBeInstanceOf(Uint32Array);
    expect(applied.counts).toHaveLength(420 * BUCKET_COUNT);
    for (const group of index.groups) {
      if (group.level !== 1) continue;
      const g = index.groupIndexOf.get(group.id) as number;
      for (let b = 0; b < BUCKET_COUNT; b++) {
        const sum = group.children.reduce((n, child) => n + at(child, b), 0);
        expect(at(g, b)).toBe(sum);
      }
    }
  });

  it("puts a node in no bucket under unknown and a foreign state name under other", () => {
    const small = buildFabricIndex(LAB);
    const result = applyStates(small, { idle: "lab[01-02]", planned: "lab03" });
    expect(Array.from(result.codes)).toEqual([
      code("idle"),
      code("idle"),
      code("other"),
      UNKNOWN_BUCKET,
    ]);
    expect(Array.from(result.counts)).toEqual([2, 0, 0, 0, 0, 0, 0, 1, 1]);
  });

  it("ignores state hosts that are not nodes", () => {
    const small = buildFabricIndex(LAB);
    const result = applyStates(small, { down: "lab04,ghost[1-3]" });
    expect(Array.from(result.codes)).toEqual([
      UNKNOWN_BUCKET,
      UNKNOWN_BUCKET,
      UNKNOWN_BUCKET,
      code("down"),
    ]);
  });

  it("takes an empty state map as all unknown", () => {
    const small = buildFabricIndex(LAB);
    const result = applyStates(small, {});
    expect(Array.from(result.codes)).toEqual([8, 8, 8, 8]);
    expect(result.counts[UNKNOWN_BUCKET]).toBe(4);
  });
});

/** 250 level-1 groups x 20 leaves x 10 hosts = 50 000 nodes, built from a compact loop. */
function bigFabric(): Fabric {
  const pad = (n: number) => String(n).padStart(5, "0");
  const range = (a: number, b: number) => `node[${pad(a)}-${pad(b)}]`;
  const groups: Fabric["groups"] = [];
  for (let c = 0; c < 250; c++) {
    for (let s = 0; s < 20; s++) {
      const first = c * 200 + s * 10 + 1;
      groups.push({
        id: `sw${c}-${s}`,
        level: 0,
        parent: `cell${c}`,
        hosts: range(first, first + 9),
        count: 10,
      });
    }
  }
  for (let c = 0; c < 250; c++) {
    groups.push({
      id: `cell${c}`,
      level: 1,
      parent: "top",
      hosts: range(c * 200 + 1, c * 200 + 200),
      count: 200,
    });
  }
  groups.push({ id: "top", level: 2, parent: null, hosts: range(1, 50000), count: 50000 });
  return {
    fabric_version: 1,
    source: "test",
    levels: [
      { index: 0, name: "leaf" },
      { index: 1, name: "level1" },
      { index: 2, name: "level2" },
    ],
    groups,
    profiles: [
      { id: "p0", hosts: range(1, 40000), gpus: 4, source: "test" },
      { id: "p1", hosts: range(40001, 50000), gpus: 0, source: "test" },
    ],
    hosts: range(1, 50000),
    unplaced: "",
    hash: "big",
  };
}

describe("at 50 000 nodes", () => {
  const fabric = bigFabric();

  it("builds the index in under 450 ms (3x the 150 ms budget)", () => {
    const start = performance.now();
    const index = buildFabricIndex(fabric);
    const elapsed = performance.now() - start;
    expect(index.hosts).toHaveLength(50000);
    expect(index.groups).toHaveLength(5251);
    expect(index.groups[index.groupIndexOf.get("cell7") as number].ranges).toEqual([[1400, 1600]]);
    expect(elapsed).toBeLessThan(450);
  });

  it("applies a state vector in under 150 ms (3x the 50 ms budget)", () => {
    const index = buildFabricIndex(fabric);
    const states = {
      idle: "node[00001-30000]",
      allocated: "node[30001-49990]",
      down: "node[49991-50000]",
    };
    const start = performance.now();
    const applied = applyStates(index, states);
    const elapsed = performance.now() - start;
    const top = index.groupIndexOf.get("top") as number;
    expect(applied.counts[top * BUCKET_COUNT + STATE_ORDER.indexOf("idle")]).toBe(30000);
    expect(applied.counts[top * BUCKET_COUNT + STATE_ORDER.indexOf("down")]).toBe(10);
    expect(elapsed).toBeLessThan(150);
  });
});
