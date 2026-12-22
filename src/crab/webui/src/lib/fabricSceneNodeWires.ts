// The wires of one node's drawing: one orthogonal polyline per fact of `nodeWiring`, between the
// boxes of `fabricSceneNodeBoxes`, and the NVSwitch bar broken where another wire passes it, so no
// wire runs through a part it does not belong to. Pure: no canvas.

import { TILE_H } from "@/lib/fabricSceneLayout";
import { COLUMN, type NodeBox, type NodeBoxes } from "@/lib/fabricSceneNodeBoxes";
import type { Wiring, WiringFact } from "@/lib/nodeWiring";

/** The point on the tile's left edge where the node's cables meet the leaf's lane. */
export const ANCHOR = { x: 0, y: TILE_H / 2 };
/** Between two cables where they leave the tile together, and between their turns. */
const EXIT_STEP = 0.14;
const TURN_STEP = 0.14;
/** Where the cable of a port that is not on this fabric ends. */
const STUB_END = 1.2;

export interface InteriorWire {
  fact: WiringFact;
  points: [number, number][];
}

export interface NodeWires {
  wires: InteriorWire[];
  /** Where the fabric cables leave the tile, side by side. */
  leaf: NodeBox;
  /** A whole bar; a thin line passing it is drawn with a gap. */
  nvswitch: NodeBox | null;
}

const at = (box: NodeBox) => box.y + box.h / 2;
const slotIndex = (id: string) => Number(id.replace(/\D/g, ""));

/** The attach heights of the NVLink pairs on each GPU: the farthest partner nearest the middle. */
function pairHeights(pairs: WiringFact[], gpus: NodeBox[]): Map<string, number> {
  const out = new Map<string, number>();
  gpus.forEach((box, g) => {
    for (const side of [-1, 1]) {
      const partners = pairs
        .flatMap((f) => {
          const a = slotIndex(f.from);
          const b = slotIndex(f.to);
          return a === g ? [b] : b === g ? [a] : [];
        })
        .filter((p) => (at(gpus[p]) - at(box)) * side > 0)
        .sort((a, b) => Math.abs(at(gpus[b]) - at(box)) - Math.abs(at(gpus[a]) - at(box)));
      const step = Math.min(0.2, (box.h * 0.32) / Math.max(1, partners.length - 1));
      partners.forEach((p, rank) => {
        out.set(`${g}:${p}`, at(box) + side * (Math.min(0.2, box.h * 0.14) + rank * step));
      });
    }
  });
  return out;
}

/** One polyline per NVLink pair beside the GPU column, short pairs inside, long ones outside. */
function pairWires(pairs: WiringFact[], gpus: NodeBox[]): InteriorWire[] {
  const heights = pairHeights(pairs, gpus);
  const lanes: [number, number][][] = [];
  const spans = pairs.map((fact) => {
    const a = slotIndex(fact.from);
    const b = slotIndex(fact.to);
    const ya = heights.get(`${a}:${b}`) ?? at(gpus[a]);
    const yb = heights.get(`${b}:${a}`) ?? at(gpus[b]);
    return { fact, a, b, ya, yb, top: Math.min(ya, yb), end: Math.max(ya, yb) };
  });
  spans.sort((p, q) => p.end - p.top - (q.end - q.top) || p.top - q.top);
  return spans.map(({ fact, a, b, ya, yb, top, end }) => {
    let lane = lanes.findIndex((taken) => taken.every(([t, e]) => end < t || top > e));
    if (lane < 0) lane = lanes.push([]) - 1;
    lanes[lane].push([top, end]);
    const x = COLUMN.lanes.x + lane * COLUMN.lanes.step;
    return {
      fact,
      points: [
        [gpus[a].x + gpus[a].w, ya],
        [x, ya],
        [x, yb],
        [gpus[b].x + gpus[b].w, yb],
      ],
    };
  });
}

/** The NVSwitch bar beside the GPUs. */
function barOf(gpus: NodeBox[]): NodeBox {
  const top = Math.min(...gpus.map(at)) - 0.4;
  const end = Math.max(...gpus.map(at)) + 0.3;
  return { ...COLUMN.bar, y: top, h: end - top };
}

/**
 * Each fabric cable runs to the tile's edge, turns into its own track and leaves beside the others
 * at the anchor. The outermost cable turns last, so no two cables cross.
 */
function bundle(cables: InteriorWire[]): NodeBox {
  cables.sort((a, b) => a.points[0][1] - b.points[0][1]);
  const n = cables.length;
  const above = cables.filter((c) => c.points[0][1] < ANCHOR.y).length;
  cables.forEach((cable, i) => {
    const [x, y] = cable.points[0];
    const exit = ANCHOR.y + (i - (n - 1) / 2) * EXIT_STEP;
    const turn = 0.12 + (i < above ? i : n - 1 - i) * TURN_STEP;
    cable.points = [
      [x, y],
      [turn, y],
      [turn, exit],
      [0, exit],
    ];
  });
  const h = Math.max(0, n - 1) * EXIT_STEP;
  return { x: 0, y: ANCHOR.y - h / 2, w: 0, h };
}

export function nodeWires(boxes: NodeBoxes, wiring: Wiring, ports: number[]): NodeWires {
  const wires: InteriorWire[] = [];
  const pairs: WiringFact[] = [];
  const toBar: WiringFact[] = [];
  const domain = (id: string) => boxes.domains.find((d) => d.id === slotIndex(id))!;

  for (const fact of wiring.facts) {
    const i = slotIndex(fact.from);
    if (fact.kind === "cable" || fact.kind === "stub") {
      const nic = boxes.nics[i];
      const y = nic.y + (nic.h * ((fact.port ?? 0) + 0.5)) / Math.max(1, ports[i]);
      const end = fact.kind === "cable" ? 0 : Math.min(STUB_END, nic.x - 0.3);
      wires.push({
        fact,
        points: [
          [nic.x, y],
          [end, y],
        ],
      });
    } else if (fact.kind === "pcie" && fact.to.startsWith("sw")) {
      const dot = boxes.switches.find((s) => s.id === fact.to)!;
      const nic = fact.from.startsWith("nic");
      const box = nic ? boxes.nics[i] : boxes.gpus[i];
      const x = nic ? box.x + box.w : box.x;
      const y = at(box);
      // A part off the dot's row branches from the dot's side, in the gap before its column.
      const cx = nic ? dot.x - 0.2 : dot.x + dot.w + 0.2;
      const side = nic ? dot.x : dot.x + dot.w;
      const points: [number, number][] =
        Math.abs(y - at(dot)) < 1e-6
          ? [
              [x, y],
              [side, y],
            ]
          : [
              [x, y],
              [cx, y],
              [cx, at(dot)],
              [side, at(dot)],
            ];
      wires.push({ fact, points });
    } else if (fact.kind === "pcie") {
      const box = fact.from.startsWith("nic") ? boxes.nics[i] : boxes.gpus[i];
      wires.push({
        fact,
        points: [
          [box.x + box.w, at(box)],
          [domain(fact.to).x, at(box)],
        ],
      });
    } else if (fact.kind === "disk") {
      const disk = boxes.disks[i];
      const d = domain(fact.to);
      const x = disk.x + disk.w / 2;
      wires.push({
        fact,
        points: [
          [x, disk.y],
          [x, d.y + d.h],
        ],
      });
    } else if (fact.kind === "socket") {
      const a = boxes.sockets.find((s) => s.id === slotIndex(fact.from));
      const b = boxes.sockets.find((s) => s.id === slotIndex(fact.to));
      if (a === undefined || b === undefined) continue;
      const x = a.x + a.w - 1.5;
      wires.push({
        fact,
        points: [
          [x, a.y + a.h],
          [x, b.y],
        ],
      });
    } else if (fact.to === "nvsw") toBar.push(fact);
    else pairs.push(fact);
  }

  wires.push(...pairWires(pairs, boxes.gpus));
  for (const fact of toBar) {
    const gpu = boxes.gpus[slotIndex(fact.from)];
    const y = at(gpu) - Math.min(0.28, gpu.h * 0.3);
    wires.push({
      fact,
      points: [
        [gpu.x + gpu.w, y],
        [COLUMN.bar.x, y],
      ],
    });
  }
  return {
    wires,
    leaf: bundle(wires.filter((w) => w.fact.kind === "cable")),
    nvswitch: toBar.length > 0 ? barOf(boxes.gpus) : null,
  };
}
