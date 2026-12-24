// What lights up for the thing under the pointer, a selection or a job: one byte a thing, written
// into arrays that are reused, so a hover allocates nothing. `SELF` is the thing itself, `PATH` what
// it reaches; everything left at rest is drawn dimmed while anything is lit.

import { CABLE_LEAF_SPINE, FORM_BOX, type Scene } from "@/lib/fabricSceneModel";
import { cellsOf } from "./cells";
import { cellNodes, neighbours } from "./grid";
import { lookupOf, type Lookup } from "./lookup";
import type { StageTarget } from "./pick";
import { CHOSEN, KEPT, PATH, SELF, type Lit, type StageLayout } from "./types";

/** How many frames a scene has that light up: islands, or the planes of a grid. */
export function frameCount(scene: Scene): number {
  return scene.grid ? scene.grid.planes : scene.islands.length;
}

export function createLit(scene: Scene): Lit {
  return {
    any: false,
    node: new Uint8Array(scene.nodes.n),
    sw: new Uint8Array(scene.switches.n),
    cable: new Uint8Array(scene.cables.n),
    drop: new Uint8Array(scene.nodeCables.n),
    island: new Uint8Array(frameCount(scene)),
    core: new Uint8Array(scene.coreGroups),
  };
}

export function clearLit(lit: Lit): Lit {
  lit.any = false;
  lit.node.fill(0);
  lit.sw.fill(0);
  lit.cable.fill(0);
  lit.drop.fill(0);
  lit.island.fill(0);
  lit.core.fill(0);
  return lit;
}

/** Scratch for the paths of a job, one set per scene. */
interface Scratch {
  leaf: Uint8Array;
  /** Involved leaves of each island. */
  island: Int32Array;
  /** How many involved islands reach each core switch, and the last one counted. */
  reach: Int32Array;
  last: Int32Array;
}

const SCRATCH = new WeakMap<Scene, Scratch>();

function scratchOf(scene: Scene): Scratch {
  let s = SCRATCH.get(scene);
  if (s === undefined) {
    s = {
      leaf: new Uint8Array(scene.leaves.length),
      island: new Int32Array(scene.islands.length),
      reach: new Int32Array(scene.switches.n),
      last: new Int32Array(scene.switches.n),
    };
    SCRATCH.set(scene, s);
  }
  return s;
}

interface Ctx {
  scene: Scene;
  lit: Lit;
  look: Lookup;
  dropOfNode: Int32Array;
}

/** A switch at least as bright as `level`. */
function raise(of: Uint8Array, i: number, level: number): void {
  if (of[i] < level) of[i] = level;
}

/** A cable and, when it goes to the core, the switch and the group it reaches. */
function cable({ scene, lit }: Ctx, c: number): void {
  lit.cable[c] = PATH;
  const b = scene.cables.b[c];
  raise(lit.sw, b, PATH);
  const g = scene.cables.group[c];
  if (g >= 0) raise(lit.core, g, PATH);
}

/** In a nested tree, the way there goes on: up from every switch a cable reaches, to the top. */
function climb(ctx: Ctx, s: number): void {
  const { scene } = ctx;
  if (scene.frames.length === 0) return;
  const { upStart, upList } = scene.adj;
  for (let j = upStart[s]; j < upStart[s + 1]; j++) {
    const c = upList[j];
    cable(ctx, c);
    climb(ctx, scene.cables.b[c]);
  }
}

/** From a unit's spines or its bar up to the top. */
function climbFrom(ctx: Ctx, i: number): void {
  const isl = ctx.scene.islands[i];
  if (isl.short) {
    for (const li of isl.leaves) {
      const s = ctx.scene.leaves[li].switchId;
      if (s >= 0) climb(ctx, s);
    }
  }
  for (const s of isl.spines) climb(ctx, s);
  if (isl.exit >= 0) climb(ctx, isl.exit);
}

function uplinks(ctx: Ctx, s: number): void {
  const { upStart, upList } = ctx.scene.adj;
  for (let j = upStart[s]; j < upStart[s + 1]; j++) cable(ctx, upList[j]);
}

/** The cables that end on a switch from below, and the switches they come from. */
function downlinks(ctx: Ctx, s: number): void {
  const { scene, lit } = ctx;
  const { dnStart, dnList } = scene.adj;
  for (let j = dnStart[s]; j < dnStart[s + 1]; j++) {
    const c = dnList[j];
    lit.cable[c] = PATH;
    const a = scene.cables.a[c];
    raise(lit.sw, a, PATH);
    const island = scene.switches.island[a];
    if (island >= 0) raise(lit.island, island, PATH);
  }
}

function node(ctx: Ctx, n: number, level: number): void {
  ctx.lit.node[n] = level;
  const d = ctx.dropOfNode[n];
  if (d >= 0) ctx.lit.drop[d] = PATH;
}

/** A leaf group of several switches: its row of boxes, and its links out. */
function beyond(ctx: Ctx, i: number): void {
  const isl = ctx.scene.islands[i];
  if (!isl.short) return;
  for (const s of isl.spines) raise(ctx.lit.sw, s, PATH);
  if (isl.exit >= 0) uplinks(ctx, isl.exit);
}

/** A leaf as the thing: its nodes, its switch and the first hop up. */
function leaf(ctx: Ctx, li: number): void {
  const l = ctx.scene.leaves[li];
  for (let n = l.nodeStart; n < l.nodeEnd; n++) node(ctx, n, SELF);
  if (l.switchId < 0) return;
  ctx.lit.sw[l.switchId] = SELF;
  uplinks(ctx, l.switchId);
  beyond(ctx, l.island);
  climbFrom(ctx, l.island);
  // A group that is one leaf reaches every other group, like any group.
  if (ctx.scene.mesh !== null && ctx.scene.islands[l.island].short) bar(ctx, l.island);
}

/** The cables up from a switch of a lit island: only those to the core light. */
function exitsOf({ scene, lit }: Ctx, s: number): void {
  const { upStart, upList } = scene.adj;
  for (let j = upStart[s]; j < upStart[s + 1]; j++) {
    const c = upList[j];
    const g = scene.cables.group[c];
    lit.cable[c] = g >= 0 ? PATH : KEPT;
    raise(lit.sw, scene.cables.b[c], KEPT);
    if (g >= 0) raise(lit.core, g, KEPT);
  }
}

/** Every group's way to the others: the bar and all trunks on it, `from`'s as the thing's own. */
function bar({ scene, lit }: Ctx, from: number): void {
  const { cables } = scene;
  lit.core[0] = PATH;
  lit.sw[scene.coreIds[0]] = from < 0 ? SELF : PATH;
  for (let c = 0; c < cables.n; c++) {
    if (cables.group[c] < 0) continue;
    // Of the other groups' strands only those to `from` are its links.
    const other = cables.partner[c] === from;
    if (from >= 0 && cables.partner[c] >= 0 && cables.island[c] !== from && !other) continue;
    lit.cable[c] = cables.island[c] === from || other ? SELF : PATH;
    raise(lit.sw, cables.a[c], PATH);
  }
}

/**
 * An island as the thing: it and its ways to the core light, everything in it keeps its rest colours
 * (hundreds of lit switches and wires would say nothing). Pointed at over the mesh bar, it lights
 * every other group's trunk too: it reaches each of them in one hop.
 */
function island(ctx: Ctx, i: number): void {
  const { scene, lit } = ctx;
  const isl = scene.islands[i];
  lit.island[i] = SELF;
  if (isl.exit >= 0) exitsOf(ctx, isl.exit);
  for (const s of isl.spines) {
    if (s === undefined) continue;
    raise(lit.sw, s, KEPT);
    exitsOf(ctx, s);
  }
  for (const li of isl.leaves) {
    const l = scene.leaves[li];
    for (let n = l.nodeStart; n < l.nodeEnd; n++) {
      lit.node[n] = KEPT;
      const d = ctx.dropOfNode[n];
      if (d >= 0) lit.drop[d] = KEPT;
    }
    if (l.switchId < 0) continue;
    raise(lit.sw, l.switchId, KEPT);
    exitsOf(ctx, l.switchId);
  }
  climbFrom(ctx, i);
  if (scene.mesh !== null) bar(ctx, i);
}

/** A group above the islands: everything in it, its switches, and their way up. */
function frameTarget(ctx: Ctx, f: number): void {
  const frame = ctx.scene.frames[f];
  for (const s of frame.switches) {
    ctx.lit.sw[s] = SELF;
    climb(ctx, s);
  }
  for (const item of frame.items) {
    if ("frame" in item) frameTarget(ctx, item.frame);
    else island(ctx, item.island);
  }
}

function coreSwitch(ctx: Ctx, s: number): void {
  ctx.lit.sw[s] = SELF;
  downlinks(ctx, s);
}

function oneNode(ctx: Ctx, n: number): void {
  const { scene, lit } = ctx;
  node(ctx, n, SELF);
  const s = scene.leaves[scene.nodes.leaf[n]].switchId;
  if (s < 0) return;
  raise(lit.sw, s, PATH);
  uplinks(ctx, s);
  beyond(ctx, scene.leaves[scene.nodes.leaf[n]].island);
  climbFrom(ctx, scene.leaves[scene.nodes.leaf[n]].island);
}

function oneSwitch(ctx: Ctx, s: number): void {
  const { scene, lit } = ctx;
  const li = ctx.look.leafOfSwitch[s];
  if (li >= 0) return leaf(ctx, li);
  if (scene.mesh !== null && s === scene.coreIds[0]) return bar(ctx, -1);
  if (scene.switches.group[s] >= 0) {
    coreSwitch(ctx, s);
    raise(lit.core, scene.switches.group[s], PATH);
    return;
  }
  lit.sw[s] = SELF;
  raise(lit.island, scene.switches.island[s], PATH);
  uplinks(ctx, s);
  downlinks(ctx, s);
  climb(ctx, s);
}

/**
 * The nodes of a job or a selection and every cable a shortest path between two of them may take:
 * inside a leaf nothing above its switch, inside an island its spines, between islands the core
 * switches that two of them reach.
 */
function nodeSet(ctx: Ctx, hosts: ArrayLike<number>): void {
  const { scene, lit, look } = ctx;
  const scratch = scratchOf(scene);
  const { leaf: seen, island: inIsland, reach, last } = scratch;
  seen.fill(0);
  inIsland.fill(0);
  for (let i = 0; i < hosts.length; i++) {
    const n = look.nodeOfHost[hosts[i]];
    if (n < 0) continue;
    node(ctx, n, SELF);
    const li = scene.nodes.leaf[n];
    if (seen[li]) continue;
    seen[li] = 1;
    const l = scene.leaves[li];
    inIsland[l.island] += 1;
    if (l.switchId >= 0) raise(lit.sw, l.switchId, PATH);
  }
  let islands = 0;
  let leaves = 0;
  for (let i = 0; i < inIsland.length; i++) {
    if (inIsland[i] === 0) continue;
    islands += 1;
    leaves += inIsland[i];
  }
  if (leaves < 2) return;

  const { upStart, upList } = scene.adj;
  /** The switches and bars an island leaves by: its exit, else its spines or its lone leaf. */
  const exits = (i: number): number[] => {
    const isl = scene.islands[i];
    if (isl.exit >= 0) return [isl.exit];
    return isl.spines.length > 0 ? isl.spines : [scene.leaves[isl.leaves[0]].switchId];
  };
  if (islands > 1) {
    reach.fill(0);
    last.fill(-1);
    for (let i = 0; i < inIsland.length; i++) {
      if (inIsland[i] === 0) continue;
      for (const s of exits(i)) {
        for (let j = upStart[s]; j < upStart[s + 1]; j++) {
          const c = upList[j];
          const b = scene.cables.b[c];
          if (scene.cables.group[c] < 0 || last[b] === i) continue;
          last[b] = i;
          reach[b] += 1;
        }
      }
    }
  }
  for (let i = 0; i < inIsland.length; i++) {
    if (inIsland[i] === 0) continue;
    raise(lit.island, i, PATH);
    for (const s of exits(i)) {
      if (inIsland[i] > 1 && !scene.islands[i].short) raise(lit.sw, s, PATH);
      if (islands < 2) continue;
      for (let j = upStart[s]; j < upStart[s + 1]; j++) {
        const c = upList[j];
        if (scene.cables.group[c] < 0 || reach[scene.cables.b[c]] < 2) continue;
        // Over the mesh bar only the strands to a group the job is in.
        const to = scene.cables.partner[c];
        if (to >= 0 && inIsland[to] === 0) continue;
        cable(ctx, c);
        raise(lit.sw, s, PATH);
      }
    }
    // Inside, every spine or the leaves' bar is on some shortest path.
    const isl = scene.islands[i];
    if (inIsland[i] > 1 || islands > 1) {
      for (const s of isl.spines) if (scene.switches.form[s] === FORM_BOX) raise(lit.sw, s, PATH);
      if (isl.bus >= 0) raise(lit.sw, isl.bus, PATH);
    }
    // Up from each involved leaf to the spines the paths pass.
    for (const li of scene.islands[i].leaves) {
      const s = scene.leaves[li].switchId;
      if (!seen[li] || s < 0) continue;
      for (let j = upStart[s]; j < upStart[s + 1]; j++) {
        const c = upList[j];
        if (scene.cables.kind[c] === CABLE_LEAF_SPINE && lit.sw[scene.cables.b[c]] !== 0) {
          lit.cable[c] = PATH;
        }
      }
    }
  }
}

/**
 * Write what `what` lights into `into`: a target under the pointer, or the host indices of a job or a
 * selection. Null, and the whole machine as a target, leave everything at rest.
 */
export function litOf(
  scene: Scene,
  layout: StageLayout,
  what: StageTarget | ArrayLike<number> | null,
  into: Lit,
): Lit {
  clearLit(into);
  if (what === null) return into;
  if (scene.grid) return litGrid(scene, what, into);
  const look = lookupOf(scene);
  const ctx: Ctx = { scene, lit: into, look, dropOfNode: cellsOf(layout).dropOfNode };
  if (!("kind" in what)) {
    nodeSet(ctx, what);
    into.any = what.length > 0;
    return into;
  }
  into.any = true;
  switch (what.kind) {
    case "node": {
      const n = look.nodeOfHost[what.node];
      if (n >= 0) oneNode(ctx, n);
      else into.any = false;
      break;
    }
    case "leaf": {
      const li = look.leafOfGroup[what.group];
      if (li >= 0) leaf(ctx, li);
      else into.any = false;
      break;
    }
    case "switch":
      oneSwitch(ctx, what.sw);
      break;
    case "plane":
    case "unit":
      // Only a grid has these, and it lights its own way.
      into.any = false;
      break;
    case "cores":
      if (scene.mesh !== null) {
        bar(ctx, -1);
        break;
      }
      into.core[what.of] = SELF;
      for (let c = 0; c < scene.coreWidth; c++) {
        coreSwitch(ctx, scene.coreIds[what.of * scene.coreWidth + c]);
      }
      break;
    default: {
      const i = look.islandOfGroup[what.group];
      const f = look.frameOfGroup[what.group];
      if (i >= 0) island(ctx, i);
      else if (f >= 0) frameTarget(ctx, f);
      else into.any = false;
    }
  }
  return into;
}

/** A grid lights the thing and the nodes one link away; a job or a selection its nodes. */
function litGrid(scene: Scene, what: StageTarget | ArrayLike<number>, into: Lit): Lit {
  const look = lookupOf(scene);
  if (!("kind" in what)) {
    for (let i = 0; i < what.length; i++) {
      const n = look.nodeOfHost[what[i]];
      if (n >= 0) into.node[n] = SELF;
    }
    into.any = what.length > 0;
    return into;
  }
  into.any = true;
  if (what.kind === "node") {
    const n = look.nodeOfHost[what.node];
    if (n < 0) into.any = false;
    else {
      for (const nb of neighbours(scene, n)) into.node[nb.node] = PATH;
      into.node[n] = SELF;
    }
  } else if (what.kind === "unit" || what.kind === "plane") {
    for (const n of cellNodes(scene, what)) into.node[n] = SELF;
    if (what.kind === "plane" && scene.grid!.planes > 1) into.island[what.of] = SELF;
  } else into.node.fill(KEPT);
  return into;
}

/** Mark the selected nodes (a mask over host indices) on top of whatever is lit. */
export function markChosen(scene: Scene, into: Lit, mask: ArrayLike<number>): void {
  const { host } = scene.nodes;
  for (let n = 0; n < into.node.length; n++) if (mask[host[n]]) into.node[n] = CHOSEN;
}
