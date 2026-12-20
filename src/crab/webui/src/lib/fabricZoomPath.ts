// The zoom path in the page header: which groups the map is zoomed into, outermost first. The map
// counts as zoomed in when it is at least `IN` times closer than the fit view; the deepest group
// that then holds the centre of the view and takes up a quarter of it on one axis is the one you
// are in, and every group above it on the way down is part of the path, so "cell 7 / leaf 7.4"
// reads as where you are. Pure: no Vue, no DOM.

import type { FabricIndex } from "@/lib/fabricIndex";
import type { FabricLayout, LayoutGroup } from "@/lib/fabricLayout";
import { groupLabel } from "@/lib/fabricNames";
import { TOOLS_INSET, fitMargin, fitView, toWorld, type View } from "@/lib/fabricMapView";

export interface ZoomCrumb {
  /** Index into `index.groups`. */
  group: number;
  /** "cell 7", "leaf 7.4": the label the rest of the page uses. */
  label: string;
  /** The last crumb of the node level: the open node (its `group` is -1). */
  node?: string;
}

/** The map is zoomed in when its scale is this many times the fit view's. */
const IN = 1.8;
/** A group is the one you are in when it covers this much of the view along one axis. */
const FILL = 0.25;

function holds(group: LayoutGroup, x: number, y: number): boolean {
  return (
    group.placed && x >= group.x && x <= group.x + group.w && y >= group.y && y <= group.y + group.h
  );
}

/** The groups holding the world point, from the top of the tree down. */
function chainAt(layout: FabricLayout, x: number, y: number): number[] {
  const chain: number[] = [];
  let level = layout.roots;
  for (;;) {
    const next = level.find((g) => holds(layout.groups[g], x, y));
    if (next === undefined) return chain;
    chain.push(next);
    level = layout.groups[next].children;
  }
}

export function zoomPath(
  index: FabricIndex,
  layout: FabricLayout,
  hint: string | null,
  view: View,
  width: number,
  height: number,
): ZoomCrumb[] {
  if (width <= 0 || height <= 0 || layout.strategy === "lattice") return [];
  const margin = fitMargin(layout);
  const fit = fitView(
    layout.world,
    width,
    height,
    margin,
    Infinity,
    Math.max(TOOLS_INSET, margin),
  ).k;
  if (view.k < IN * fit) return [];
  const centre = toWorld(view, width / 2, height / 2);
  const chain = chainAt(layout, centre.x, centre.y);
  let deepest = -1;
  chain.forEach((g, i) => {
    const r = layout.groups[g];
    if (Math.max((r.w * view.k) / width, (r.h * view.k) / height) >= FILL) deepest = i;
  });
  const path: ZoomCrumb[] = [];
  for (const group of chain.slice(0, deepest + 1)) {
    const label = groupLabel(index, group, hint);
    if (label !== "") path.push({ group, label });
  }
  return path;
}
