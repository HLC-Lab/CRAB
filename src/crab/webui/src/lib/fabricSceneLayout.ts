// The `tiers` layout of the scene: the core band on top (one box per switch group), the spines of
// each island under it, the leaf switches at the bottom with their node tiles under them. World
// units: tile 16 x 10, pitch 22 x 13. One world for every zoom level. Pure: no canvas.
//
// The strategy sits behind a seam: `LAYOUTS` maps a topology kind to a function `(scene) -> layout`.
// Only the tree (and a flat cluster, which is a tree of one level) is built here; for any other kind
// `layoutFor` answers null and the caller keeps the existing map.

import { gutterX, type Route } from "@/lib/fabricSceneLink";
import type { Scene } from "@/lib/fabricSceneModel";

/** A tile is never fitted wider than this many css px (the controller and the zoom path share it). */
export const FIT_TILE_PX = 150;

export const TILE_W = 16;
export const TILE_H = 10;
export const PITCH_X = 22;
export const PITCH_Y = 13;
/** The cable lane left of a tile column. */
export const GUTTER = 3;
export const SWITCH_H = 4.5;
/** A spine is drawn as a bar at least this wide, so it reads as a glyph at any island width. */
export const SPINE_MIN_W = 6;

/** Gap between the hardware blocks of one leaf, and room above the tiles for the trunk and the bus. */
export const BLOCK_GAP = 7;
export const BLOCK_TOP = 8;
/** World room under the blocks that their screen-space titles take up. */
const BLOCK_LABEL_ROOM = 12;
/** A tile is fitted at most this wide when the map is hardware blocks (cards need room, not blow-up). */
export const FIT_TILE_PX_GROUPED = 92;

const LEAF_GAP = 10;
const ISLAND_PAD = 14;
const ISLAND_GAP = 64;
const CORE_BOX_GAP = 40;
const CORE_BOX_PAD = 8;
/** Room a spine glyph gets at least on its island: the glyph (min 6) plus a gap. */
const SPINE_PITCH_MIN = SPINE_MIN_W + 2;
const FRAME_TOP_PAD = 16;
const FRAME_BOTTOM_PAD = 18;
const LEAF_TO_TILES = 10;

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface SceneFrame {
  island: number;
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
}

export interface SceneCoreBox {
  group: number;
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
}

/**
 * One hardware block of a leaf: its frame, the trunk that comes down from the leaf bar to the bus
 * (`busX1..busX2` at `busY`), from which a lane runs down each column of tiles.
 */
export interface SceneBlockBox {
  leaf: number;
  block: number;
  x: number;
  y: number;
  w: number;
  h: number;
  trunkX: number;
  trunkY1: number;
  trunkY2: number;
  busX1: number;
  busX2: number;
  busY: number;
}

export interface SceneRibbon {
  island: number;
  group: number;
  count: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  route: Route | null;
}

export interface SceneLayout {
  kind: "tiers";
  bounds: Rect;
  /** Switch glyphs: top-left corner, size. */
  sw: { x: Float32Array; y: Float32Array; w: Float32Array; h: Float32Array };
  /** Node tiles: top-left corner (size `TILE_W` x `TILE_H`). */
  nodes: { x: Float32Array; y: Float32Array };
  /** Switch cables: the lower end's port slot (`x1, y1`) and the upper end's (`x2, y2`). */
  cables: { x1: Float32Array; y1: Float32Array; x2: Float32Array; y2: Float32Array };
  /** Per cable, the gutter it takes past the rows above its own; null for a plain curve. */
  cableRoute: (Route | null)[];
  /**
   * Node cables: the port slot on the leaf switch (`sx, sy`), the lane x down the node's column
   * (`gx`) and the anchor on the tile's left edge (`tx, ty`).
   */
  nodeWires: {
    sx: Float32Array;
    sy: Float32Array;
    gx: Float32Array;
    tx: Float32Array;
    ty: Float32Array;
  };
  /** Island frames: only when there is a core band or more than one island. */
  frames: SceneFrame[];
  coreBoxes: SceneCoreBox[];
  /** Hardware blocks of small clusters, leaf by leaf; empty for a plain map. */
  blocks: SceneBlockBox[];
  ribbons: SceneRibbon[];
  metrics: { width: number; gapTop: number; rowStep: number; fitTilePx: number };
}

export type LayoutFn = (scene: Scene) => SceneLayout;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

interface IslandPlan {
  index: number;
  width: number;
  leafWidths: number[];
  /** Vertical room between the spine row and the leaf row. */
  gapMid: number;
  rowsMax: number;
}

export function layoutTiers(scene: Scene): SceneLayout {
  const { islands, leaves, switches, hasCore, coreGroups, coreWidth } = scene;
  const nS = switches.n;
  const sx = new Float32Array(nS);
  const sy = new Float32Array(nS);
  const sw = new Float32Array(nS);
  const sh = new Float32Array(nS).fill(SWITCH_H);

  // ---- island widths: leaves in a row, and room for every spine glyph
  const plans: IslandPlan[] = islands.map((island) => {
    const leafWidths = island.leaves.map((li) => {
      const leaf = leaves[li];
      const count = leaf.nodeEnd - leaf.nodeStart;
      const nodes = leaf.cols * PITCH_X + Math.max(0, leaf.blocks.length - 1) * BLOCK_GAP;
      return Math.max(nodes, 0.6 * Math.max(leaf.up, count) * (count > 40 ? 0.5 : 1));
    });
    let width = leafWidths.reduce((s, w) => s + w + LEAF_GAP, -LEAF_GAP) + 2 * ISLAND_PAD;
    if (island.spines.length > 0)
      width = Math.max(width, island.spines.length * SPINE_PITCH_MIN + 2 * ISLAND_PAD);
    let rowsMax = 1;
    for (const li of island.leaves) rowsMax = Math.max(rowsMax, leaves[li].rows);
    return {
      index: island.index,
      width: Math.max(width, 2 * ISLAND_PAD),
      leafWidths,
      gapMid: 0,
      rowsMax,
    };
  });

  // Several islands of one level sit side by side, wrapped into rows after 14.
  const ni = plans.length;
  const perRow = ni <= 14 ? Math.max(ni, 1) : Math.ceil(Math.sqrt(ni * 2.4));
  const rowCount = Math.max(1, Math.ceil(ni / perRow));
  const rowWidth: number[] = [];
  for (let r = 0; r < rowCount; r++) {
    rowWidth.push(
      plans
        .slice(r * perRow, (r + 1) * perRow)
        .reduce((s, p) => s + p.width + ISLAND_GAP, -ISLAND_GAP),
    );
  }
  let width = Math.max(...rowWidth, 40);
  if (hasCore) {
    // Every core switch gets room for a glyph of at least the minimum width.
    const boxMin = 2 * CORE_BOX_PAD + coreWidth * SPINE_PITCH_MIN;
    width = Math.max(width, coreGroups * boxMin + CORE_BOX_GAP * (coreGroups - 1));
  }

  // ---- vertical: core, spines (the gap scales with the island's width), leaves, tiles
  const hasMid = scene.hasMid;
  const gapTop = hasCore ? clamp(0.13 * width, 80, 900) : 0;
  let widestGap = 0;
  for (const p of plans) {
    if (islands[p.index].spines.length === 0) continue;
    p.gapMid = clamp(0.09 * p.width, 40, 560);
    widestGap = Math.max(widestGap, p.gapMid);
  }
  const yCore = 0;
  const yMid0 = hasCore ? yCore + SWITCH_H + gapTop : 0;
  const yLeaf0 = hasMid ? yMid0 + SWITCH_H + widestGap : yMid0;
  const yNodes0 = scene.hasLeafSwitch ? yLeaf0 + SWITCH_H + LEAF_TO_TILES : yLeaf0;
  // Hardware blocks start their tiles lower: the trunk comes down to a bus above the first row.
  const yTiles0 = scene.grouped ? yNodes0 + BLOCK_TOP : yNodes0;
  const rowsMaxAll = Math.max(1, ...plans.map((p) => p.rowsMax));
  const rowH = yTiles0 - yMid0 + rowsMaxAll * PITCH_Y + 6 + 40;
  const rowStep = rowH + (hasCore ? clamp(0.04 * width, 60, 240) : 0);

  // ---- the core band
  const coreBoxes: SceneCoreBox[] = [];
  const coreBoxAt: Array<{ x: number; y: number; w: number; h: number }> = [];
  if (hasCore) {
    const boxW = (width - CORE_BOX_GAP * (coreGroups - 1)) / coreGroups;
    const pitch = (boxW - 2 * CORE_BOX_PAD) / coreWidth;
    for (let g = 0; g < coreGroups; g++) {
      const bx = g * (boxW + CORE_BOX_GAP);
      const box = { x: bx, y: yCore - 12, w: boxW, h: SWITCH_H + 24 };
      coreBoxAt.push(box);
      if (coreGroups > 1 || coreWidth > 1) {
        coreBoxes.push({
          group: g,
          ...box,
          label: coreGroups > 1 ? `core group ${g + 1}` : "core",
        });
      }
      for (let c = 0; c < coreWidth; c++) {
        const id = scene.coreIds[g * coreWidth + c];
        // A lone top switch spans the whole row: every link ends on a port of its own.
        const lone = coreGroups === 1 && coreWidth === 1;
        const gw = lone ? pitch : clamp(pitch * 0.78, SPINE_MIN_W, 150);
        sx[id] = bx + CORE_BOX_PAD + c * pitch + (pitch - gw) / 2;
        sy[id] = yCore;
        sw[id] = gw;
      }
    }
  }

  // ---- islands: spines, leaves, tiles
  const nodeX = new Float32Array(scene.nodes.n);
  const nodeY = new Float32Array(scene.nodes.n);
  const islandRect: Array<{ x: number; y: number; w: number; h: number }> = new Array(ni);
  const leafBx = new Float32Array(leaves.length);
  const wires = {
    sx: new Float32Array(scene.nodeCables.n),
    sy: new Float32Array(scene.nodeCables.n),
    gx: new Float32Array(scene.nodeCables.n),
    tx: new Float32Array(scene.nodeCables.n),
    ty: new Float32Array(scene.nodeCables.n),
  };
  const nodeCableOf = new Int32Array(scene.nodes.n).fill(-1);
  for (let k = 0; k < scene.nodeCables.n; k++) nodeCableOf[scene.nodeCables.node[k]] = k;
  const blockBoxes: SceneBlockBox[] = [];
  /** Where the lane of a node's column sits and where it starts (the bus of a block, or the bar). */
  const laneX = (n: number) => {
    const leaf = scene.nodes.leaf[n];
    return (
      leafBx[leaf] +
      scene.nodes.col[n] * PITCH_X +
      scene.nodes.block[n] * BLOCK_GAP +
      GUTTER / 2 +
      1
    );
  };

  for (let r = 0; r < rowCount; r++) {
    const row = plans.slice(r * perRow, (r + 1) * perRow);
    let x = (width - rowWidth[r]) / 2;
    const y0 = r * rowStep;
    for (const p of row) {
      const island = islands[p.index];
      const ns = island.spines.length;
      // Spines in display order, left to right: by core switch, then spine index.
      if (ns > 0) {
        const ids = island.spines.slice().sort((a, b) => a - b);
        const pitch = (p.width - 2 * ISLAND_PAD) / ns;
        const base = clamp(pitch * 0.82, SPINE_MIN_W, 150);
        // A spine with many ports is drawn wider, up to its share of the island.
        const ports = 0.5 * (switches.dn[ids[0]] + switches.up[ids[0]]);
        const gw = Math.max(base, Math.min(pitch * 0.95, ports));
        const ySpine = y0 + yLeaf0 - SWITCH_H - p.gapMid;
        ids.forEach((id, pos) => {
          sx[id] = x + ISLAND_PAD + pos * pitch + (pitch - gw) / 2;
          sy[id] = ySpine;
          sw[id] = gw;
        });
      }
      // Leaves.
      let lx = x + ISLAND_PAD;
      island.leaves.forEach((li, k) => {
        const leaf = leaves[li];
        const lw = p.leafWidths[k];
        if (leaf.switchId >= 0) {
          sx[leaf.switchId] = lx;
          sy[leaf.switchId] = y0 + yLeaf0;
          sw[leaf.switchId] = lw;
        }
        const content = leaf.cols * PITCH_X + Math.max(0, leaf.blocks.length - 1) * BLOCK_GAP;
        const bx = lx + (lw - content) / 2;
        leafBx[li] = bx;
        const by = y0 + yTiles0;
        for (let n = leaf.nodeStart; n < leaf.nodeEnd; n++) {
          const col = scene.nodes.col[n];
          nodeX[n] = bx + col * PITCH_X + scene.nodes.block[n] * BLOCK_GAP + GUTTER + 3;
          nodeY[n] = by + scene.nodes.row[n] * PITCH_Y;
        }
        // Hardware blocks: one frame each, as tall as its own rows, a bus above the tiles
        // and a trunk from the leaf bar down to the middle of the bus.
        for (const block of leaf.blocks) {
          const x0 = bx + block.colStart * PITCH_X + block.index * BLOCK_GAP;
          const frameTop = y0 + yNodes0 + 0.5;
          const busY = y0 + yNodes0 + 3.5;
          const laneFirst = x0 + GUTTER / 2 + 1;
          const laneLast = laneFirst + (block.cols - 1) * PITCH_X;
          blockBoxes.push({
            leaf: li,
            block: block.index,
            x: x0 - 0.5,
            y: frameTop,
            w: block.cols * PITCH_X + 1.5,
            h: by + (block.rows - 1) * PITCH_Y + TILE_H + 2 - frameTop,
            trunkX: (laneFirst + laneLast) / 2,
            trunkY1: y0 + yLeaf0 + SWITCH_H,
            trunkY2: busY,
            busX1: laneFirst,
            busX2: laneLast,
            busY,
          });
        }
        lx += lw + LEAF_GAP;
      });
      // The frame holds the spines and the node grid and no more: its height follows its content.
      const top = ns > 0 ? y0 + yLeaf0 - SWITCH_H - p.gapMid - FRAME_TOP_PAD : y0 + yLeaf0 - 20;
      const bottom = y0 + yNodes0 + p.rowsMax * PITCH_Y + FRAME_BOTTOM_PAD;
      islandRect[p.index] = { x, y: top, w: p.width, h: bottom - top };
      x += p.width + ISLAND_GAP;
    }
  }

  // ---- routes: the uplinks of a lower row drop through a gutter of the rows above
  const route: (Route | null)[] = new Array(ni).fill(null);
  if (hasCore) {
    const rows = Array.from({ length: rowCount }, (_, r) =>
      plans.slice(r * perRow, (r + 1) * perRow).map((p) => p.index),
    );
    const top = (r: number) => Math.min(...rows[r].map((i) => islandRect[i].y));
    const blocked: [number, number][] = [];
    for (let r = 1; r < rowCount; r++) {
      const above = rows[r - 1].map((i) => islandRect[i]);
      for (const c of above) blocked.push([c.x - 2, c.x + c.w + 2]);
      const low = Math.max(...above.map((c) => c.y + c.h));
      const gap = (low + top(r)) / 2;
      rows[r].forEach((i, k) => {
        const rect = islandRect[i];
        const x = gutterX(blocked, rect.x + rect.w / 2, k, rows[r].length, ISLAND_GAP);
        route[i] = { x, gap, low, high: top(0) };
      });
    }
  }
  const isCore = new Set<number>(scene.coreIds);

  // ---- cables: slots spread over the glyph, in port order
  const slotX = (s: number, slot: number, ports: number) =>
    sx[s] + (sw[s] * (slot + 0.5)) / Math.max(1, ports);
  const cn = scene.cables.n;
  const cables = {
    x1: new Float32Array(cn),
    y1: new Float32Array(cn),
    x2: new Float32Array(cn),
    y2: new Float32Array(cn),
  };
  const cableRoute: (Route | null)[] = new Array(cn).fill(null);
  for (let c = 0; c < cn; c++) {
    const a = scene.cables.a[c];
    const b = scene.cables.b[c];
    cables.x1[c] = slotX(a, scene.cables.slotA[c], switches.up[a]);
    cables.y1[c] = sy[a];
    cables.x2[c] = slotX(b, scene.cables.slotB[c], switches.dn[b]);
    cables.y2[c] = sy[b] + sh[b];
    if (isCore.has(b)) cableRoute[c] = route[scene.cables.island[c]] ?? null;
  }

  // ---- node wires: slot on the leaf switch, lane down the column, anchor on the tile's left edge
  for (let k = 0; k < scene.nodeCables.n; k++) {
    const s = scene.nodeCables.sw[k];
    const n = scene.nodeCables.node[k];
    wires.sx[k] = slotX(s, scene.nodeCables.slot[k], switches.dn[s]);
    wires.sy[k] = sy[s] + sh[s];
    wires.gx[k] = laneX(n);
    wires.tx[k] = nodeX[n];
    wires.ty[k] = nodeY[n] + TILE_H / 2;
    if (scene.leaves[scene.nodes.leaf[n]].blocks.length > 0) {
      // A block's lane hangs from its bus (the lane is drawn from `sy + 4`): no curve off the bar.
      const box = blockBoxes.find(
        (b) => b.leaf === scene.nodes.leaf[n] && b.block === scene.nodes.block[n],
      )!;
      wires.sx[k] = wires.gx[k];
      wires.sy[k] = box.busY - 4;
    }
  }

  // ---- frames: only with a core band or several islands
  const frames: SceneFrame[] = [];
  if (hasCore || ni > 1) {
    for (const island of islands) {
      const rect = islandRect[island.index];
      frames.push({ island: island.index, ...rect, label: island.id });
    }
  }

  // ---- ribbons: one per (island, core group), at the machine zoom
  const ribbons: SceneRibbon[] = [];
  // The order the islands arrive in from left to right, so their ports do not cross.
  const from = (i: number) => route[i]?.x ?? islandRect[i].x + islandRect[i].w / 2;
  const port = new Int32Array(ni);
  Array.from({ length: ni }, (_, i) => i)
    .sort((a, b) => from(a) - from(b))
    .forEach((i, rank) => (port[i] = rank));
  const top = scene.coreIds[0];
  for (let i = 0; i < scene.ribbons.n; i++) {
    const isl = scene.ribbons.island[i];
    const g = scene.ribbons.group[i];
    const rect = islandRect[isl];
    const box = coreBoxAt[g] ?? coreBoxAt[0];
    // Without a box round it (one top switch), a ribbon ends on the switch itself.
    const end = coreBoxes.length > 0 ? box : { x: sx[top], y: sy[top], w: sw[top], h: sh[top] };
    ribbons.push({
      island: isl,
      group: g,
      count: scene.ribbons.count[i],
      x1: rect.x + rect.w * (0.2 + (0.6 * (g + 0.5)) / coreGroups),
      y1: rect.y,
      x2: end.x + (end.w * (port[isl] + 0.5)) / ni,
      y2: end.y + end.h,
      route: route[isl],
    });
  }

  // ---- bounds of everything drawn
  let x0 = Infinity;
  let y0b = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const grow = (x: number, y: number, w: number, h: number) => {
    x0 = Math.min(x0, x);
    y0b = Math.min(y0b, y);
    x1 = Math.max(x1, x + w);
    y1 = Math.max(y1, y + h);
  };
  for (let s = 0; s < nS; s++) grow(sx[s], sy[s], sw[s], sh[s]);
  for (let n = 0; n < scene.nodes.n; n++) grow(nodeX[n], nodeY[n], TILE_W, TILE_H);
  for (const f of frames) grow(f.x, f.y, f.w, f.h);
  for (const b of coreBoxes) grow(b.x, b.y, b.w, b.h);
  for (const b of blockBoxes) grow(b.x, b.y, b.w, b.h + BLOCK_LABEL_ROOM);
  for (const r of route) if (r !== null) grow(r.x, r.gap, 0, 0);
  if (!Number.isFinite(x0)) {
    x0 = 0;
    y0b = 0;
    x1 = 100;
    y1 = 100;
  }

  return {
    kind: "tiers",
    bounds: { x0, y0: y0b, x1, y1 },
    sw: { x: sx, y: sy, w: sw, h: sh },
    nodes: { x: nodeX, y: nodeY },
    cables,
    cableRoute,
    nodeWires: wires,
    frames,
    coreBoxes,
    blocks: blockBoxes,
    ribbons,
    metrics: {
      width,
      gapTop,
      rowStep,
      fitTilePx: scene.grouped ? FIT_TILE_PX_GROUPED : FIT_TILE_PX,
    },
  };
}

/** Layout strategies by topology kind (`Fabric.layout_hint`). */
export const LAYOUTS: Record<string, LayoutFn> = { tree: layoutTiers, flat: layoutTiers };

/** The layout for a topology kind, or null when the existing map keeps drawing it. */
export function layoutFor(kind: string): LayoutFn | null {
  return Object.hasOwn(LAYOUTS, kind) ? LAYOUTS[kind] : null;
}
