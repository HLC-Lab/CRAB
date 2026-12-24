// The scene model of the fat-tree map: the fabric's tree of groups turned into switches (core, spine,
// leaf), node tiles and cables on numbered port slots, with a CSR adjacency. Typed arrays hold the
// hot data. Pure: no Vue, no canvas, no geometry (`stage/layout.ts` places it).
//
// Nothing here is a machine's name or count: any number of core switches, spines and uplinks works,
// a topology with no core band works, a flat cluster (one switch or none) works. The preset gives
// only the totals of a kind's uplinks, so the wiring is derived from them and every switch cable is
// flagged `derived` (the map says so on hover). Rules:
//   - a leaf has `k = round(up_links / spines)` links to every spine of its island;
//   - a spine with `u` uplinks sends `m = floor(u / G)` links to core switch `(g, j mod C)` in each of
//     the `G` core groups (`j` is the spine index, `C` the core switches of a group); a leftover link
//     shifts to the next core switch of its group;
//   - a leaf standing alone under the core sends `m` links to one core switch of every group.
// A cable always starts and ends on a numbered slot; a core switch that no link reaches is reported
// in `unwiredCores` and `notes`, never dropped silently.

import type { SceneGrid } from "@/lib/stage/grid";
import type { Fabric, FabricPhysicalKind } from "@/api/types";
import type { FabricIndex } from "@/lib/fabricIndex";
import {
  CONTAINER,
  IS_SWITCH,
  NOT_SAID,
  joinAcross,
  joinUp,
  joinWithin,
  switchState,
  type LinkFact,
} from "@/lib/fabricJoins";
import { hardwareClasses, type HardwareClasses } from "@/lib/fabricSceneGroups";
/** The world sizes a hardware block takes: a node's pitch and the gap between blocks. */
const PITCH_X = 22;
const PITCH_Y = 13;
const BLOCK_GAP = 7;

export const TIER_LEAF = 0;
export const TIER_SPINE = 1;
export const TIER_CORE = 2;

export const CABLE_LEAF_SPINE = 0;
export const CABLE_SPINE_CORE = 1;
/** A leaf that hangs straight under the core, with no spine switch of its own. */
export const CABLE_LEAF_CORE = 2;

/** A switch that is one real box. */
export const FORM_BOX = 0;
/** A bar that is no switch: "somewhere inside", or a joint only the scheduler's tree names. */
export const FORM_BUS = 1;
/** The bar of the groups that reach each other directly. */
export const FORM_MESH = 2;

/** Nodes of a leaf are laid in a grid of at most this many rows (80), or 3 when the cluster is small. */
export const ROWS_MAX = 80;
export const ROWS_SMALL = 3;
/** A cluster with this many nodes or fewer is small. */
export const SMALL_NODES = 160;

export interface SceneIsland {
  index: number;
  /** Index into `FabricIndex.groups`. */
  group: number;
  id: string;
  /** Index into `FabricIndex.physical.kinds`, or -1. */
  kind: number;
  /** A leaf standing alone (no spines of its own). */
  short: boolean;
  /** Switch id of each spine, by spine index. Ids follow the display order (see `spineOrder`). */
  spines: number[];
  /** The bar the leaves' cables end on when they reach no box, -1 without one. */
  bus: number;
  /** The switch or bar the island's cables to the top leave from, -1 when they leave the spines. */
  exit: number;
  /** Indices into `Scene.leaves`. */
  leaves: number[];
}

/** Nodes of one leaf with the same hardware class, drawn as one labelled block. */
export interface SceneBlock {
  index: number;
  leaf: number;
  /** Index into `Scene.hardware.classes`. */
  cls: number;
  /** The block's nodes are `[nodeStart, nodeEnd)` in `Scene.nodes`. */
  nodeStart: number;
  nodeEnd: number;
  /** The block's first column in the leaf's grid, and its own columns and rows. */
  colStart: number;
  cols: number;
  rows: number;
}

export interface SceneLeaf {
  index: number;
  group: number;
  id: string;
  island: number;
  kind: number;
  /** The leaf's switch id, or -1 when the cluster draws no leaf switch. */
  switchId: number;
  /** The leaf's nodes are `[nodeStart, nodeEnd)` in `Scene.nodes`. */
  nodeStart: number;
  nodeEnd: number;
  cols: number;
  rows: number;
  /** Documented uplinks of the leaf's kind (0 when unknown). */
  up: number;
  /** The hardware blocks of a small cluster's leaf whose nodes differ; empty for one plain grid. */
  blocks: SceneBlock[];
}

/** A group that holds other groups below the top, in a tree deeper than core, islands and leaves. */
export interface SceneFrame {
  index: number;
  group: number;
  /** Index into `Scene.frames`, -1 for one that stands under the top. */
  parent: number;
  /** 0 for one under the top, one more per step down. */
  depth: number;
  /** What it holds, in display order. */
  items: Array<{ frame: number } | { island: number }>;
  /** Its switch row: boxes, one joint, or none for a group that only holds others. */
  switches: number[];
  /** The nearest frame above with switches, which its links go up to; -1 for the top. */
  up: number;
}
export interface Scene {
  /** The fabric's layout hint: `tree`, `flat`, `dragonfly`, `torus`... */
  kind: string;
  flat: boolean;
  small: boolean;
  /** A top tier above the islands (a core band): core switches, a joint or the mesh bar. */
  hasCore: boolean;
  /** The groups that reach each other directly, with their counts where said. */
  mesh: {
    /** The level of the groups. */
    level: number;
    links: number | null;
    gbps: number | null;
    /** All links between all pairs, null when the count per pair is not said. */
    total: number | null;
  } | null;
  /** Some island has spine switches. */
  hasMid: boolean;
  /** Leaves have switch glyphs. */
  hasLeafSwitch: boolean;
  /** False when the tree is deeper than core, islands and leaves: the caller keeps the old map. */
  supported: boolean;
  /** Some leaf is drawn as hardware blocks. */
  grouped: boolean;
  /** The hardware classes of a small cluster's nodes, or null for a large one. */
  hardware: HardwareClasses | null;
  coreGroups: number;
  /** Core switches of one group. */
  coreWidth: number;
  /** Switch ids of the core, by `group * coreWidth + c`. */
  coreIds: Int32Array;
  islands: SceneIsland[];
  leaves: SceneLeaf[];
  /** Empty unless the tree is deeper than core, islands and leaves. */
  frames: SceneFrame[];
  /** Set for a torus or a mesh: nodes stand by coordinates, with no switches. */
  grid?: SceneGrid;
  switches: {
    n: number;
    tier: Uint8Array;
    /** Island of a spine or a leaf, -1 for a core switch. */
    island: Int32Array;
    /** Core group of a core switch, -1 otherwise. */
    group: Int32Array;
    /** Position in its kind: core `c`, spine `j`, 0 for a leaf. */
    index: Int32Array;
    kind: Int16Array;
    form: Uint8Array;
    /** Up and down port counts (the cables that end on each side). */
    up: Int32Array;
    dn: Int32Array;
  };
  nodes: {
    n: number;
    leaf: Int32Array;
    col: Int32Array;
    row: Int32Array;
    /** Index into its leaf's `blocks`, 0 for a leaf with none. */
    block: Int32Array;
    /** Index into `FabricIndex.hosts`. */
    host: Int32Array;
  };
  /** One cable per node, from a down port of its leaf switch to the tile. */
  nodeCables: {
    n: number;
    sw: Int32Array;
    node: Int32Array;
    slot: Int32Array;
    derived: Uint8Array;
  };
  /** Switch cables: `a` is the lower switch (its up port `slotA`), `b` the upper (its down port `slotB`). */
  cables: {
    n: number;
    a: Int32Array;
    b: Int32Array;
    kind: Uint8Array;
    slotA: Int32Array;
    slotB: Int32Array;
    derived: Uint8Array;
    /** 1 when the number of these cables is a documented count, not just "linked". */
    counted: Uint8Array;
    /** The island a mesh cable reaches, -1 elsewhere. */
    partner: Int32Array;
    /** Index into `pairs`. */
    pair: Int32Array;
    island: Int32Array;
    /** Core group of an upper cable, -1 for a leaf-spine cable. */
    group: Int32Array;
  };
  /** One row per pair of switches that a cable joins, with the number of cables between them. */
  pairs: {
    n: number;
    a: Int32Array;
    b: Int32Array;
    count: Int32Array;
    kind: Uint8Array;
    island: Int32Array;
    group: Int32Array;
  };
  /** One row per (island, core group): the cables of that bundle. */
  ribbons: { n: number; island: Int32Array; group: Int32Array; count: Int32Array };
  /** Up and down cables of each switch, CSR: `list[start[s]..start[s + 1])` are cable ids. */
  adj: { upStart: Int32Array; upList: Int32Array; dnStart: Int32Array; dnList: Int32Array };
  /** Core switches that no cable reaches. */
  unwiredCores: number[];
  notes: string[];
  index: FabricIndex;
  labelOf(sw: number): string;
  hostOf(node: number): string;
}

/** Display order of the spines of an island: by core switch, then spine index (fewer crossings). */
export function spineOrder(count: number, hasCore: boolean, coreWidth: number): number[] {
  const order = Array.from({ length: count }, (_, j) => j);
  if (hasCore && coreWidth > 1) order.sort((a, b) => (a % coreWidth) - (b % coreWidth) || a - b);
  return order;
}

/** Rows and columns of a leaf's node grid: column-major, at most `rowsMax` rows. */
export function leafGrid(n: number, rowsMax: number): { cols: number; rows: number } {
  const cols = Math.max(1, Math.ceil(n / rowsMax));
  return { cols, rows: Math.max(1, Math.ceil(n / cols)) };
}

/** World height around a leaf's node rows: the bar, the trunk, the frame and the block titles. */
const BLOCK_CHROME = 36;
/** The width over height a leaf's blocks aim for: a wide stage. */
const BLOCK_ASPECT = 2;

/**
 * Rows of the node grids of one leaf's blocks (`counts` nodes each): the arrangement, of 2 to 8
 * rows, whose width over height is nearest to a wide stage, so the map fills it.
 */
export function blockRows(counts: number[]): number {
  let best = ROWS_SMALL;
  let bestScore = Infinity;
  for (let r = 2; r <= 8; r++) {
    let cols = 0;
    let used = 1;
    for (const n of counts) {
      const g = leafGrid(n, r);
      cols += g.cols;
      used = Math.max(used, g.rows);
    }
    const w = cols * PITCH_X + (counts.length - 1) * BLOCK_GAP;
    const h = BLOCK_CHROME + used * PITCH_Y;
    const score = Math.abs(Math.log(w / h / BLOCK_ASPECT));
    if (score < bestScore - 1e-9) {
      bestScore = score;
      best = r;
    }
  }
  return best;
}

const EMPTY_KIND: FabricPhysicalKind = { name: "", level: 0 };

export function buildScene(fabric: Fabric, index: FabricIndex): Scene {
  const groups = index.groups;
  const kinds = index.physical?.kinds ?? [];
  const notes: string[] = [];
  const flat = fabric.layout_hint === "flat" && kinds.length === 0;

  // The kind of a group: the one the preset set on it, else a kind with no selector at its level.
  const kindIdxOf = (g: number): number => {
    const set = index.physical ? index.physical.kindOf[g] : -1;
    if (set !== undefined && set >= 0) return set;
    return kinds.findIndex((k) => !k.groups && k.level === groups[g].level);
  };
  const kindOf = (g: number): FabricPhysicalKind => {
    const k = kindIdxOf(g);
    return k >= 0 ? kinds[k] : EMPTY_KIND;
  };

  /** How a leaf reaches the switches of its island, or the bar standing for them. */
  const upFact = (leaf: number, island: number): LinkFact | null =>
    joinUp(index, leaf, "switches", groups[island].level) ??
    joinWithin(index, groups[island].level);

  const totalNodes = groups.reduce((s, g) => s + (g.level === 0 ? g.count : 0), 0);
  const small = totalNodes <= SMALL_NODES;
  const rowsMax = small ? ROWS_SMALL : ROWS_MAX;

  // ---- tiers: the single root is the core when it is a switch of its own; else its children are islands
  const roots = index.roots;
  const root = roots.length === 1 ? roots[0] : -1;
  const under = root >= 0 && groups[root].level > 0;
  const islandGroups = (under ? groups[root].children : roots)
    .slice()
    .sort((a, b) => groups[b].level - groups[a].level);
  const leavesOf = (g: number): number[] => (groups[g].level === 0 ? [g] : groups[g].children);

  // Three tiers and fewer read as before. A deeper or uneven tree nests: an island is a group of
  // leaves (or a leaf standing alone), everything above it a frame with its own switches.
  const isIsland = (g: number): boolean =>
    groups[g].level === 0 || groups[g].children.every((c) => groups[c].level === 0);
  const nested = !flat && islandGroups.some((g) => !isIsland(g) || groups[g].level > 1);
  const islandLevel = islandGroups.reduce((top, g) => Math.max(top, groups[g].level), 0);
  const across = islandGroups.length > 1 ? joinAcross(index, islandLevel) : null;
  // Above the islands: the mesh bar, real core switches, a joint, or nothing.
  const meshed = across !== null;
  const rootState = under && !flat ? switchState(index, root) : CONTAINER;
  const meshBar = meshed && across.pattern === "every";
  const joint = meshed ? !meshBar : rootState === NOT_SAID;
  const boxCore = !meshed && rootState === IS_SWITCH;
  const hasCore = meshBar || joint || boxCore;

  const leafState = (g: number) => switchState(index, g);
  // How many switches one leaf group stands for: several when a preset says so.
  const boxesOfLeaf = (g: number) => Math.max(1, kindOf(g).switches ?? 1);
  // A flat cluster whose preset describes its switch draws that one switch; without a description
  // there is none to draw.
  const leafSwitchWanted = islandGroups.some((g) =>
    leavesOf(g).some((l) => leafState(l) === IS_SWITCH),
  );
  const hardware = small ? hardwareClasses(index) : null;
  let grouped = false;

  const rootKind = root >= 0 ? kindOf(root) : EMPTY_KIND;
  const coreSwitches = boxCore ? Math.max(1, rootKind.switches ?? 1) : hasCore ? 1 : 0;
  const coreGroups = boxCore
    ? Math.max(1, Math.min(rootKind.switch_groups ?? 1, coreSwitches))
    : hasCore
      ? 1
      : 0;
  const coreWidth = hasCore ? Math.max(1, Math.floor(coreSwitches / coreGroups)) : 0;
  const coreCount = coreGroups * coreWidth;

  // ---- switches, in display order: the core, then per island its spines and leaves
  const swTier: number[] = [];
  const swIsland: number[] = [];
  const swGroup: number[] = [];
  const swIndex: number[] = [];
  const swKind: number[] = [];
  const swForm: number[] = [];
  const swLabel: Array<string | null> = [];
  const addSwitch = (
    tier: number,
    island: number,
    group: number,
    idx: number,
    kind: number,
    label: string | null,
    form = FORM_BOX,
  ) => {
    swTier.push(tier);
    swIsland.push(island);
    swGroup.push(group);
    swIndex.push(idx);
    swKind.push(kind);
    swForm.push(form);
    swLabel.push(label);
    return swTier.length - 1;
  };

  const coreIds = new Int32Array(coreCount);
  for (let g = 0; g < coreGroups; g++) {
    for (let c = 0; c < coreWidth; c++) {
      coreIds[g * coreWidth + c] = addSwitch(
        TIER_CORE,
        -1,
        g,
        c,
        boxCore ? kindIdxOf(root) : -1,
        boxCore ? `core ${g + 1}.${c + 1}` : "",
        boxCore ? FORM_BOX : meshBar ? FORM_MESH : FORM_BUS,
      );
    }
  }
  /** A row of real switch boxes, not one bar standing for a joint. */
  const isBoxes = (row: number[]) => row.length > 0 && swForm[row[0]] === FORM_BOX;
  const coreAt = (g: number, c: number) =>
    coreIds[g * coreWidth + (((c % coreWidth) + coreWidth) % coreWidth)];

  // The hosts of a leaf by hardware class, in display order, or null when they are all one class.
  const hostsOfLeaf = new Map<number, number[]>();
  const planBlocks = (
    lg: number,
    hw: HardwareClasses,
  ): Array<{ cls: number; hosts: number[] }> | null => {
    const byClass = new Map<number, number[]>();
    for (const [start, end] of groups[lg].ranges) {
      for (let h = start; h < end; h++) {
        const c = hw.classOfHost[h];
        const list = byClass.get(c);
        if (list) list.push(h);
        else byClass.set(c, [h]);
      }
    }
    if (byClass.size < 2) return null;
    return [...byClass.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([cls, hosts]) => ({ cls, hosts }));
  };

  const islands: SceneIsland[] = [];
  const leaves: SceneLeaf[] = [];
  let nodeCount = 0;
  const frames: SceneFrame[] = [];
  /** By island: the frame whose switches its links go up to, -1 for the top. */
  const upTo: number[] = [];
  const buildIsland = (gi: number) => {
    const idx = islands.length;
    const kind = kindIdxOf(gi);
    const short = groups[gi].level === 0;
    const island: SceneIsland = {
      index: idx,
      group: gi,
      id: groups[gi].id,
      kind,
      short,
      spines: [],
      bus: -1,
      exit: -1,
      leaves: [],
    };
    const bar = (label: string) => addSwitch(TIER_SPINE, idx, -1, 0, kind, label, FORM_BUS);
    const spineRow = (count: number) => {
      for (const j of spineOrder(count, boxCore, coreWidth)) {
        island.spines[j] = addSwitch(
          TIER_SPINE,
          idx,
          -1,
          j,
          kind,
          `${groups[gi].id} spine ${j + 1}`,
        );
      }
    };
    // Several switches in one leaf group stand in a row over its nodes, linked among themselves
    // through the bar below them.
    const many = short && leafState(gi) === IS_SWITCH && boxesOfLeaf(gi) > 1;
    const state = short ? CONTAINER : switchState(index, gi);
    if (many) spineRow(boxesOfLeaf(gi));
    if (state === IS_SWITCH) spineRow(Math.max(1, kindOf(gi).switches ?? 1));
    // Leaves that reach boxes they cannot name, or a joint, end on a bar.
    const known = !short && leavesOf(gi).some((l) => upFact(l, gi)?.pattern === "unknown");
    // A group that only holds switches still has links out of it, on whichever switch: a bar over
    // its leaves stands for that.
    const holds = meshBar && !short && state === CONTAINER;
    if (state === NOT_SAID || known || holds) island.bus = bar("");
    const dest = upTo[idx] ?? -1;
    if ((hasCore || dest >= 0) && !short && (state !== CONTAINER || holds)) {
      // Links that leave the island from nowhere known leave from its bar, over its switches.
      const boxes = dest >= 0 ? isBoxes(frames[dest].switches) : boxCore;
      island.exit = island.spines.length === 0 ? island.bus : boxes ? -1 : bar("");
    }
    for (const lg of leavesOf(gi)) {
      const lk = kindOf(lg);
      let grid = leafGrid(groups[lg].count, rowsMax);
      // A small cluster's leaf whose nodes differ in hardware: its hosts by class, one block each.
      const plan = hardware !== null ? planBlocks(lg, hardware) : null;
      const blocks: SceneBlock[] = [];
      if (plan !== null) {
        const rows = blockRows(plan.map((p) => p.hosts.length));
        let at = nodeCount;
        let col = 0;
        let maxRows = 1;
        plan.forEach((p, b) => {
          const g = leafGrid(p.hosts.length, rows);
          blocks.push({
            index: b,
            leaf: leaves.length,
            cls: p.cls,
            nodeStart: at,
            nodeEnd: at + p.hosts.length,
            colStart: col,
            cols: g.cols,
            rows: g.rows,
          });
          at += p.hosts.length;
          col += g.cols;
          maxRows = Math.max(maxRows, g.rows);
        });
        grid = { cols: col, rows: maxRows };
        grouped = true;
      }
      const leaf: SceneLeaf = {
        index: leaves.length,
        group: lg,
        id: groups[lg].id,
        island: idx,
        kind: kindIdxOf(lg),
        switchId: -1,
        nodeStart: nodeCount,
        nodeEnd: nodeCount + groups[lg].count,
        cols: grid.cols,
        rows: grid.rows,
        up: lk.up_links?.count ?? 0,
        blocks,
      };
      if (plan !== null)
        hostsOfLeaf.set(
          leaf.index,
          plan.flatMap((p) => p.hosts),
        );
      nodeCount += groups[lg].count;
      if (many) {
        leaf.switchId = bar(groups[lg].id);
        if (hasCore) island.exit = bar("");
      } else if (leafState(lg) === IS_SWITCH) {
        leaf.switchId = addSwitch(TIER_LEAF, idx, -1, 0, leaf.kind, groups[lg].id);
        if (short && (dest >= 0 || (hasCore && !boxCore))) island.exit = leaf.switchId;
      }
      leaves.push(leaf);
      island.leaves.push(leaf.index);
    }
    islands.push(island);
  };
  /** The switch row of a group above the islands: real boxes, one joint, or none. */
  const frameSwitches = (g: number, level: number): number[] => {
    const state = switchState(index, g);
    const kind = kindIdxOf(g);
    if (state === IS_SWITCH) {
      return Array.from({ length: Math.max(1, kindOf(g).switches ?? 1) }, (_, j) =>
        addSwitch(TIER_SPINE, -1, -1, j, kind, `${groups[g].id} switch ${j + 1}`),
      );
    }
    // A name in the scheduler's tree, or a group a mesh has to reach: a joint.
    if (state === NOT_SAID || (meshBar && level === 0)) {
      return [addSwitch(TIER_SPINE, -1, -1, 0, kind, "", FORM_BUS)];
    }
    return [];
  };
  const walk = (g: number, parent: number, depth: number, up: number): SceneFrame["items"][0] => {
    if (!nested || isIsland(g)) {
      upTo[islands.length] = up;
      buildIsland(g);
      return { island: islands.length - 1 };
    }
    const index_ = frames.length;
    const frame: SceneFrame = {
      index: index_,
      group: g,
      parent,
      depth,
      items: [],
      switches: frameSwitches(g, depth),
      up,
    };
    frames.push(frame);
    const own = frame.switches.length > 0 ? index_ : up;
    const kids = groups[g].children.slice().sort((a, b) => groups[b].level - groups[a].level);
    frame.items = kids.map((c) => walk(c, index_, depth + 1, own));
    return { frame: index_ };
  };
  for (const g of islandGroups) walk(g, -1, 0, -1);
  const nS = swTier.length;
  const hasMid = islands.some((i) => !i.short && (i.spines.length > 0 || i.bus >= 0));

  // ---- nodes: leaf by leaf, column-major in the leaf's grid
  const nodes = {
    n: nodeCount,
    leaf: new Int32Array(nodeCount),
    col: new Int32Array(nodeCount),
    row: new Int32Array(nodeCount),
    block: new Int32Array(nodeCount),
    host: new Int32Array(nodeCount),
  };
  for (const leaf of leaves) {
    const placed = hostsOfLeaf.get(leaf.index);
    if (placed !== undefined) {
      // Hardware blocks: column-major inside each block, columns counted across the leaf.
      for (const block of leaf.blocks) {
        for (let i = block.nodeStart; i < block.nodeEnd; i++) {
          const k = i - block.nodeStart;
          nodes.leaf[i] = leaf.index;
          nodes.col[i] = block.colStart + Math.floor(k / block.rows);
          nodes.row[i] = k % block.rows;
          nodes.block[i] = block.index;
          nodes.host[i] = placed[i - leaf.nodeStart];
        }
      }
      continue;
    }
    let i = leaf.nodeStart;
    for (const [start, end] of groups[leaf.group].ranges) {
      for (let h = start; h < end; h++, i++) {
        const k = i - leaf.nodeStart;
        nodes.leaf[i] = leaf.index;
        nodes.col[i] = Math.floor(k / leaf.rows);
        nodes.row[i] = k % leaf.rows;
        nodes.host[i] = h;
      }
    }
  }

  // ---- the wiring plan: [lower switch, upper switch, cables, kind, island, core group]
  const planLo: number[] = [];
  const planUp: number[] = [];
  const planCnt: number[] = [];
  const planKind: number[] = [];
  const planIsland: number[] = [];
  const planGroup: number[] = [];
  const planCounted: number[] = [];
  const planPartner: number[] = [];
  const plan = (
    lo: number,
    up: number,
    cnt: number,
    kind: number,
    island: number,
    group: number,
    counted: boolean,
    partner = -1,
  ) => {
    planLo.push(lo);
    planUp.push(up);
    planCnt.push(cnt);
    planKind.push(kind);
    planIsland.push(island);
    planGroup.push(group);
    planCounted.push(counted ? 1 : 0);
    planPartner.push(partner);
  };

  /** Cables up from a leaf standing alone to real core switches, spread over the core groups. */
  const leafToCore = (leaf: SceneLeaf, island: number) => {
    const fact = joinUp(index, leaf.group, "switches", groups[root].level);
    if (fact === null) return;
    const u = Math.max(coreGroups, fact.total || coreGroups);
    const m = Math.max(1, Math.floor(u / coreGroups));
    for (let g = 0; g < coreGroups; g++) {
      const to = coreAt(g, leaf.index);
      plan(leaf.switchId, to, m, CABLE_LEAF_CORE, island, g, fact.total !== null);
    }
  };

  /**
   * Cables from a unit below a frame up to the frame's switches: every box to every box when both
   * are known, else one from the unit's bar. Nothing is said about counts the join does not give.
   */
  const climb = (
    from: number[],
    exit: number,
    frame: SceneFrame,
    group: number,
    island: number,
    kind: number,
  ) => {
    const to = frame.switches;
    if (isBoxes(to) && from.length > 0) {
      const fact = joinUp(index, group, "switches", groups[frame.group].level);
      if (fact === null) return;
      const each = fact.total === null ? 0 : Math.floor(fact.total / from.length / to.length);
      for (const s of from) {
        for (const t of to) plan(s, t, Math.max(1, each), kind, island, -1, each > 0);
      }
    } else if (exit >= 0) {
      for (const t of isBoxes(to) ? to : to.slice(0, 1)) plan(exit, t, 1, kind, island, -1, false);
    }
  };

  for (const island of islands) {
    const spines = island.spines.filter((s) => s !== undefined);
    const level = groups[island.group].level;
    for (const li of island.leaves) {
      const leaf = leaves[li];
      if (leaf.switchId < 0 || island.short) continue;
      const fact = upFact(leaf.group, island.group);
      // No join up to a group that is only a container: its leaves still reach the bar.
      const onBar = fact === null && meshBar && switchState(index, island.group) === CONTAINER;
      if (fact === null && !onBar) continue;
      if (fact !== null && spines.length > 0 && fact.pattern !== "unknown") {
        const said = fact.links ?? (fact.total === null ? null : fact.total / spines.length);
        const k = Math.max(1, Math.round(said ?? 1));
        for (const sp of spines) {
          plan(leaf.switchId, sp, k, CABLE_LEAF_SPINE, island.index, -1, said !== null);
        }
      } else if (island.bus >= 0) {
        plan(leaf.switchId, island.bus, 1, CABLE_LEAF_SPINE, island.index, -1, false);
      }
    }
    const dest = upTo[island.index] ?? -1;
    if (dest >= 0) {
      const boxes = island.short ? [] : spines;
      const exit = island.exit >= 0 ? island.exit : island.bus;
      const kind = island.short ? CABLE_LEAF_CORE : CABLE_SPINE_CORE;
      climb(boxes, exit, frames[dest], island.group, island.index, kind);
      continue;
    }
    if (!hasCore) continue;
    if (island.short) {
      const leaf = leaves[island.leaves[0]];
      if (boxCore && leaf.switchId >= 0) leafToCore(leaf, island.index);
    }
    const from = island.exit;
    const kind = island.short ? CABLE_LEAF_CORE : CABLE_SPINE_CORE;
    if (meshBar) {
      if (from < 0) continue;
      const links = across!.links;
      if (links === null) plan(from, coreIds[0], 1, kind, island.index, 0, false);
      else {
        for (const other of islands) {
          if (other === island) continue;
          plan(from, coreIds[0], 1, kind, island.index, 0, true, other.index);
        }
      }
      continue;
    }
    if (joint) {
      if (from >= 0) plan(from, coreIds[0], 1, kind, island.index, 0, false);
      continue;
    }
    if (island.short || level === 0) continue;
    const fact = joinUp(index, island.group, "switches", groups[root].level);
    if (fact === null) continue;
    if (spines.length === 0) {
      for (let g = 0; g < coreGroups && from >= 0; g++) {
        plan(from, coreAt(g, island.index), 1, CABLE_SPINE_CORE, island.index, g, false);
      }
      continue;
    }
    const total = fact.total || spines.length;
    const u = Math.max(1, Math.round(total / spines.length));
    const m = Math.max(1, Math.floor(u / coreGroups));
    const groupsReached = u >= coreGroups ? coreGroups : u;
    const counted = fact.total !== null;
    spines.forEach((sp, j) => {
      for (let gi = 0; gi < groupsReached; gi++) {
        const g = u >= coreGroups ? gi : (gi + j) % coreGroups;
        const extra = u >= coreGroups && gi < u - m * coreGroups ? 1 : 0;
        plan(sp, coreAt(g, j), m, CABLE_SPINE_CORE, island.index, g, counted);
        // A leftover link shifts to the next core switch of the group (the same one when it is alone).
        if (extra) {
          if (coreWidth > 1)
            plan(sp, coreAt(g, j + 1), 1, CABLE_SPINE_CORE, island.index, g, counted);
          else planCnt[planCnt.length - 1] += 1;
        }
      }
    });
  }

  // ---- the frames' own links, up to the frame over them or to the top
  for (const frame of frames) {
    if (frame.switches.length === 0) continue;
    const boxes = isBoxes(frame.switches) ? frame.switches : [];
    const exit = boxes.length > 0 ? -1 : frame.switches[0];
    if (frame.up >= 0) {
      climb(boxes, exit, frames[frame.up], frame.group, -1, CABLE_SPINE_CORE);
    } else if (boxCore) {
      for (const s of frame.switches) {
        for (let g = 0; g < coreGroups; g++) {
          plan(s, coreAt(g, swIndex[s]), 1, CABLE_SPINE_CORE, -1, g, false);
        }
      }
    } else if (hasCore) {
      plan(frame.switches[0], coreIds[0], 1, CABLE_SPINE_CORE, -1, 0, false);
    }
  }

  // ---- port counts and slot allocation, left to right in display order
  const up = new Int32Array(nS);
  const dn = new Int32Array(nS);
  for (let p = 0; p < planLo.length; p++) {
    up[planLo[p]] += planCnt[p];
    dn[planUp[p]] += planCnt[p];
  }
  for (const leaf of leaves)
    if (leaf.switchId >= 0) dn[leaf.switchId] += leaf.nodeEnd - leaf.nodeStart;

  const planIds = Array.from({ length: planLo.length }, (_, p) => p);
  const upStart = new Int32Array(planLo.length);
  const dnStart = new Int32Array(planLo.length);
  const upUsed = new Int32Array(nS);
  const dnUsed = new Int32Array(nS);
  // Switch ids follow the display order, so an id is a position.
  planIds.sort((x, y) => planLo[x] - planLo[y] || planUp[x] - planUp[y] || x - y);
  for (const p of planIds) {
    upStart[p] = upUsed[planLo[p]];
    upUsed[planLo[p]] += planCnt[p];
  }
  planIds.sort((x, y) => planUp[x] - planUp[y] || planLo[x] - planLo[y] || x - y);
  for (const p of planIds) {
    dnStart[p] = dnUsed[planUp[p]];
    dnUsed[planUp[p]] += planCnt[p];
  }

  let cableCount = 0;
  for (const c of planCnt) cableCount += c;
  const cables = {
    n: cableCount,
    a: new Int32Array(cableCount),
    b: new Int32Array(cableCount),
    kind: new Uint8Array(cableCount),
    slotA: new Int32Array(cableCount),
    slotB: new Int32Array(cableCount),
    derived: new Uint8Array(cableCount),
    counted: new Uint8Array(cableCount),
    partner: new Int32Array(cableCount),
    pair: new Int32Array(cableCount),
    island: new Int32Array(cableCount),
    group: new Int32Array(cableCount),
  };
  const pairs = {
    n: planLo.length,
    a: Int32Array.from(planLo),
    b: Int32Array.from(planUp),
    count: Int32Array.from(planCnt),
    kind: Uint8Array.from(planKind),
    island: Int32Array.from(planIsland),
    group: Int32Array.from(planGroup),
  };
  let c = 0;
  for (let p = 0; p < planLo.length; p++) {
    for (let i = 0; i < planCnt[p]; i++, c++) {
      cables.a[c] = planLo[p];
      cables.b[c] = planUp[p];
      cables.kind[c] = planKind[p];
      cables.slotA[c] = upStart[p] + i;
      cables.slotB[c] = dnStart[p] + i;
      // The preset gives only the total uplinks of a kind: every switch cable is derived.
      cables.derived[c] = 1;
      cables.counted[c] = planCounted[p];
      cables.partner[c] = planPartner[p];
      cables.pair[c] = p;
      cables.island[c] = planIsland[p];
      cables.group[c] = planGroup[p];
    }
  }

  // ---- node cables: one per node of a leaf that has a switch
  const cabled = leaves.map((l) => l.switchId >= 0 && joinUp(index, l.group, "nodes", 0) !== null);
  let nodeCableCount = 0;
  for (const leaf of leaves)
    if (cabled[leaf.index]) nodeCableCount += leaf.nodeEnd - leaf.nodeStart;
  const nodeCables = {
    n: nodeCableCount,
    sw: new Int32Array(nodeCableCount),
    node: new Int32Array(nodeCableCount),
    slot: new Int32Array(nodeCableCount),
    derived: new Uint8Array(nodeCableCount),
  };
  let nc = 0;
  for (const leaf of leaves) {
    if (!cabled[leaf.index]) continue;
    // One drawn cable per node is documented only when the kind says one link per node.
    const documented = kinds[leaf.kind]?.node_links?.count === 1;
    for (let n = leaf.nodeStart; n < leaf.nodeEnd; n++, nc++) {
      nodeCables.sw[nc] = leaf.switchId;
      nodeCables.node[nc] = n;
      nodeCables.slot[nc] = n - leaf.nodeStart;
      nodeCables.derived[nc] = documented ? 0 : 1;
    }
  }

  // ---- ribbons: the cables of each (island, core group) bundle
  const bundle = new Map<number, number>();
  for (let p = 0; p < planLo.length; p++) {
    // A frame's own links to the top belong to no island.
    if (planGroup[p] < 0 || planIsland[p] < 0) continue;
    const key = planIsland[p] * Math.max(1, coreGroups) + planGroup[p];
    bundle.set(key, (bundle.get(key) ?? 0) + planCnt[p]);
  }
  const ribbons = {
    n: bundle.size,
    island: new Int32Array(bundle.size),
    group: new Int32Array(bundle.size),
    count: new Int32Array(bundle.size),
  };
  let r = 0;
  for (const [key, count] of bundle) {
    ribbons.island[r] = Math.floor(key / coreGroups);
    ribbons.group[r] = key % coreGroups;
    ribbons.count[r] = count;
    r += 1;
  }

  // ---- adjacency (CSR)
  const adjUpStart = new Int32Array(nS + 1);
  const adjDnStart = new Int32Array(nS + 1);
  for (let k = 0; k < cableCount; k++) {
    adjUpStart[cables.a[k] + 1] += 1;
    adjDnStart[cables.b[k] + 1] += 1;
  }
  for (let s = 0; s < nS; s++) {
    adjUpStart[s + 1] += adjUpStart[s];
    adjDnStart[s + 1] += adjDnStart[s];
  }
  const upList = new Int32Array(cableCount);
  const dnList = new Int32Array(cableCount);
  const fillUp = adjUpStart.slice();
  const fillDn = adjDnStart.slice();
  for (let k = 0; k < cableCount; k++) {
    upList[fillUp[cables.a[k]]++] = k;
    dnList[fillDn[cables.b[k]]++] = k;
  }

  // ---- core switches no cable reaches
  const unwiredCores: number[] = [];
  for (const id of boxCore ? coreIds : []) {
    if (dn[id] === 0) {
      unwiredCores.push(id);
      notes.push(`${swLabel[id]}: core switch with no link`);
    }
  }

  return {
    kind: fabric.layout_hint,
    flat,
    small,
    hasCore,
    mesh: meshBar
      ? {
          level: islandLevel,
          links: across.links,
          gbps: across.gbps,
          total:
            across.links === null
              ? null
              : (across.links * islands.length * (islands.length - 1)) / 2,
        }
      : null,
    hasMid,
    hasLeafSwitch: leafSwitchWanted,
    supported: true,
    frames,
    grouped,
    hardware: grouped ? hardware : null,
    coreGroups,
    coreWidth,
    coreIds,
    islands,
    leaves,
    switches: {
      n: nS,
      tier: Uint8Array.from(swTier),
      island: Int32Array.from(swIsland),
      group: Int32Array.from(swGroup),
      index: Int32Array.from(swIndex),
      kind: Int16Array.from(swKind),
      form: Uint8Array.from(swForm),
      up,
      dn,
    },
    nodes,
    nodeCables,
    cables,
    pairs,
    ribbons,
    adj: { upStart: adjUpStart, upList, dnStart: adjDnStart, dnList },
    unwiredCores,
    notes,
    index,
    labelOf: (sw) => swLabel[sw] ?? "",
    hostOf: (node) => index.hosts[nodes.host[node]] ?? "",
  };
}

/**
 * How many links a switch has up or down, or null when some of them are only known to exist: then
 * no number may be shown.
 */
export function countedLinks(scene: Scene, sw: number, side: "up" | "dn"): number | null {
  const { adj, cables } = scene;
  const [start, list] = side === "up" ? [adj.upStart, adj.upList] : [adj.dnStart, adj.dnList];
  for (let j = start[sw]; j < start[sw + 1]; j++) if (!cables.counted[list[j]]) return null;
  return start[sw + 1] - start[sw];
}

/** The core band is real switches: not the mesh bar, not a joint. */
export const hasBoxCore = (scene: Scene): boolean =>
  scene.hasCore && scene.switches.form[scene.coreIds[0]] === FORM_BOX;
