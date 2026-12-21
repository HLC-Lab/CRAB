/** The hover card of a scene target, with no states and no selection (not a spec itself). */
import type { SceneGeo } from "@/lib/fabricSceneGeo";
import { describeSceneTarget } from "@/lib/fabricSceneCard";
import type { SceneTarget } from "@/lib/fabricSceneHit";
import type { Scene } from "@/lib/fabricSceneModel";

export function sceneCard(scene: Scene, geo: SceneGeo, target: SceneTarget) {
  return describeSceneTarget(scene, geo, null, null, target);
}
