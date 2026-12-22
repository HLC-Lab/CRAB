// The lit path of the scene map: hovering or selecting a node, a leaf, a spine, a core switch, a
// cable pair or an island lights its up-cone to the core (every switch and cable on a way up) and the
// renderer dims the rest. A switch also lights its direct children; an island lights all of itself.
// A selection lights the up-cone of every leaf that holds a selected node. Cached by key (the
// selection's version plus the target), so a frame that changes nothing costs a lookup. Pure.

import type { FabricIndex } from "@/lib/fabricIndex";
import type { SceneGeo } from "@/lib/fabricSceneGeo";
import { targetKey, type SceneTarget } from "@/lib/fabricSceneHit";
import type { Scene } from "@/lib/fabricSceneModel";
import type { NodeSelection } from "@/lib/selection";

export interface SceneLit {
  key: string;
  sw: Uint8Array;
  cable: Uint8Array;
  pair: Uint8Array;
  node: Uint8Array;
  leaf: Uint8Array;
  island: Uint8Array;
  ribbon: Uint8Array;
  lane: Uint8Array;
  /** Switches lit, for the status line and the tests. */
  switches: number;
}

function blank(scene: Scene, geo: SceneGeo, key: string): SceneLit {
  return {
    key,
    sw: new Uint8Array(scene.switches.n),
    cable: new Uint8Array(scene.cables.n),
    pair: new Uint8Array(scene.pairs.n),
    node: new Uint8Array(scene.nodes.n),
    leaf: new Uint8Array(scene.leaves.length),
    island: new Uint8Array(scene.islands.length),
    ribbon: new Uint8Array(scene.ribbons.n),
    lane: new Uint8Array(geo.lanes.n),
    switches: 0,
  };
}

/** Light a switch and everything on a way up from it to the core. */
function lightUp(scene: Scene, geo: SceneGeo, lit: SceneLit, from: number): void {
  const { adj, cables } = scene;
  const groups = Math.max(1, scene.coreGroups);
  const stack = [from];
  while (stack.length > 0) {
    const s = stack.pop() as number;
    if (lit.sw[s] === 0) {
      lit.sw[s] = 1;
      lit.switches += 1;
    }
    for (let j = adj.upStart[s]; j < adj.upStart[s + 1]; j++) {
      const c = adj.upList[j];
      if (lit.cable[c] === 1) continue;
      lit.cable[c] = 1;
      lit.pair[cables.pair[c]] = 1;
      if (cables.group[c] >= 0) {
        const r = geo.ribbonAt[cables.island[c] * groups + cables.group[c]];
        if (r >= 0) lit.ribbon[r] = 1;
      }
      stack.push(cables.b[c]);
    }
  }
}

/** Light the cables that leave a switch upwards, one level and no further. */
function lightUplinks(scene: Scene, geo: SceneGeo, lit: SceneLit, s: number): void {
  const { adj, cables } = scene;
  const groups = Math.max(1, scene.coreGroups);
  for (let j = adj.upStart[s]; j < adj.upStart[s + 1]; j++) {
    const c = adj.upList[j];
    lit.cable[c] = 1;
    lit.pair[cables.pair[c]] = 1;
    if (cables.group[c] >= 0) {
      const r = geo.ribbonAt[cables.island[c] * groups + cables.group[c]];
      if (r >= 0) lit.ribbon[r] = 1;
    }
  }
}

/** Light the cables that end on the switch from below, and the switches at their lower ends. */
function lightChildren(scene: Scene, lit: SceneLit, s: number): void {
  const { adj, cables } = scene;
  for (let j = adj.dnStart[s]; j < adj.dnStart[s + 1]; j++) {
    const c = adj.dnList[j];
    lit.cable[c] = 1;
    lit.pair[cables.pair[c]] = 1;
    const a = cables.a[c];
    if (lit.sw[a] === 0) {
      lit.sw[a] = 1;
      lit.switches += 1;
    }
  }
}

function lightLeaf(scene: Scene, geo: SceneGeo, lit: SceneLit, leafIndex: number): void {
  const leaf = scene.leaves[leafIndex];
  lit.leaf[leafIndex] = 1;
  for (let n = leaf.nodeStart; n < leaf.nodeEnd; n++) {
    lit.node[n] = 1;
    if (geo.laneOf[n] >= 0) lit.lane[geo.laneOf[n]] = 1;
  }
  if (leaf.switchId >= 0) lightUp(scene, geo, lit, leaf.switchId);
}

function lightIsland(scene: Scene, geo: SceneGeo, lit: SceneLit, islandIndex: number): void {
  const island = scene.islands[islandIndex];
  lit.island[islandIndex] = 1;
  for (const li of island.leaves) lightLeaf(scene, geo, lit, li);
  for (const s of island.spines) if (s !== undefined) lightUp(scene, geo, lit, s);
}

/** The lit path of one target. `index` resolves a group to its leaf or island. */
export function litOfTarget(
  scene: Scene,
  geo: SceneGeo,
  index: FabricIndex,
  target: SceneTarget,
): SceneLit {
  const lit = blank(scene, geo, targetKey(target));
  switch (target.kind) {
    case "node": {
      const n = geo.nodeOfHost[target.node];
      if (n < 0) break;
      const leaf = scene.nodes.leaf[n];
      lit.leaf[leaf] = 1;
      lit.node[n] = 1;
      if (geo.laneOf[n] >= 0) lit.lane[geo.laneOf[n]] = 1;
      const s = scene.leaves[leaf].switchId;
      if (s >= 0) lightUp(scene, geo, lit, s);
      break;
    }
    case "leaf": {
      const leaf = geo.leafOfGroup[target.group];
      if (leaf >= 0) lightLeaf(scene, geo, lit, leaf);
      break;
    }
    case "switch": {
      lightUp(scene, geo, lit, target.sw);
      lightChildren(scene, lit, target.sw);
      // The leaves the switch serves, when it is a spine of an island: they are its direct children.
      const island = scene.switches.island[target.sw];
      if (island >= 0 && scene.switches.tier[target.sw] === 1) {
        for (const li of scene.islands[island].leaves) lit.leaf[li] = 1;
      }
      break;
    }
    case "pair": {
      lightUp(scene, geo, lit, scene.pairs.a[target.pair]);
      lightUp(scene, geo, lit, scene.pairs.b[target.pair]);
      lit.pair[target.pair] = 1;
      break;
    }
    default: {
      const island = geo.islandOfGroup[target.group];
      if (island >= 0) lightIsland(scene, geo, lit, island);
      else if (scene.islands.length > 0 && scene.index.roots[0] === target.group) {
        for (const i of scene.islands) lightIsland(scene, geo, lit, i.index);
        for (const id of scene.coreIds) lightUp(scene, geo, lit, id);
      }
    }
  }
  void index;
  return lit;
}

/**
 * What a hover lights. A node, a switch or a link previews its whole path; a leaf block or an island
 * only its uplinks, so passing over a group does not set every link inside it alight.
 */
export function litOfHover(
  scene: Scene,
  geo: SceneGeo,
  index: FabricIndex,
  target: SceneTarget,
): SceneLit {
  if (target.kind !== "leaf" && target.kind !== "group")
    return litOfTarget(scene, geo, index, target);
  const lit = blank(scene, geo, targetKey(target));
  const up = (s: number) => {
    if (s >= 0) lightUplinks(scene, geo, lit, s);
  };
  if (target.kind === "leaf") {
    const leaf = geo.leafOfGroup[target.group];
    if (leaf >= 0) up(scene.leaves[leaf].switchId);
    return lit;
  }
  const at = geo.islandOfGroup[target.group];
  const root = at < 0 && scene.index.roots[0] === target.group;
  for (const island of root ? scene.islands : scene.islands.slice(at, at + 1)) {
    if (at < 0 && !root) break;
    const spines = island.spines.filter((s) => s !== undefined);
    if (spines.length > 0) spines.forEach(up);
    else for (const li of island.leaves) up(scene.leaves[li].switchId);
  }
  return lit;
}

/** The lit path of a selection: the up-cone of every leaf that holds a selected node. */
export function litOfSelection(
  scene: Scene,
  geo: SceneGeo,
  selection: NodeSelection,
  key: string,
): SceneLit | null {
  if (selection.count() === 0) return null;
  const lit = blank(scene, geo, key);
  for (const leaf of scene.leaves) {
    let any = false;
    for (let n = leaf.nodeStart; n < leaf.nodeEnd; n++) {
      if (!selection.has(scene.nodes.host[n])) continue;
      lit.node[n] = 1;
      if (geo.laneOf[n] >= 0) lit.lane[geo.laneOf[n]] = 1;
      any = true;
    }
    if (!any) continue;
    lit.leaf[leaf.index] = 1;
    if (leaf.switchId >= 0) lightUp(scene, geo, lit, leaf.switchId);
  }
  return lit;
}

interface Memo {
  key: string;
  lit: SceneLit | null;
}

const targetMemo = new WeakMap<SceneGeo, Memo>();
const selectionMemo = new WeakMap<SceneGeo, Memo>();

/** The lit path of a hovered or pinned target, memoised by target. */
export function focusOfTarget(
  scene: Scene,
  geo: SceneGeo,
  index: FabricIndex,
  target: SceneTarget | null,
): SceneLit | null {
  if (target === null) return null;
  const key = targetKey(target);
  const memo = targetMemo.get(geo);
  if (memo !== undefined && memo.key === key) return memo.lit;
  const lit = litOfTarget(scene, geo, index, target);
  targetMemo.set(geo, { key, lit });
  return lit;
}

/** The lit path of the selection, memoised by its version. */
export function focusOfSelection(
  scene: Scene,
  geo: SceneGeo,
  selection: NodeSelection | null,
): SceneLit | null {
  if (selection === null || selection.count() === 0) return null;
  const key = `s${selection.version}`;
  const memo = selectionMemo.get(geo);
  if (memo !== undefined && memo.key === key) return memo.lit;
  const lit = litOfSelection(scene, geo, selection, key);
  selectionMemo.set(geo, { key, lit });
  return lit;
}
