// Which map draws a fabric. The scene map takes what is a tree of groups with joins over it: a fat
// tree, a dragonfly (groups on the mesh bar) and a flat cluster, when its tiers can be laid out. A
// torus keeps the old map (its joins are a grid, placed by coordinates), and so do an unknown hint
// and a tree deeper than core, islands and leaves.

import type { Fabric } from "@/api/types";
import type { LayoutInput } from "@/lib/fabricLayout";
import { buildScene, type Scene } from "@/lib/fabricSceneModel";

/** The scene of a fabric, or null when the old map keeps drawing it. */
export function stageScene(input: LayoutInput): Scene | null {
  const kind = input.hint;
  if (kind !== "tree" && kind !== "flat" && kind !== "dragonfly") return null;
  const scene = buildScene({ layout_hint: kind } as Fabric, input.index);
  return scene.supported ? scene : null;
}
