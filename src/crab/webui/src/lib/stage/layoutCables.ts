// Where every cable and node cable ends, three times each (see `CableEnds`). Ends sit on the edge of
// their switch, except the trunk position, where the cables of two groups come together: on the bar
// under the spines, under a core group, or on the group's lowest rail.

import { CABLE_LEAF_SPINE, FORM_MESH, type Scene } from "@/lib/fabricSceneModel";
import type { CableEnds, Rect, Rects, StageLayout, Trunk } from "@/lib/stage/types";

/** Where each island's leaves and spines stand, as far as the cables care. */
export interface CableIsland {
  /** The box of the spine row, and its spine ids left to right. */
  spineX: number;
  spineW: number;
  spines: number[];
  /** Scene leaves of the island, row by row. */
  leaves: number[];
  cols: number;
  /** Left edge of the cable tray of column `c`: `laneX + c * cellW`; 0 wide with one row. */
  laneX: number;
  cellW: number;
  laneW: number;
  /** Where the lanes start, above the first row of leaves. */
  laneTop: number;
}

export interface CoreShape {
  mode: "rails" | "boxes" | "bar";
  /** Core groups' frames. */
  cores: Rects;
  /** Y of the trunk end under group `g`. */
  trunkEndY: number[];
  /** Boxes: the bar under group `g`. */
  bars: Rect[];
}

const ends = (n: number): CableEnds => ({
  trunkX: new Float32Array(n),
  trunkY: new Float32Array(n),
  pairX: new Float32Array(n),
  pairY: new Float32Array(n),
  portX: new Float32Array(n),
  portY: new Float32Array(n),
});

/**
 * The place of each pair among the pairs of its lower switch and of its upper one, left to right as
 * the other switches stand, so a switch's cables do not cross on their way out: `low` and `high` count
 * pairs, `lowPort` and `highPort` the cables before it.
 */
function pairRanks(scene: Scene, x: Float32Array) {
  const { pairs } = scene;
  const low = new Int32Array(pairs.n);
  const high = new Int32Array(pairs.n);
  const lowPort = new Int32Array(pairs.n);
  const highPort = new Int32Array(pairs.n);
  const lowN = new Int32Array(scene.switches.n);
  const highN = new Int32Array(scene.switches.n);
  const lowPorts = new Int32Array(scene.switches.n);
  const highPorts = new Int32Array(scene.switches.n);
  const order = Array.from({ length: pairs.n }, (_, p) => p);
  order.sort((p, q) => pairs.a[p] - pairs.a[q] || x[pairs.b[p]] - x[pairs.b[q]] || p - q);
  for (const p of order) {
    low[p] = lowN[pairs.a[p]]++;
    lowPort[p] = lowPorts[pairs.a[p]];
    lowPorts[pairs.a[p]] += pairs.count[p];
  }
  order.sort((p, q) => pairs.b[p] - pairs.b[q] || x[pairs.a[p]] - x[pairs.a[q]] || p - q);
  for (const p of order) {
    high[p] = highN[pairs.b[p]]++;
    highPort[p] = highPorts[pairs.b[p]];
    highPorts[pairs.b[p]] += pairs.count[p];
  }
  return { low, high, lowN, highN, lowPort, highPort };
}

export function placeCables(
  scene: Scene,
  sw: Rects,
  islands: CableIsland[],
  core: CoreShape | null,
): StageLayout["cables"] {
  const { cables, switches } = scene;
  const n = cables.n;
  const lower = ends(n);
  const upper = ends(n);
  const laneTrunkX = new Float32Array(n).fill(NaN);
  const lanePortX = new Float32Array(n).fill(NaN);
  const laneY = new Float32Array(n).fill(NaN);
  const trunk = new Int32Array(n).fill(-1);
  const ribbon = new Map<number, number>();
  const groups = Math.max(1, scene.coreGroups);
  for (let r = 0; r < scene.ribbons.n; r++) {
    ribbon.set(scene.ribbons.island[r] * groups + scene.ribbons.group[r], r);
  }
  const ranks = pairRanks(scene, sw.x);
  /** The cable's place inside its pair: a pair's cables hold consecutive slots. */
  const first = new Int32Array(scene.pairs.n).fill(-1);
  for (let c = 0; c < n; c++) if (first[cables.pair[c]] < 0) first[cables.pair[c]] = c;

  /** Where the leaf's uplinks come down, and the bundle x of its island for core group `g`. */
  const leafAt = new Int32Array(scene.leaves.length);
  for (const isl of islands) isl.leaves.forEach((li, k) => (leafAt[li] = k));
  const leafOfSwitch = new Int32Array(switches.n).fill(-1);
  for (const leaf of scene.leaves) if (leaf.switchId >= 0) leafOfSwitch[leaf.switchId] = leaf.index;

  /** `lone`: the switch or bar the cable leaves from, for an island without spine boxes. */
  const bundleX = (island: number, g: number, lone: number): number => {
    const isl = islands[island];
    if (isl.spines.length === 0) return sw.x[lone] + (sw.w[lone] * (g + 0.5)) / groups;
    const at = isl.spineX + (isl.spineW * (g + 0.5)) / groups;
    if (isl.spines.length < groups) return at;
    const s = isl.spines[Math.floor(((g + 0.5) * isl.spines.length) / groups)];
    return sw.x[s] + sw.w[s] / 2;
  };

  for (let c = 0; c < n; c++) {
    const a = cables.a[c];
    const b = cables.b[c];
    const p = cables.pair[c];
    const island = cables.island[c];
    const isl = islands[island];
    const ax = (at: number) => sw.x[a] + sw.w[a] * at;
    const bx = (at: number) => sw.x[b] + sw.w[b] * at;
    const aTop = sw.y[a];
    const bFoot = sw.y[b] + sw.h[b];

    const nth = c - first[p];
    const lowSlot = ranks.lowPort[p] + nth;
    lower.portX[c] = ax((lowSlot + 0.5) / switches.up[a]);
    lower.pairX[c] = ax((ranks.low[p] + 0.5) / ranks.lowN[a]);
    lower.portY[c] = lower.pairY[c] = lower.trunkY[c] = aTop;
    upper.portY[c] = upper.pairY[c] = bFoot;

    // Nested frames: each link above the leaves runs from port to port, frame to frame.
    if (scene.frames.length > 0 && cables.kind[c] !== CABLE_LEAF_SPINE) {
      upper.portX[c] = bx((ranks.highPort[p] + nth + 0.5) / switches.dn[b]);
      upper.pairX[c] = bx(0.075 + (0.85 * (ranks.high[p] + 0.5)) / ranks.highN[b]);
      lower.trunkX[c] = ax(0.5);
      upper.trunkX[c] = bx(0.5);
      upper.trunkY[c] = bFoot;
      continue;
    }

    if (cables.kind[c] === CABLE_LEAF_SPINE) {
      upper.portX[c] = bx((ranks.highPort[p] + nth + 0.5) / switches.dn[b]);
      upper.pairX[c] = bx(0.04 + (0.92 * (ranks.high[p] + 0.5)) / ranks.highN[b]);
      lower.trunkX[c] = ax(0.5);
      upper.trunkY[c] = bFoot;
      const k = leafAt[leafOfSwitch[a]];
      const col = k % isl.cols;
      const row = Math.floor(k / isl.cols);
      if (row === 0 || isl.laneW === 0) {
        upper.trunkX[c] = lower.trunkX[c];
        continue;
      }
      const lane = isl.laneX + col * isl.cellW;
      const rows = Math.ceil((isl.leaves.length - col) / isl.cols);
      const up = switches.up[a];
      // The deepest row keeps to the far side of the tray, so a row turns off without crossing it.
      const rank = (rows - 1 - row) * up + lowSlot;
      laneTrunkX[c] = upper.trunkX[c] = lane + isl.laneW / 2;
      lanePortX[c] = lane + (isl.laneW * (rank + 0.5)) / ((rows - 1) * up);
      laneY[c] = isl.laneTop;
      continue;
    }

    // A cable to the core, from a spine or from a leaf that stands alone.
    const g = cables.group[c];
    trunk[c] = ribbon.get(island * groups + g) ?? -1;
    lower.trunkX[c] = bundleX(island, g, a);
    // Where one cable reaches its own core switch: the lower end's x, straight up to its rail.
    if (core?.mode === "bar") {
      // The mesh is met on its outer line, a joint on its one line through the middle.
      const met = switches.form[b] === FORM_MESH ? bFoot : sw.y[b] + sw.h[b] / 2;
      upper.portY[c] = upper.pairY[c] = upper.trunkY[c] = met;
      upper.portX[c] = lower.portX[c];
      upper.pairX[c] = lower.pairX[c];
      upper.trunkX[c] = lower.trunkX[c];
    } else if (core?.mode === "rails") {
      // It ends in the middle of its rail, where its landing mark sits.
      upper.portY[c] = upper.pairY[c] = bFoot - sw.h[b] / 2;
      upper.portX[c] = lower.portX[c];
      upper.pairX[c] = lower.pairX[c];
      upper.trunkX[c] = lower.trunkX[c];
      upper.trunkY[c] = core.trunkEndY[g];
    } else {
      upper.portX[c] = bx((ranks.highPort[p] + nth + 0.5) / switches.dn[b]);
      upper.pairX[c] = bx(0.075 + (0.85 * (ranks.high[p] + 0.5)) / ranks.highN[b]);
      const bar = core!.bars[g];
      upper.trunkX[c] = bar.x + (bar.w * (island + 0.5)) / islands.length;
      upper.trunkY[c] = bar.y;
    }
  }
  return { lower, upper, laneTrunkX, lanePortX, laneY, trunk };
}

export function trunksOf(scene: Scene): Trunk[] {
  const { ribbons } = scene;
  return Array.from({ length: ribbons.n }, (_, i) => ({
    island: ribbons.island[i],
    group: ribbons.group[i],
    count: ribbons.count[i],
  }));
}
