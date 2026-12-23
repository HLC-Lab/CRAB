// The names the UI shows for fabric groups. The scheduler's switch ids (`sw0112`, `cell007`) stay
// the identity of a group; what people read is "cell 7" for a cell and "leaf 7.4" for the fourth
// leaf of cell 7. A level whose declared name is only a number ("level1") gets a plain noun: cell,
// or group on a dragonfly. Pure: no Vue, no fetch.

import type { FabricIndex } from "@/lib/fabricIndex";
import type { FabricLayout } from "@/lib/fabricLayout";

/** The layout hint the names need: a ring layout is a dragonfly, whose cells are groups. */
export function layoutHint(layout: FabricLayout): string | null {
  return layout.strategy === "ring" ? "dragonfly" : null;
}

/** The same hint from the fabric's own word, for the scene map. */
export const nounHint = (kind: string): string | null => (kind === "dragonfly" ? kind : null);

/** A name that says nothing: empty, or just the level's number (`level1`). */
export function isGenericName(name: string | null | undefined): boolean {
  const text = (name ?? "").trim();
  return text === "" || /^level\d+$/i.test(text);
}

/** A fabric with three levels or more has cells above its leaves; one or two levels are flat. */
function hasCells(index: FabricIndex): boolean {
  return index.levels.length >= 3;
}

/** The noun of the level above the leaves: its declared name, else cell (group on a dragonfly). */
export function unitNoun(index: FabricIndex, hint?: string | null): string {
  const declared = index.levels.find((l) => l.index === 1)?.name ?? "";
  if (!isGenericName(declared)) return declared.trim();
  return hint === "dragonfly" ? "group" : "cell";
}

/** The noun of the leaf level: its declared name, else leaf. */
export function leafNoun(index: FabricIndex): string {
  const declared = index.levels.find((l) => l.index === 0)?.name ?? "";
  return isGenericName(declared) ? "leaf" : declared.trim();
}

/** The noun of a level: leaf, the unit above it, "fabric" for the top, else the declared name or group. */
export function levelNoun(index: FabricIndex, level: number, hint?: string | null): string {
  if (level === 0) return leafNoun(index);
  if (level === 1 && hasCells(index)) return unitNoun(index, hint);
  const declared = index.levels.find((l) => l.index === level)?.name ?? "";
  if (level === index.levels.length - 1)
    return isGenericName(declared) ? "fabric" : declared.trim();
  return isGenericName(declared) ? "group" : declared.trim();
}

/** The plural of a level noun: leaf, leaves; cell, cells; switch, switches. */
export function pluralNoun(noun: string): string {
  if (noun === "leaf") return "leaves";
  if (/(s|x|ch|sh)$/.test(noun)) return `${noun}es`;
  return `${noun}s`;
}

interface Ordinals {
  /** Position of the group among the groups of its level, in fabric order, from 0. */
  inLevel: Int32Array;
  /** Position of the group among the children of its parent (or among the roots), from 0. */
  inParent: Int32Array;
  /** Leaves only: position among the leaves that sit under no cell (their parent is above level 1), from 0. */
  bare: Int32Array;
}

const cache = new WeakMap<FabricIndex, Ordinals>();

function ordinalsOf(index: FabricIndex): Ordinals {
  let found = cache.get(index);
  if (found === undefined) {
    const inLevel = new Int32Array(index.groups.length);
    const inParent = new Int32Array(index.groups.length);
    const bare = new Int32Array(index.groups.length);
    const seen = new Map<number, number>();
    let bareSeen = 0;
    index.groups.forEach((g, i) => {
      const n = seen.get(g.level) ?? 0;
      inLevel[i] = n;
      seen.set(g.level, n + 1);
      if (g.level === 0 && g.parent !== -1 && index.groups[g.parent].level > 1)
        bare[i] = bareSeen++;
    });
    for (const siblings of [index.roots, ...index.groups.map((g) => g.children)]) {
      siblings.forEach((g, n) => (inParent[g] = n));
    }
    found = { inLevel, inParent, bare };
    cache.set(index, found);
  }
  return found;
}

/**
 * The label of a group: "cell 7" for a cell, "leaf 7.4" for a leaf of a cell, "leaf 0.1" for a leaf
 * that sits straight under the top switch (in no cell), "" for the root (it has no name worth
 * showing) and for a leaf that has no parent. `hint` is the fabric's layout hint.
 */
export function groupLabel(index: FabricIndex, group: number, hint?: string | null): string {
  const g = index.groups[group];
  if (g === undefined) return "";
  const ord = ordinalsOf(index);
  if (g.level === 0) {
    if (g.parent === -1 && index.roots.length === 1) return "";
    if (g.parent === -1) return `${leafNoun(index)} ${ord.inLevel[group] + 1}`;
    const parent = index.groups[g.parent];
    if (parent.level === 1 && hasCells(index)) {
      return `${leafNoun(index)} ${ord.inLevel[g.parent] + 1}.${ord.inParent[group] + 1}`;
    }
    // A leaf straight under the top switch (a login leaf) is in no cell: "leaf 0.1", cell 0 meaning none.
    if (parent.level > 1 && hasCells(index)) return `${leafNoun(index)} 0.${ord.bare[group] + 1}`;
    return `${leafNoun(index)} ${ord.inLevel[group] + 1}`;
  }
  if (g.parent === -1) return "";
  // A group the preset documents is named by its kind: "GPU island 4", not "cell 4".
  const kind = index.physical?.kindOf[group] ?? -1;
  if (kind >= 0) return `${index.physical!.kinds[kind].name} ${ord.inLevel[group] + 1}`;
  return `${levelNoun(index, g.level, hint)} ${ord.inLevel[group] + 1}`;
}

/** What a row or a title says: the label, else the group's own id. */
export function groupTitle(index: FabricIndex, group: number, hint?: string | null): string {
  return groupLabel(index, group, hint) || (index.groups[group]?.id ?? "");
}
