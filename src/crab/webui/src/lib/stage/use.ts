// Which map draws a fabric: the scene map takes the trees (and a flat cluster, which is a tree of
// one level) whose tiers it can lay out; a dragonfly, a torus and any unknown kind keep the old map.

import type { Fabric } from "@/api/types";
import type { LayoutInput } from "@/lib/fabricLayout";
import { buildScene, type Scene } from "@/lib/fabricSceneModel";

/** The scene of a fabric, or null when the old map keeps drawing it. */
export function stageScene(input: LayoutInput): Scene | null {
  const kind = input.hint;
  if (kind !== "tree" && kind !== "flat") return null;
  const scene = buildScene({ layout_hint: kind } as Fabric, input.index);
  return scene.supported ? scene : null;
}
