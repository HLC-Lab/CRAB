// The inside of one node in the scene map's tile as a wiring diagram: the parts
// (fabricSceneNodeBoxes.ts), one wire per fact of `nodeWiring` (fabricSceneNodeWires.ts) and the
// words (fabricSceneNodeLabels.ts), all inside the tile's own rectangle (16 x 10 world units, the
// bottom NAME_BAND kept for the node's name), plus the hit test and the hover cards. The left edge
// is the cable side. Pure: no canvas.

import { TILE_H, TILE_W } from "@/lib/fabricSceneLayout";
import { nodeBoxes, TITLE_H, type NodeBox, type NodeBoxes } from "@/lib/fabricSceneNodeBoxes";
import { nodeLabels, type InteriorLabel } from "@/lib/fabricSceneNodeLabels";
import { nodeWires, type NodeWires } from "@/lib/fabricSceneNodeWires";
import { type DiskPart, type NodeModel } from "@/lib/nodeLayout";
import { diskTitle, domainTitle, gpuTitle, nicTitle, nvswitchTitle } from "@/lib/nodeText";
import { nodeWiring, type Wiring } from "@/lib/nodeWiring";
import type { CardRow, HoverCard } from "@/lib/fabricMapCard";

export { ANCHOR, type InteriorWire } from "@/lib/fabricSceneNodeWires";
export type { InteriorLabel } from "@/lib/fabricSceneNodeLabels";
export type {
  InteriorDomain,
  InteriorGpu,
  InteriorNic,
  InteriorSocket,
  NodeBox,
} from "@/lib/fabricSceneNodeBoxes";

/** The strip along the top of the tile kept for the drawing's title. */
export const NAME_BAND = TITLE_H;

export interface Interior extends NodeBoxes, NodeWires {
  model: NodeModel;
  wiring: Wiring;
  sharedBy: number | null;
  /** The whole tile: the title strip and the parts. */
  chassis: NodeBox;
  labels: InteriorLabel[];
}

/**
 * Build the drawing of one node inside its tile. The same model always gives the same geometry (a
 * pure function); `sharedBy` is how many nodes use the node's network card.
 */
export function buildInterior(model: NodeModel, opts?: { sharedBy?: number | null }): Interior {
  const sharedBy = opts?.sharedBy ?? null;
  const wiring = nodeWiring(model);
  const boxes = nodeBoxes(model, wiring, sharedBy);
  const wires = nodeWires(
    boxes,
    wiring,
    model.nics.map((c) => c.ports.length),
  );
  return {
    model,
    wiring,
    sharedBy,
    chassis: { x: 0, y: 0, w: TILE_W, h: TILE_H },
    ...boxes,
    ...wires,
    labels: nodeLabels(model, wiring, boxes, wires, sharedBy),
  };
}

export interface InteriorHit {
  id: string;
  kind: "gpu" | "nic" | "numa" | "nvswitch" | "disk" | "switch";
}

/** What part of the interior is under a tile-local point, or null. */
export function interiorHit(interior: Interior, lx: number, ly: number): InteriorHit | null {
  const ch = interior.chassis;
  if (lx < ch.x || lx > ch.x + ch.w || ly < ch.y || ly > ch.y + ch.h) return null;
  const inside = (r: NodeBox) => lx >= r.x && lx <= r.x + r.w && ly >= r.y && ly <= r.y + r.h;
  for (const g of interior.gpus) {
    if (inside(g)) return { id: `gpu${g.index}`, kind: "gpu" };
  }
  // The dot is small: its hit area is a little wider than it is drawn.
  for (const s of interior.switches) {
    if (inside({ x: s.x - 0.12, y: s.y - 0.12, w: s.w + 0.24, h: s.h + 0.24 })) {
      return { id: s.id, kind: "switch" };
    }
  }
  for (const n of interior.nics) {
    if (inside(n)) return { id: `nic${n.index}`, kind: "nic" };
  }
  if (interior.nvswitch !== null && inside(interior.nvswitch)) {
    return { id: "nvsw", kind: "nvswitch" };
  }
  for (let i = 0; i < interior.disks.length; i++) {
    if (inside(interior.disks[i])) return { id: `disk${i}`, kind: "disk" };
  }
  for (const d of interior.domains) {
    if (inside(d)) return { id: `numa${d.id}`, kind: "numa" };
  }
  return null;
}

function titleCard(text: string): { title: string; rows: CardRow[] } {
  const lines = text.split("\n");
  return {
    title: lines[0] ?? "",
    rows: lines.slice(1).map((line) => {
      const m = /^([a-z][a-z ]*): (.*)$/i.exec(line);
      return m === null ? { label: "", value: line } : { label: m[1], value: m[2] };
    }),
  };
}

/** The hover card of a part of the interior (`gpu0`, `nic1`, `numa0`, `nvsw`, `disk0`), or null. */
export function interiorCard(
  interior: Interior,
  id: string,
  sharedBy: number | null,
): HoverCard | null {
  const model = interior.model;
  const shared = sharedBy ?? interior.sharedBy;
  let text: string | null = null;
  const group = interior.wiring.switches.find((s) => s.id === id);
  if (group !== undefined) {
    text = [
      "PCIe switch",
      `behind it: ${[
        ...group.gpus.map((g) => `GPU${model.gpus[g].index}`),
        ...group.nics.map((n) => model.nics[n].name),
      ].join(", ")}`,
    ].join("\n");
  } else if (id.startsWith("gpu")) {
    const key = id.slice(3);
    const g = model.gpus.find((x, i) => String(x.index) === key || String(i) === key);
    if (g !== undefined) text = gpuTitle(g);
  } else if (id.startsWith("nic")) {
    const key = id.slice(3);
    const c = model.nics.find((x, i) => String(x.index) === key || String(i) === key);
    if (c !== undefined) text = nicTitle(c, shared);
  } else if (id.startsWith("numa")) {
    const key = id.slice(4);
    const d = model.domains.find((x, i) => String(x.id) === key || String(i) === key);
    if (d !== undefined) text = domainTitle(model, d);
  } else if (id === "nvsw") {
    if (model.nvswitch !== null) text = nvswitchTitle(model);
  } else if (id.startsWith("disk")) {
    const key = id.slice(4);
    const k: DiskPart | undefined = model.disks.find((_, i) => String(i) === key);
    if (k !== undefined) text = diskTitle(model, k);
  }
  if (text === null) return null;
  const { title, rows } = titleCard(text);
  return { kind: "node", title, subtitle: "", rows, hosts: "" };
}
