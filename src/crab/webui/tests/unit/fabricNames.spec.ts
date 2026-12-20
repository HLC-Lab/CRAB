/**
 * The names the UI shows for fabric groups: "cell 7" and "leaf 7.4" instead of the scheduler's
 * switch ids, and a plain noun for a level whose declared name is only a number ("level1"). Pure
 * logic on the real fixtures; expected values are literals worked out from their group lists.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Fabric } from "@/api/types";
import { buildFabricIndex } from "@/lib/fabricIndex";
import {
  groupLabel,
  groupTitle,
  isGenericName,
  leafNoun,
  levelNoun,
  unitNoun,
} from "@/lib/fabricNames";

function fabricOf(name: string): Fabric {
  const url = new URL(`./../fixtures/fabric/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), "utf8")).fabric;
}

const cells = buildFabricIndex(fabricOf("cells23"));
const dfly = buildFabricIndex(fabricOf("dfly"));
const lab = buildFabricIndex(fabricOf("lab4"));

function at(index: typeof cells, id: string): number {
  const found = index.groupIndexOf.get(id);
  if (found === undefined) throw new Error(`no group ${id}`);
  return found;
}

describe("generic level names", () => {
  it("an empty name or a bare level number is generic", () => {
    expect(isGenericName("")).toBe(true);
    expect(isGenericName("  ")).toBe(true);
    expect(isGenericName("level1")).toBe(true);
    expect(isGenericName("Level12")).toBe(true);
    expect(isGenericName("cell")).toBe(false);
    expect(isGenericName("rack")).toBe(false);
  });

  it("the unit noun is the declared name unless it is generic: then cell, or group on a dragonfly", () => {
    expect(cells.levels[1].name).toBe("level1");
    expect(unitNoun(cells, "tree")).toBe("cell");
    expect(unitNoun(dfly, "dragonfly")).toBe("group");
    const named = {
      ...cells,
      levels: cells.levels.map((l) => (l.index === 1 ? { ...l, name: "rack" } : l)),
    };
    expect(unitNoun(named, "tree")).toBe("rack");
  });

  it("the leaf noun falls back to leaf, and a level's noun follows its place in the tree", () => {
    expect(leafNoun(cells)).toBe("leaf");
    expect(levelNoun(cells, 0, "tree")).toBe("leaf");
    expect(levelNoun(cells, 1, "tree")).toBe("cell");
    expect(levelNoun(cells, 2, "tree")).toBe("fabric");
    expect(levelNoun(dfly, 1, "dragonfly")).toBe("group");
  });
});

describe("group labels", () => {
  it("names a cell by its place among the cells: cell 7", () => {
    expect(groupLabel(cells, at(cells, "cell007"))).toBe("cell 7");
    expect(groupLabel(cells, at(cells, "cell023"))).toBe("cell 23");
  });

  it("names a leaf by its cell and its place in the cell: leaf 7.4", () => {
    const first = cells.groups[at(cells, "cell007")].children[3];
    expect(groupLabel(cells, first)).toBe("leaf 7.4");
    expect(groupLabel(cells, cells.groups[at(cells, "cell001")].children[0])).toBe("leaf 1.1");
  });

  it("the root has no label, and a dragonfly's cells are groups", () => {
    const root = cells.roots[0];
    expect(groupLabel(cells, root)).toBe("");
    expect(groupLabel(dfly, at(dfly, "cell004"), "dragonfly")).toBe("group 4");
    expect(groupLabel(dfly, at(dfly, "cell004"))).toBe("cell 4");
  });

  it("a flat fabric's only group keeps its own id", () => {
    expect(groupLabel(lab, 0)).toBe("");
    expect(groupTitle(lab, 0)).toBe("all");
  });

  it("the title is the label, else the raw id", () => {
    expect(groupTitle(cells, at(cells, "cell007"))).toBe("cell 7");
    expect(groupTitle(cells, cells.roots[0])).toBe(cells.groups[cells.roots[0]].id);
  });
});
