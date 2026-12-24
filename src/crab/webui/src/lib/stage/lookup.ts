// The ways back from what the rest of the app names (a host, a fabric group) to the scene's indices,
// built once per scene.

import type { Scene } from "@/lib/fabricSceneModel";

export interface Lookup {
  /** Scene node of a host (an index into `FabricIndex.hosts`), -1 when the scene draws none. */
  nodeOfHost: Int32Array;
  leafOfGroup: Int32Array;
  islandOfGroup: Int32Array;
  /** Nested frame of a fabric group, -1 for none. */
  frameOfGroup: Int32Array;
  leafOfSwitch: Int32Array;
}

const LOOKUPS = new WeakMap<Scene, Lookup>();

export function lookupOf(scene: Scene): Lookup {
  let found = LOOKUPS.get(scene);
  if (found !== undefined) return found;
  const groups = scene.index.groups.length;
  found = {
    nodeOfHost: new Int32Array(scene.index.hosts.length).fill(-1),
    leafOfGroup: new Int32Array(groups).fill(-1),
    islandOfGroup: new Int32Array(groups).fill(-1),
    frameOfGroup: new Int32Array(groups).fill(-1),
    leafOfSwitch: new Int32Array(scene.switches.n).fill(-1),
  };
  for (let n = 0; n < scene.nodes.n; n++) found.nodeOfHost[scene.nodes.host[n]] = n;
  for (const leaf of scene.leaves) {
    found.leafOfGroup[leaf.group] = leaf.index;
    if (leaf.switchId >= 0) found.leafOfSwitch[leaf.switchId] = leaf.index;
  }
  for (const island of scene.islands) found.islandOfGroup[island.group] = island.index;
  for (const frame of scene.frames) found.frameOfGroup[frame.group] = frame.index;
  LOOKUPS.set(scene, found);
  return found;
}
