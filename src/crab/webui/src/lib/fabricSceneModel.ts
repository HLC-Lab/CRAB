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

import type { Fabric, FabricPhysicalKind } from "@/api/types";
import type { FabricIndex } from "@/lib/fabricIndex";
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

export interface Scene {
  /** The fabric's layout hint: `tree`, `flat`, `dragonfly`, `torus`... */
  kind: string;
  flat: boolean;
  small: boolean;
  /** A top tier above the islands (a core band). */
  hasCore: boolean;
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

  const totalNodes = groups.reduce((s, g) => s + (g.level === 0 ? g.count : 0), 0);
  const small = totalNodes <= SMALL_NODES;
  const rowsMax = small ? ROWS_SMALL : ROWS_MAX;

  // ---- tiers: the single root is the core when it is a switch of its own; else its children are islands
  const roots = index.roots;
  const root = roots.length === 1 ? roots[0] : -1;
  const hasCore = root >= 0 && groups[root].level > 0 && !flat;
  const islandGroups = (root >= 0 && groups[root].level > 0 ? groups[root].children : roots)
    .slice()
    .sort((a, b) => groups[b].level - groups[a].level);
  const leavesOf = (g: number): number[] => (groups[g].level === 0 ? [g] : groups[g].children);

  let supported = true;
  for (const g of islandGroups) {
    if (groups[g].level > 1 || leavesOf(g).some((l) => groups[l].level !== 0)) {
      supported = false;
      notes.push(`${groups[g].id}: the tree is deeper than core, islands and leaves`);
      break;
    }
  }
  const hasMid = islandGroups.some((g) => groups[g].level > 0);
  // A flat cluster whose preset describes its switch (links to the nodes, or a switch count) draws
  // that one switch; without the description it stays without one.
  const leafSwitchWanted =
    !flat &&
    (hasCore ||
      hasMid ||
      groups.some(
        (g, i) =>
          g.level === 0 &&
          (g.parent !== -1 ||
            kindOf(i).up_links != null ||
            kindOf(i).node_links != null ||
            kindOf(i).switches != null),
      ));
  const hardware = small ? hardwareClasses(index) : null;
  let grouped = false;

  const rootKind = root >= 0 ? kindOf(root) : EMPTY_KIND;
  const coreSwitches = hasCore ? Math.max(1, rootKind.switches ?? 1) : 0;
  const coreGroups = hasCore ? Math.max(1, Math.min(rootKind.switch_groups ?? 1, coreSwitches)) : 0;
  const coreWidth = hasCore ? Math.max(1, Math.floor(coreSwitches / coreGroups)) : 0;
  const coreCount = coreGroups * coreWidth;

  // ---- switches, in display order: the core, then per island its spines and leaves
  const swTier: number[] = [];
  const swIsland: number[] = [];
  const swGroup: number[] = [];
  const swIndex: number[] = [];
  const swKind: number[] = [];
  const swLabel: Array<string | null> = [];
  const addSwitch = (
    tier: number,
    island: number,
    group: number,
    idx: number,
    kind: number,
    label: string | null,
  ) => {
    swTier.push(tier);
    swIsland.push(island);
    swGroup.push(group);
    swIndex.push(idx);
    swKind.push(kind);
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
        kindIdxOf(root),
        `core ${g + 1}.${c + 1}`,
      );
    }
  }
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
  islandGroups.forEach((gi, idx) => {
    const kind = kindIdxOf(gi);
    const short = groups[gi].level === 0;
    const island: SceneIsland = {
      index: idx,
      group: gi,
      id: groups[gi].id,
      kind,
      short,
      spines: [],
      leaves: [],
    };
    if (!short) {
      const ns = Math.max(1, kindOf(gi).switches ?? 1);
      const order = spineOrder(ns, hasCore, coreWidth);
      for (const j of order) {
        island.spines[j] = addSwitch(
          TIER_SPINE,
          idx,
          -1,
          j,
          kind,
          `${groups[gi].id} spine ${j + 1}`,
        );
      }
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
      if (leafSwitchWanted)
        leaf.switchId = addSwitch(TIER_LEAF, idx, -1, 0, leaf.kind, groups[lg].id);
      leaves.push(leaf);
      island.leaves.push(leaf.index);
    }
    islands.push(island);
  });
  const nS = swTier.length;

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
  const plan = (
    lo: number,
    up: number,
    cnt: number,
    kind: number,
    island: number,
    group: number,
  ) => {
    planLo.push(lo);
    planUp.push(up);
    planCnt.push(cnt);
    planKind.push(kind);
    planIsland.push(island);
    planGroup.push(group);
  };

  for (const island of islands) {
    const spines = island.spines;
    for (const li of island.leaves) {
      const leaf = leaves[li];
      if (leaf.switchId < 0) continue;
      if (spines.length > 0) {
        const k = Math.max(1, Math.round((leaf.up || spines.length) / spines.length));
        for (const sp of spines) plan(leaf.switchId, sp, k, CABLE_LEAF_SPINE, island.index, -1);
      } else if (hasCore) {
        const u = Math.max(coreGroups, leaf.up || coreGroups);
        const m = Math.max(1, Math.floor(u / coreGroups));
        for (let g = 0; g < coreGroups; g++) {
          plan(leaf.switchId, coreAt(g, leaf.index), m, CABLE_LEAF_CORE, island.index, g);
        }
      }
    }
    if (spines.length === 0 || !hasCore) continue;
    const total = kindOf(island.group).up_links?.count || spines.length;
    const u = Math.max(1, Math.round(total / spines.length));
    const m = Math.max(1, Math.floor(u / coreGroups));
    const groupsReached = u >= coreGroups ? coreGroups : u;
    spines.forEach((sp, j) => {
      for (let gi = 0; gi < groupsReached; gi++) {
        const g = u >= coreGroups ? gi : (gi + j) % coreGroups;
        const extra = u >= coreGroups && gi < u - m * coreGroups ? 1 : 0;
        plan(sp, coreAt(g, j), m, CABLE_SPINE_CORE, island.index, g);
        // A leftover link shifts to the next core switch of the group (the same one when it is alone).
        if (extra) {
          if (coreWidth > 1) plan(sp, coreAt(g, j + 1), 1, CABLE_SPINE_CORE, island.index, g);
          else planCnt[planCnt.length - 1] += 1;
        }
      }
    });
  }

  // ---- port counts and slot allocation, left to right in display order
  const up = new Int32Array(nS);
  const dn = new Int32Array(nS);
  for (let p = 0; p < planLo.length; p++) {
    up[planLo[p]] += planCnt[p];
    dn[planUp[p]] += planCnt[p];
  }
  for (const leaf of leaves)
    if (leaf.switchId >= 0) dn[leaf.switchId] = leaf.nodeEnd - leaf.nodeStart;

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
      cables.pair[c] = p;
      cables.island[c] = planIsland[p];
      cables.group[c] = planGroup[p];
    }
  }

  // ---- node cables: one per node of a leaf that has a switch
  let nodeCableCount = 0;
  for (const leaf of leaves)
    if (leaf.switchId >= 0) nodeCableCount += leaf.nodeEnd - leaf.nodeStart;
  const nodeCables = {
    n: nodeCableCount,
    sw: new Int32Array(nodeCableCount),
    node: new Int32Array(nodeCableCount),
    slot: new Int32Array(nodeCableCount),
    derived: new Uint8Array(nodeCableCount),
  };
  let nc = 0;
  for (const leaf of leaves) {
    if (leaf.switchId < 0) continue;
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
    if (planGroup[p] < 0) continue;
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
  for (const id of coreIds) {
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
    hasMid,
    hasLeafSwitch: leafSwitchWanted,
    supported,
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
