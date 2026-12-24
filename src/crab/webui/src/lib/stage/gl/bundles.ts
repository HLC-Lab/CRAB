// Cables that run on the same line are drawn once. Far out every trunk is one line with the width of
// all its cables; closer, one line per switch pair; closer still every cable on its port. The groups
// come from the layout's geometry alone, so what is drawn is always the true sum of the cables in it.

import type { Scene } from "@/lib/fabricSceneModel";
import { cablesOfNode } from "@/lib/nodeCables";
import { CABLE_PITCH } from "@/lib/stage/faceText";
import { PATH, type CableEnds, type StageLayout } from "@/lib/stage/types";

/**
 * Floats per line: ends at weight 0, ends at weight 1, lane x at 0 and 1, lane y, id, count, group,
 * then the free handles of its curve (zero: upright).
 */
export const LINE_FLOATS = 18;
/** A lane y that says "no lane": a plain curve from end to end. */
export const NO_LANE = -1e9;
/** In place of a core group: the line turns into its lower end from the side. */
export const SIDE_ENTRY = -2;

/** Lines of one level of one tier, and which cables each stands for. */
export interface Lines {
  n: number;
  /** `LINE_FLOATS` per line; the id is the line's own place in this list. */
  data: Float32Array;
  /** By scene cable: the line it is part of, -1 when it belongs to the other tier. */
  of: Int32Array;
  /** Cables in each line. */
  count: Int32Array;
}

/** One tier at the three levels: trunk to trunk, trunk to pair, pair to port. */
export interface Tiers {
  trunk: Lines;
  pair: Lines;
  port: Lines;
}

export interface Bundles {
  /** Cables that reach the core. */
  core: Tiers;
  /** Cables inside an island. */
  local: Tiers;
}

type Level = "trunk" | "pair" | "port";

/** The five numbers that say where a cable runs at one level, as columns. */
function ends(layout: StageLayout, level: Level): Float32Array[] {
  const { lower, upper, laneTrunkX, lanePortX } = layout.cables;
  const x = level === "trunk" ? "trunkX" : level === "pair" ? "pairX" : "portX";
  const y = level === "trunk" ? "trunkY" : level === "pair" ? "pairY" : "portY";
  const e = (side: CableEnds) => [side[x], side[y]];
  return [...e(upper), ...e(lower), level === "trunk" ? laneTrunkX : lanePortX];
}

const float = new Float32Array(1);
const bits = new Int32Array(float.buffer);

/** A 52 bit hash of where a cable runs: two FNV runs, so two lines do not meet by chance. */
function hash(at: Float32Array[], c: number): number {
  let a = 0x811c9dc5 | 0;
  let b = 0x050c5d1f | 0;
  for (let i = 0; i < at.length; i++) {
    float[0] = at[i][c];
    a = Math.imul(a ^ bits[0], 0x01000193);
    b = Math.imul(b ^ bits[0], 0x5bd1e995);
    b ^= b >>> 13;
  }
  return (a >>> 0) * 1048576 + (b >>> 12);
}

function lines(
  scene: Scene,
  layout: StageLayout,
  cables: Int32Array,
  from: Level,
  to: Level,
): Lines {
  const of = new Int32Array(scene.cables.n).fill(-1);
  const first = new Int32Array(cables.length);
  const count = new Int32Array(cables.length);
  const a = ends(layout, from);
  const b = ends(layout, to);
  const found = new Map<number, number>();
  let n = 0;
  for (const c of cables) {
    // On its own port every cable is its own line.
    let at: number | undefined;
    if (to !== "port") {
      const key = hash(b, c);
      at = found.get(key);
      if (at === undefined) found.set(key, n);
    }
    if (at === undefined) {
      at = n;
      first[n++] = c;
    }
    of[c] = at;
    count[at]++;
  }
  const data = new Float32Array(n * LINE_FLOATS);
  const laneY = layout.cables.laneY;
  for (let i = 0; i < n; i++) {
    const c = first[i];
    const o = i * LINE_FLOATS;
    for (let k = 0; k < 4; k++) {
      data[o + k] = a[k][c];
      data[o + 4 + k] = b[k][c];
    }
    const lane = !Number.isNaN(laneY[c]) && !Number.isNaN(b[4][c]);
    data[o + 8] = lane ? (Number.isNaN(a[4][c]) ? b[4][c] : a[4][c]) : 0;
    data[o + 9] = lane ? b[4][c] : 0;
    data[o + 10] = lane ? laneY[c] : NO_LANE;
    data[o + 11] = i;
    data[o + 12] = count[i];
    data[o + 13] = scene.cables.group[c];
    const { bend } = layout.cables;
    if (bend) data.set(bend.subarray(c * 4, c * 4 + 4), o + 14);
  }
  return { n, data, of, count: count.slice(0, n) };
}

function tiers(scene: Scene, layout: StageLayout, cables: Int32Array): Tiers {
  return {
    trunk: lines(scene, layout, cables, "trunk", "trunk"),
    pair: lines(scene, layout, cables, "trunk", "pair"),
    port: lines(scene, layout, cables, "pair", "port"),
  };
}

export function bundlesOf(scene: Scene, layout: StageLayout): Bundles {
  const kind = scene.cables.kind;
  const all = Int32Array.from({ length: scene.cables.n }, (_, c) => c);
  // Kind 0 is leaf to spine; the other two end in the core.
  return {
    core: tiers(
      scene,
      layout,
      all.filter((c) => kind[c] !== 0),
    ),
    local: tiers(
      scene,
      layout,
      all.filter((c) => kind[c] === 0),
    ),
  };
}

/** No node shows more network cables than this. */
const MOST_CABLES = 8;

export interface DropLines extends Lines {
  /** By line: the node cable (`scene.nodeCables`) it is one of. */
  cable: Int32Array;
  /** By line: the node on whose tile it ends, -1 where it only repeats another node's lane. */
  node: Int32Array;
  /** By line: the width its port's mark may take, world units; 0 for a line that marks no port. */
  port: Float32Array;
}

/** The lines of a node: its network cables as measured or documented, one where nobody says. */
function cablesOf(scene: Scene, node: number): number {
  const kind = scene.leaves[scene.nodes.leaf[node]].kind;
  const count = cablesOfNode(scene.index, scene.nodes.host[node], kind).gbps.length;
  return Math.min(MOST_CABLES, Math.max(1, count));
}

/**
 * The node cables, as many lines a node as it has network cables: from its ports on the leaf switch,
 * down the lane beside the tile, into the tile. At weight 0 the lines of a node lie on each other
 * as one as wide as all of them; at weight 1 they are apart. A group of -2 says a line turns in
 * from the side.
 *
 * Where two nodes share a card (same port, lane and row) the second node's line is the first one's,
 * so it lights with it, and goes on from the first tile's far side to its own.
 */
export function dropLines(scene: Scene, layout: StageLayout): DropLines {
  const { portX, portY, laneX, tileX, tileY } = layout.drops;
  const { node: nodeOf, sw } = scene.nodeCables;
  const counts = Array.from({ length: scene.nodeCables.n }, (_, k) => cablesOf(scene, nodeOf[k]));
  const onSwitch = new Int32Array(layout.switches.n);
  counts.forEach((c, k) => (onSwitch[sw[k]] += c));
  const first = counts.map((_, k) =>
    k > 0 &&
    sw[k] === sw[k - 1] &&
    portX[k] === portX[k - 1] &&
    laneX[k] === laneX[k - 1] &&
    tileY[k] === tileY[k - 1]
      ? k - 1
      : k,
  );
  const n = counts.reduce((sum, c, k) => sum + (first[k] === k ? c : 2 * c), 0);
  const data = new Float32Array(n * LINE_FLOATS);
  const cable = new Int32Array(n);
  const node = new Int32Array(n).fill(-1);
  const port = new Float32Array(n);
  const pitch = CABLE_PITCH * layout.tileH;
  let line = 0;
  const put = (k: number, of: number, from: number[], to: number[], lane: number[]) => {
    data.set([...from, ...to, ...lane, line, counts[k], of], line * LINE_FLOATS);
    cable[line++] = k;
  };
  counts.forEach((c, k) => {
    const to = first[k];
    const side = tileY[to] > layout.nodes.y[nodeOf[to]] + 0.5;
    // Never wider at the switch than the switch.
    const apart = Math.min(pitch, layout.switches.w[sw[k]] / (onSwitch[sw[k]] + 1));
    const reach = portY[to] + layout.tileH * (tileY[to] >= portY[to] ? 0.35 : -0.35);
    const laneY = tileY[to] >= portY[to] ? Math.min(tileY[to], reach) : Math.max(tileY[to], reach);
    for (let i = 0; i < c; i++) {
      // The line that enters highest is the nearest to the tile, so none crosses another.
      const at = i - (c - 1) / 2;
      const y = tileY[to] + at * pitch;
      put(
        k,
        side ? SIDE_ENTRY : -1,
        [portX[to], portY[to], tileX[to], tileY[to]],
        [portX[to] - at * apart, portY[to], tileX[to], y],
        [laneX[to], laneX[to] - at * pitch, laneY],
      );
      if (to === k) {
        node[line - 1] = nodeOf[k];
        port[line - 1] = apart;
        continue;
      }
      const left = tileX[to] + layout.tileW;
      put(k, -1, [left, tileY[k], tileX[k], tileY[k]], [left, y, tileX[k], y], [0, 0, NO_LANE]);
      node[line - 1] = nodeOf[k];
    }
  });
  const of = Int32Array.from({ length: n }, (_, i) => i);
  return { n, data, of, count: new Int32Array(n).fill(1), cable, node, port };
}

/**
 * The state of each line from the states of its cables, two bytes a line into `out`: the highest, and
 * the share of its cables that are lit (at least 1 of 255).
 */
export function lineStates(lines: Lines, cable: Uint8Array, out: Uint8Array): void {
  out.fill(0);
  const lit = new Int32Array(lines.n);
  for (let c = 0; c < lines.of.length; c++) {
    const at = lines.of[c];
    if (at < 0) continue;
    const s = cable[c];
    if (s > out[at * 2]) out[at * 2] = s;
    if (s >= PATH) lit[at]++;
  }
  for (let i = 0; i < lines.n; i++)
    out[i * 2 + 1] = lit[i] === 0 ? 0 : Math.max(1, Math.round((255 * lit[i]) / lines.count[i]));
}

/** The mean load of each line's cables with a known one, 0..254; 255 when none is known. */
export function lineLoads(lines: Lines, load: Float32Array, out: Uint8Array): void {
  const sum = new Float64Array(lines.n);
  const known = new Int32Array(lines.n);
  for (let c = 0; c < lines.of.length; c++) {
    const at = lines.of[c];
    if (at < 0 || Number.isNaN(load[c])) continue;
    sum[at] += load[c];
    known[at]++;
  }
  for (let i = 0; i < lines.n; i++)
    out[i] = known[i] === 0 ? 255 : Math.round(254 * Math.min(1, Math.max(0, sum[i] / known[i])));
}
