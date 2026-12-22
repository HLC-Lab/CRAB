// The `tiers` layout of the scene: the core band on top (one box per switch group), the spines of
// each island under it, the leaf switches at the bottom with their node tiles under them. World
// units: tile 16 x 10, pitch 22 x 13. One world for every zoom level. Pure: no canvas.
//
// The strategy sits behind a seam: `LAYOUTS` maps a topology kind to a function `(scene) -> layout`.
// Only the tree (and a flat cluster, which is a tree of one level) is built here; for any other kind
// `layoutFor` answers null and the caller keeps the existing map.

import {
  arrangements,
  columnChoices,
  fitScore,
  isUniform,
  type Arrangement,
} from "@/lib/fabricSceneArrange";
import { LANE, RUN_CLEAR, gutterSpan, laneBundle, type Route } from "@/lib/fabricSceneLink";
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
/** The one switch of a small cluster is the whole network: it gets a deeper body. */
export const LONE_SWITCH_H = 9;
/** A spine is drawn as a bar at least this wide, so it reads as a glyph at any island width. */
export const SPINE_MIN_W = 6;

/** Gap between the hardware blocks of one leaf, and room above the tiles for the trunk and the bus. */
export const BLOCK_GAP = 7;
export const BLOCK_TOP = 8;
/** World room under the blocks that their screen-space titles take up. */
const BLOCK_LABEL_ROOM = 12;
/** A tile is fitted at most this wide when the map is hardware blocks (cards need room, not blow-up). */
export const FIT_TILE_PX_GROUPED = 176;

const LEAF_GAP = 10;
/** A large cluster's leaves stand closer, so its tiles come out bigger. */
const LEAF_GAP_LARGE = 6;
const ISLAND_PAD = 14;
/** Between columns of islands and between stacked islands: the gutters of the routed uplinks. */
const ISLAND_GAP = 40;
const STACK_GAP = 16;
/** The bar of a cluster with no network above it is never drawn taller than this, in css px. */
const LONE_SWITCH_CAP_PX = 20;
/** The height of a core group's title above its box, in css px. */
const CORE_TITLE_PX = 16;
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
  metrics: {
    width: number;
    gapTop: number;
    fitTilePx: number;
    titleRoom: number;
    /** Css px the titles above the bounds take: the fit leaves them free. */
    headroom: number;
    /** A switch bar is drawn no taller than this, in css px, hanging from its foot; 0 for no cap. */
    barCapPx: number;
  };
}

/** `aspect` is the width over height of the stage the map is to fill. */
export type LayoutFn = (scene: Scene, aspect?: number) => SceneLayout;

/** The stage the layout aims for until the page knows its own. */
export const DEFAULT_ASPECT = 2;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Between stacked islands: with a core, the runs of the lower one's lanes go in here. */
const stackGap = (scene: Scene) =>
  scene.hasCore ? RUN_CLEAR + (scene.coreGroups - 1) * LANE + 8 : STACK_GAP;

/** The one switch of a cluster with no network above it. */
const isLone = (scene: Scene) => scene.grouped && !scene.hasCore && !scene.hasMid;

interface IslandPlan {
  index: number;
  width: number;
  leafWidths: number[];
  /** Vertical room between the spine row and the leaf row. */
  gapMid: number;
  rowsMax: number;
}

/** Columns and rows of each leaf's node grid. */
interface Grid {
  cols: number[];
  rows: number[];
}

const leafGap = (scene: Scene) => (scene.small ? LEAF_GAP : LEAF_GAP_LARGE);

/** Island widths: leaves in a row, and room for every spine glyph. */
function planIslands(scene: Scene, grid: Grid): IslandPlan[] {
  const { islands, leaves } = scene;
  const gap = leafGap(scene);
  return islands.map((island) => {
    const leafWidths = island.leaves.map((li) => {
      const leaf = leaves[li];
      const count = leaf.nodeEnd - leaf.nodeStart;
      const nodes = grid.cols[li] * PITCH_X + Math.max(0, leaf.blocks.length - 1) * BLOCK_GAP;
      return Math.max(nodes, 0.6 * Math.max(leaf.up, count) * (count > 40 ? 0.5 : 1));
    });
    let width = leafWidths.reduce((s, w) => s + w + gap, -gap) + 2 * ISLAND_PAD;
    if (island.spines.length > 0)
      width = Math.max(width, island.spines.length * SPINE_PITCH_MIN + 2 * ISLAND_PAD);
    width = Math.max(width, 2 * ISLAND_PAD);
    return {
      index: island.index,
      width,
      leafWidths,
      gapMid: island.spines.length > 0 ? clamp(0.09 * width, 40, 560) : 0,
      rowsMax: Math.max(1, ...island.leaves.map((li) => grid.rows[li])),
    };
  });
}

/** From the top of an island's frame to its leaf bar, with the gap under its spines. */
function leafDrop(scene: Scene, island: number, gapMid: number): number {
  return scene.islands[island].spines.length > 0 ? FRAME_TOP_PAD + SWITCH_H + gapMid : 20;
}

function islandHeight(scene: Scene, p: IslandPlan): number {
  return (
    leafDrop(scene, p.index, p.gapMid) +
    (scene.hasLeafSwitch ? (isLone(scene) ? LONE_SWITCH_H : SWITCH_H) + LEAF_TO_TILES : 0) +
    (scene.grouped ? BLOCK_TOP : 0) +
    p.rowsMax * PITCH_Y +
    FRAME_BOTTOM_PAD
  );
}

/** The narrowest core band: a glyph of the minimum width for every core switch. */
function coreMin(scene: Scene): number {
  if (!scene.hasCore) return 40;
  const box = 2 * CORE_BOX_PAD + scene.coreWidth * SPINE_PITCH_MIN;
  return scene.coreGroups * box + CORE_BOX_GAP * (scene.coreGroups - 1);
}

/** World room under each island's frame for its title, on a map about `width` wide. */
function titleRoom(scene: Scene, width: number): number {
  return scene.hasCore || scene.islands.length > 1 ? clamp(0.022 * width, 32, 160) : 0;
}

interface Placing {
  /** The room under each frame. */
  room: number;
  grid: Grid;
  plans: IslandPlan[];
  at: Arrangement;
}

/** The columns per leaf and the arrangement of the islands that fit the stage at the biggest zoom. */
function arrange(scene: Scene, aspect: number): Placing {
  const count = scene.leaves.map((l) => l.nodeEnd - l.nodeStart);
  // A small cluster keeps the model's grid: its blocks and cards are laid out for reading.
  const fixed = scene.small || scene.grouped;
  const sizes = fixed ? [] : [...new Set(count)].sort((a, b) => a - b);
  let best: Placing | null = null;
  let bestScore = -1;
  for (const choice of columnChoices(sizes)) {
    const cols = scene.leaves.map((l, i) => (fixed ? l.cols : choice[sizes.indexOf(count[i])]));
    const rows = scene.leaves.map((l, i) =>
      fixed ? l.rows : Math.max(1, Math.ceil(count[i] / cols[i])),
    );
    const grid = { cols, rows };
    const plans = planIslands(scene, grid);
    const sum = plans.reduce((s, p) => s + p.width + ISLAND_GAP, 0);
    const room = titleRoom(scene, Math.max(coreMin(scene), sum * 0.7));
    const boxes = plans.map((p) => ({ w: p.width, h: islandHeight(scene, p) + room }));
    const uniform = isUniform(boxes.filter((_, i) => !scene.islands[i].short).map((b) => b.h));
    const narrow = 1 - 0.002 * choice.reduce((s, c) => s + c - 1, 0);
    for (const at of arrangements(boxes, uniform, ISLAND_GAP, stackGap(scene))) {
      const w = Math.max(at.w, coreMin(scene));
      const core = scene.hasCore ? SWITCH_H + clamp(0.07 * w, 60, 900) : 0;
      // A little in favour of fewer rows and narrower leaves, so near ties stay simple.
      const rows = 1 - 0.01 * Math.max(0, ...at.level);
      const score = fitScore(w, at.h + core, aspect) * rows * narrow;
      if (score > bestScore) {
        bestScore = score;
        best = { grid, plans, at, room };
      }
    }
  }
  return best!;
}

export function layoutTiers(scene: Scene, aspect = DEFAULT_ASPECT): SceneLayout {
  const { islands, leaves, switches, hasCore, coreGroups, coreWidth } = scene;
  const nS = switches.n;
  const sx = new Float32Array(nS);
  const sy = new Float32Array(nS);
  const sw = new Float32Array(nS);
  const sh = new Float32Array(nS).fill(SWITCH_H);

  const { grid, plans, at, room } = arrange(scene, aspect);
  const ni = plans.length;
  const width = Math.max(at.w, coreMin(scene));

  // ---- vertical: the core band takes what the stage has over, within reason
  const hasMid = scene.hasMid;
  // The top islands share one baseline: their frames start together and their leaf bars line up.
  const top0 = plans.filter((p) => at.level[p.index] === 0);
  const widestGap = Math.max(0, ...top0.map((p) => p.gapMid));
  // An island that grows to line up takes what stands under it down with it, so the gap between the
  // rows stays.
  const grown = new Map<number, number>();
  for (const p of top0)
    if (p.gapMid > 0) {
      grown.set(at.column[p.index], widestGap - p.gapMid);
      p.gapMid = widestGap;
    }
  const lower = plans.map((p) =>
    at.level[p.index] > 0 ? (grown.get(at.column[p.index]) ?? 0) : 0,
  );
  const tall = at.h + Math.max(0, ...lower);
  const gapTop = hasCore
    ? clamp(width / aspect - tall - SWITCH_H, clamp(0.07 * width, 60, 900), 0.24 * width + 60)
    : 0;
  const yCore = 0;
  const yTop = hasCore ? yCore + SWITCH_H + gapTop : 0;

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
  /** The column of each node in its leaf's grid, as laid out. */
  const column = new Int32Array(scene.nodes.n);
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
  /** The down port of switch `s` nearest to `x`. */
  const portX = (s: number, x: number) => {
    const ports = s >= 0 ? switches.dn[s] : 0;
    if (ports === 0) return x;
    const at = Math.round(((x - sx[s]) / sw[s]) * ports - 0.5);
    return sx[s] + (sw[s] * (clamp(at, 0, ports - 1) + 0.5)) / ports;
  };
  /** Where the lane of a node's column sits and where it starts (the bus of a block, or the bar). */
  const laneX = (n: number) => {
    const leaf = scene.nodes.leaf[n];
    return leafBx[leaf] + column[n] * PITCH_X + scene.nodes.block[n] * BLOCK_GAP + GUTTER / 2 + 1;
  };

  {
    for (const p of plans) {
      const island = islands[p.index];
      const x = (width - at.w) / 2 + at.x[p.index];
      const top = yTop + at.y[p.index] + lower[p.index];
      // A lone leaf on the baseline lines its bar up with the others.
      const yLeaf =
        at.level[p.index] === 0 && hasMid
          ? top + FRAME_TOP_PAD + SWITCH_H + widestGap
          : top + leafDrop(scene, p.index, p.gapMid);
      const barH = isLone(scene) ? LONE_SWITCH_H : SWITCH_H;
      const yNodes = yLeaf + (scene.hasLeafSwitch ? barH + LEAF_TO_TILES : 0);
      // Hardware blocks start their tiles lower: the trunk comes down to a bus above the first row.
      const yTiles = yNodes + (scene.grouped ? BLOCK_TOP : 0);
      const ns = island.spines.length;
      // Spines in display order, left to right: by core switch, then spine index.
      if (ns > 0) {
        const ids = island.spines.slice().sort((a, b) => a - b);
        const pitch = (p.width - 2 * ISLAND_PAD) / ns;
        const base = clamp(pitch * 0.82, SPINE_MIN_W, 150);
        // A spine with many ports is drawn wider, up to its share of the island.
        const ports = 0.5 * (switches.dn[ids[0]] + switches.up[ids[0]]);
        const gw = Math.max(base, Math.min(pitch * 0.95, ports));
        const ySpine = yLeaf - SWITCH_H - p.gapMid;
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
          sy[leaf.switchId] = yLeaf;
          sw[leaf.switchId] = lw;
          sh[leaf.switchId] = barH;
        }
        const content = grid.cols[li] * PITCH_X + Math.max(0, leaf.blocks.length - 1) * BLOCK_GAP;
        const bx = lx + (lw - content) / 2;
        leafBx[li] = bx;
        const by = yTiles;
        const own = grid.cols[li] === leaf.cols;
        for (let n = leaf.nodeStart; n < leaf.nodeEnd; n++) {
          const k = n - leaf.nodeStart;
          const col = own ? scene.nodes.col[n] : Math.floor(k / grid.rows[li]);
          const row = own ? scene.nodes.row[n] : k % grid.rows[li];
          column[n] = col;
          nodeX[n] = bx + col * PITCH_X + scene.nodes.block[n] * BLOCK_GAP + GUTTER + 3;
          nodeY[n] = by + row * PITCH_Y;
        }
        // Hardware blocks: one frame each, as tall as its own rows, a bus above the tiles
        // and a trunk from the leaf bar down to the middle of the bus.
        for (const block of leaf.blocks) {
          const x0 = bx + block.colStart * PITCH_X + block.index * BLOCK_GAP;
          const frameTop = yNodes + 0.5;
          const busY = yNodes + 3.5;
          const laneFirst = x0 + GUTTER / 2 + 1;
          const laneLast = laneFirst + (block.cols - 1) * PITCH_X;
          blockBoxes.push({
            leaf: li,
            block: block.index,
            x: x0 - 0.5,
            y: frameTop,
            w: block.cols * PITCH_X + 1.5,
            h: by + (block.rows - 1) * PITCH_Y + TILE_H + 2 - frameTop,
            // The trunk leaves the switch from one of its ports.
            trunkX: portX(leaf.switchId, (laneFirst + laneLast) / 2),
            trunkY1: yLeaf + barH,
            trunkY2: busY,
            busX1: laneFirst,
            busX2: laneLast,
            busY,
          });
        }
        lx += lw + leafGap(scene);
      });
      // The frame holds the spines and the node grid and no more: its height follows its content.
      const frameY = ns > 0 ? yLeaf - SWITCH_H - p.gapMid - FRAME_TOP_PAD : yLeaf - 20;
      const bottom = yTiles + p.rowsMax * PITCH_Y + FRAME_BOTTOM_PAD;
      islandRect[p.index] = { x, y: frameY, w: p.width, h: bottom - frameY };
    }
  }

  // ---- routes: the uplinks of an island under others go up a gutter beside its column, one lane
  // per core group
  const lanes: (ReturnType<typeof laneBundle> | null)[] = new Array(ni).fill(null);
  if (hasCore) {
    const high = Math.min(...islandRect.map((r) => r.y));
    for (let i = 0; i < ni; i++) {
      if (at.level[i] === 0) continue;
      const rect = islandRect[i];
      const blocked: [number, number][] = [];
      islandRect.forEach((c, j) => {
        if (at.column[j] !== at.column[i] || at.level[j] < at.level[i])
          blocked.push([c.x - 2, c.x + c.w + 2]);
      });
      const centre = rect.x + rect.w / 2;
      lanes[i] = laneBundle({
        span: gutterSpan(blocked, centre, ISLAND_GAP),
        centre,
        top: rect.y,
        high,
        level: at.level[i],
        deepest: Math.max(...at.level.filter((_, j) => at.column[j] === at.column[i])),
        n: coreGroups,
      });
    }
  }
  const groupOfCore = new Map<number, number>(
    Array.from(scene.coreIds, (id, i) => [id, Math.floor(i / coreWidth)]),
  );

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
    const g = groupOfCore.get(b);
    if (g !== undefined) cableRoute[c] = lanes[scene.cables.island[c]]?.[g].route ?? null;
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
  const from = (i: number) => lanes[i]?.[0].route.x ?? islandRect[i].x + islandRect[i].w / 2;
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
    const lane = lanes[isl]?.[g];
    // Without a box round it (one top switch), a ribbon ends on the switch itself.
    const end = coreBoxes.length > 0 ? box : { x: sx[top], y: sy[top], w: sw[top], h: sh[top] };
    ribbons.push({
      island: isl,
      group: g,
      count: scene.ribbons.count[i],
      // The bands of an island leave it as one bundle and fan out on the way up.
      x1: lane?.port ?? rect.x + rect.w * (0.5 + 0.16 * ((g + 0.5) / coreGroups - 0.5)),
      y1: rect.y,
      x2: end.x + (end.w * (port[isl] + 0.5)) / ni,
      y2: end.y + end.h,
      route: lane?.route ?? null,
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
  for (const f of frames) grow(f.x, f.y, f.w, f.h + room);
  for (const b of coreBoxes) grow(b.x, b.y, b.w, b.h);
  for (const b of blockBoxes) grow(b.x, b.y, b.w, b.h + BLOCK_LABEL_ROOM);
  for (const { route } of lanes.flatMap((l) => l ?? [])) grow(route.x, route.run, 0, 0);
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
      titleRoom: room,
      fitTilePx: scene.grouped ? FIT_TILE_PX_GROUPED : FIT_TILE_PX,
      headroom: coreBoxes.length > 0 ? CORE_TITLE_PX : 0,
      barCapPx: hasCore || scene.hasMid ? 0 : LONE_SWITCH_CAP_PX,
    },
  };
}

/**
 * The top and height, in world units, of switch `s` as it is drawn at `k` px per unit: at least
 * `min` tall, and hanging from its foot where the layout caps the bar.
 */
export function barSpan(layout: SceneLayout, s: number, k: number, min = 0): [number, number] {
  const { y, h } = layout.sw;
  const cap = layout.metrics.barCapPx / k;
  if (cap > 0 && h[s] > cap) return [y[s] + h[s] - cap, cap];
  const tall = Math.max(h[s], min);
  return [y[s] + (h[s] - tall) / 2, tall];
}

/** Layout strategies by topology kind (`Fabric.layout_hint`). */
export const LAYOUTS: Record<string, LayoutFn> = { tree: layoutTiers, flat: layoutTiers };

/** The layout for a topology kind, or null when the existing map keeps drawing it. */
export function layoutFor(kind: string): LayoutFn | null {
  return Object.hasOwn(LAYOUTS, kind) ? LAYOUTS[kind] : null;
}
