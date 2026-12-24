// What the map draws for a fabric: a tree of groups with joins over it (a fat tree, a dragonfly, a
// flat cluster, at any depth) or a grid placed by coordinates (a torus or a mesh). A fabric whose
// wiring is not known is drawn as frames, never with a made-up link.

import type { Fabric } from "@/api/types";
import type { LayoutInput } from "@/lib/fabricLayout";
import { buildScene, type Scene } from "@/lib/fabricSceneModel";
import { gridFault, gridScene } from "./grid";

export function stageScene(input: LayoutInput): Scene {
  const { index, coords, hint } = input;
  const kind = hint ?? "tree";
  if (coords && gridFault(coords, index.hosts) === null) return gridScene(index, coords, kind);
  return buildScene({ layout_hint: kind } as Fabric, index);
}
