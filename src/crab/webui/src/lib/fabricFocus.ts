// Which links the map lights. A selection (a click, the group list, a box) lights every link going
// out of what is selected, up to the core: a node's cable, its leaf's uplinks, the island's uplinks
// and its cables to each core group; the rest of the links dim. A hover shows the same as a lighter
// preview and dims nothing. Pure: no Vue, no canvas. The answer is memoised per layout, so a frame
// that changes nothing about the selection or the hover costs a lookup.

import type { FabricIndex } from "@/lib/fabricIndex";
import type { FabricLayout } from "@/lib/fabricLayout";
import { coreWiring } from "@/lib/fabricCoreWiring";
import { cacheOf, type HoverTarget } from "@/lib/fabricMapHit";
import type { NodeSelection } from "@/lib/selection";

export interface Focus {
  /** A selection lights and dims the rest; a hover only previews. */
  source: "selection" | "hover";
  /** 1 for each group that is selected or hovered, has a selected node, or is above one. */
  groups: Uint8Array;
  /** 1 for each cable of the layout that leaves a lit group. */
  cables: Uint8Array;
  /** 1 for each link of `coreWiring` that leaves a lit island. */
  links: Uint8Array;
  /** The one hovered node, or -1; a selection says its nodes through `selection.has`. */
  node: number;
}

/** Mark a group and every group above it, except where the chain was already marked. */
function markUp(index: FabricIndex, groups: Uint8Array, from: number): void {
  for (let g = from; g >= 0 && groups[g] === 0; g = index.groups[g].parent) groups[g] = 1;
}

/** Mark a group and every group below it. */
function markDown(index: FabricIndex, groups: Uint8Array, from: number): void {
  groups[from] = 1;
  for (const child of index.groups[from].children) markDown(index, groups, child);
}

function finish(
  layout: FabricLayout,
  index: FabricIndex,
  source: Focus["source"],
  groups: Uint8Array,
  node: number,
): Focus {
  const cache = cacheOf(layout, index);
  const cables = new Uint8Array(layout.cables.length);
  for (let g = 0; g < groups.length; g++) {
    if (groups[g] === 1 && cache.uplinkOf[g] >= 0) cables[cache.uplinkOf[g]] = 1;
  }
  const wiring = coreWiring(layout, index);
  const links = new Uint8Array(wiring.length);
  for (let i = 0; i < wiring.length; i++) if (groups[wiring[i].island] === 1) links[i] = 1;
  return { source, groups, cables, links, node };
}

function ofSelection(
  layout: FabricLayout,
  index: FabricIndex,
  selection: NodeSelection,
): Focus | null {
  if (selection.count() === 0) return null;
  const groups = new Uint8Array(index.groups.length);
  // Deepest groups first would do; any group with a selected node is lit, and so are those above it.
  for (let g = 0; g < index.groups.length; g++) {
    if (groups[g] === 0 && selection.groupState(index.groups[g].ranges) !== "none") {
      markUp(index, groups, g);
    }
  }
  return finish(layout, index, "selection", groups, -1);
}

function ofHover(layout: FabricLayout, index: FabricIndex, target: HoverTarget): Focus | null {
  if (target.kind === "cable" || target.kind === "bundle") {
    const groups = new Uint8Array(index.groups.length);
    if (target.kind === "bundle") {
      markUp(index, groups, coreWiring(layout, index)[target.link].island);
    } else {
      const from = cacheOf(layout, index).cableFrom[target.cable];
      if (from >= 0) markUp(index, groups, from);
    }
    return finish(layout, index, "hover", groups, -1);
  }
  const groups = new Uint8Array(index.groups.length);
  if (target.kind === "node") {
    markUp(index, groups, index.leafOf[target.node]);
    return finish(layout, index, "hover", groups, target.node);
  }
  markUp(index, groups, index.groups[target.group].parent);
  markDown(index, groups, target.group);
  return finish(layout, index, "hover", groups, -1);
}

function hoverKey(target: HoverTarget): string {
  switch (target.kind) {
    case "node":
      return `n${target.node}`;
    case "cable":
      return `c${target.cable}`;
    case "bundle":
      return `b${target.link}`;
    default:
      return `g${target.group}`;
  }
}

interface Memo {
  key: string;
  selection: NodeSelection | null;
  focus: Focus | null;
}

const selectionMemos = new WeakMap<FabricLayout, Memo>();
const hoverMemos = new WeakMap<FabricLayout, Memo>();

/**
 * The focus of the selection: every link out of a selected node, leaf or island, up to the core.
 * Null when nothing is selected.
 */
export function selectionFocus(
  layout: FabricLayout,
  index: FabricIndex,
  selection: NodeSelection | null,
): Focus | null {
  if (selection === null || selection.count() === 0) return null;
  const key = `s${selection.version}`;
  const memo = selectionMemos.get(layout);
  if (memo !== undefined && memo.key === key && memo.selection === selection) return memo.focus;
  const focus = ofSelection(layout, index, selection);
  selectionMemos.set(layout, { key, selection, focus });
  return focus;
}

/**
 * The focus of the hovered thing, for the lighter preview: a node's way up, a leaf's or island's
 * way up (and, for an island, all below it), a cable's or core link's way up. Null with no hover.
 */
export function hoverFocus(
  layout: FabricLayout,
  index: FabricIndex,
  hover: HoverTarget | null,
): Focus | null {
  if (hover === null) return null;
  const key = hoverKey(hover);
  const memo = hoverMemos.get(layout);
  if (memo !== undefined && memo.key === key) return memo.focus;
  const focus = ofHover(layout, index, hover);
  hoverMemos.set(layout, { key, selection: null, focus });
  return focus;
}
