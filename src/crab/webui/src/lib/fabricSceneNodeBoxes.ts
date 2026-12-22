// Where the parts of one node go in its tile (16 x 10 world units): the network on the left, one row
// per NUMA domain, `NIC, PCIe switch, GPU, CPU domain` from left to right, so every wire is short
// and crosses no box. Rows are grouped in socket frames. Only boxes: wires and words are built from
// them (fabricSceneNodeWires.ts, fabricSceneNodeLabels.ts). Pure: no canvas.

import { TILE_W } from "@/lib/fabricSceneLayout";
import type { NodeModel } from "@/lib/nodeLayout";
import { domainOf, type Wiring } from "@/lib/nodeWiring";

export interface NodeBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface InteriorGpu extends NodeBox {
  index: number;
}
export interface InteriorNic extends NodeBox {
  index: number;
  /** A card another node of the tray uses too: it sits on the tile's edge. */
  shared: boolean;
}
export interface InteriorDomain extends NodeBox {
  id: number;
  cores: NodeBox[];
  /** The strip above the cores that carries the domain's words. */
  head: NodeBox;
}
export interface InteriorSocket extends NodeBox {
  id: number;
  cores: number;
}

export interface NodeBoxes {
  sockets: InteriorSocket[];
  domains: InteriorDomain[];
  gpus: InteriorGpu[];
  nics: InteriorNic[];
  switches: (NodeBox & { id: string })[];
  disks: NodeBox[];
}

/** The strip along the top of the tile that carries the drawing's title. */
export const TITLE_H = 1;
const BODY_TOP = TITLE_H + 0.05;
const BODY_BOTTOM = 9.8;
/** A part's row is never taller than this: a node with few parts sits in the middle. */
const SLOT_MAX = 2.4;
const SOCKET_HEAD = 0.5;
const SOCKET_PAD = 0.12;
const SOCKET_GAP = 0.55;
const DOMAIN_GAP = 0.14;
const DISK_WEIGHT = 0.7;
const BARE_H = 3;

export const COLUMN = {
  nic: { x: 2.9, w: 2.0 },
  sharedNic: { x: 0.35, w: 3.55 },
  dot: { x: 5.3, size: 0.24 },
  gpu: { x: 6.2, w: 2.2 },
  /** NVLink arcs and the NVSwitch bar. */
  lanes: { x: 8.62, step: 0.2 },
  bar: { x: 9.0, w: 0.14 },
  domain: { withGpus: 10.1, plain: 5.9, shared: 4.9, right: 15.3 },
  frameRight: TILE_W - 0.25,
};

interface Slot {
  gpu?: number;
  nic?: number;
  disk?: number;
}
interface Row {
  domain: number | null;
  socket: number | null;
  slots: Slot[];
}

/** The NUMA domain a NIC is drawn in: its own, else that of the GPUs it shares a switch with. */
function nicDomain(model: NodeModel, wiring: Wiring, i: number): number | null {
  const own = domainOf(model, model.nics[i].numa);
  if (own !== null) return own;
  const gpu = wiring.switches.find((s) => s.nics.includes(i))?.gpus[0];
  return gpu === undefined ? null : domainOf(model, model.gpus[gpu].numa);
}

/** GPU slots (each with the NIC behind its switch), then the other NICs, then the disks. */
function slotsOf(wiring: Wiring, gpus: number[], nics: number[], disks: number[]): Slot[] {
  const free = [...nics];
  const slots: Slot[] = gpus.map((gpu) => {
    const group = wiring.switches.find((s) => s.gpus.includes(gpu));
    const at = free.findIndex((n) => group?.nics.includes(n));
    return at < 0 ? { gpu } : { gpu, nic: free.splice(at, 1)[0] };
  });
  slots.push(...free.map((nic) => ({ nic })), ...disks.map((disk) => ({ disk })));
  return slots;
}

function rowsOf(model: NodeModel, wiring: Wiring): Row[] {
  const gpuDomain = model.gpus.map((g) => domainOf(model, g.numa));
  const nicAt = model.nics.map((_, i) => nicDomain(model, wiring, i));
  const diskAt = model.disks.map((d) => domainOf(model, d.numa));
  const indices = <T>(list: T[], value: T) => list.flatMap((v, i) => (v === value ? [i] : []));
  const rows: Row[] = [...model.domains]
    .sort((a, b) => a.socket - b.socket || a.id - b.id)
    .map((d) => {
      // With the layout unknown the one box of all cores holds the rows of every part.
      const at = model.domainsKnown ? d.id : null;
      const slots = slotsOf(
        wiring,
        indices<number | null>(gpuDomain, at),
        indices<number | null>(nicAt, at),
        indices<number | null>(diskAt, at),
      );
      // A domain with no part but a disk still has a slot of its own, above the disk.
      if (slots.every((x) => x.disk !== undefined)) slots.unshift({});
      return { domain: d.id, socket: model.sockets.length > 0 ? d.socket : null, slots };
    });
  const rest = slotsOf(
    wiring,
    indices<number | null>(gpuDomain, null),
    indices<number | null>(nicAt, null),
    indices<number | null>(diskAt, null),
  );
  if (model.domainsKnown && rest.length > 0) rows.push({ domain: null, socket: null, slots: rest });
  if (rows.length === 0 && rest.length > 0) {
    rows.push({ domain: null, socket: null, slots: rest });
  }
  return rows;
}

/**
 * The core dots of every domain, one per physical core, in rows under each domain's words. One pitch
 * for all of them, so a core is the same size everywhere and the counts compare by eye.
 */
function coreGrids(areas: { count: number; area: NodeBox }[]): NodeBox[][] {
  const fits = ({ count, area }: { count: number; area: NodeBox }, pitch: number) => {
    const cols = Math.floor(area.w / pitch);
    return cols > 0 && Math.ceil(count / cols) * pitch <= area.h;
  };
  let pitch = 0.42;
  while (pitch > 0.01 && !areas.every((a) => a.count <= 0 || fits(a, pitch))) pitch *= 0.94;
  return areas.map(({ count, area }) => {
    // Rows of equal length: 20 cores are 2 x 10, not 18 and 2.
    const widest = Math.max(1, Math.floor(area.w / pitch));
    const cols = Math.max(1, Math.ceil(count / Math.max(1, Math.ceil(count / widest))));
    const side = pitch * 0.66;
    return Array.from({ length: Math.max(0, count) }, (_, i) => ({
      x: area.x + (i % cols) * pitch,
      y: area.y + Math.floor(i / cols) * pitch,
      w: side,
      h: side,
    }));
  });
}

export function nodeBoxes(model: NodeModel, wiring: Wiring, sharedBy: number | null): NodeBoxes {
  const rows = rowsOf(model, wiring);
  const hasGpus = model.gpus.length > 0;

  // The height one slot gets once the frames and gaps are taken off.
  const gapBefore = (i: number): number => {
    if (i === 0) return rows[0].socket === null ? 0 : SOCKET_HEAD;
    const a = rows[i - 1];
    const b = rows[i];
    if (a.socket === b.socket) return DOMAIN_GAP;
    const closes = a.socket === null ? 0 : SOCKET_PAD;
    const opens = b.socket === null ? 0 : SOCKET_HEAD;
    return closes + SOCKET_GAP + opens;
  };
  const weight = (s: Slot) => (s.disk === undefined ? 1 : DISK_WEIGHT);
  const total = rows.reduce((a, r) => a + r.slots.reduce((b, s) => b + weight(s), 0), 0);
  const last = rows[rows.length - 1];
  const fixed =
    rows.reduce((a, _, i) => a + gapBefore(i), 0) +
    (last !== undefined && last.socket !== null ? SOCKET_PAD : 0);
  const room = BODY_BOTTOM - BODY_TOP - fixed;
  const unit = Math.max(0.1, Math.min(SLOT_MAX, room / Math.max(1, total)));

  const shares = (sharedBy ?? 0) > 1;
  const domainX = hasGpus
    ? COLUMN.domain.withGpus
    : shares
      ? COLUMN.domain.shared
      : COLUMN.domain.plain;
  const domainW = COLUMN.domain.right - domainX;
  const out: NodeBoxes = {
    sockets: [],
    domains: [],
    gpus: new Array(model.gpus.length),
    nics: new Array(model.nics.length),
    switches: [],
    disks: new Array(model.disks.length),
  };
  const nicY = new Array<number>(model.nics.length).fill(0);
  const gpuY = new Array<number>(model.gpus.length).fill(0);

  const grids: { count: number; area: NodeBox }[] = [];
  let y = BODY_TOP + Math.max(0, room - unit * total) / 2;
  rows.forEach((row, r) => {
    y += gapBefore(r);
    const top = y;
    let body = 0;
    for (const slot of row.slots) {
      const h = unit * weight(slot);
      const cy = y + h / 2;
      if (slot.gpu !== undefined) {
        const gh = Math.min(h - 0.1, 1.6);
        gpuY[slot.gpu] = cy;
        out.gpus[slot.gpu] = {
          ...COLUMN.gpu,
          y: cy - gh / 2,
          h: gh,
          index: model.gpus[slot.gpu].index,
        };
      }
      if (slot.nic !== undefined) {
        const card = model.nics[slot.nic];
        const shared = (sharedBy ?? 0) > 1 && card.ports.some((p) => p.layer === "InfiniBand");
        const column = shared ? COLUMN.sharedNic : COLUMN.nic;
        const nh = Math.min(h - 0.1, shared ? 1.7 : 1.3);
        nicY[slot.nic] = cy;
        out.nics[slot.nic] = { ...column, y: cy - nh / 2, h: nh, index: card.index, shared };
      }
      if (slot.disk !== undefined) {
        const dh = Math.min(h - 0.14, 0.55);
        out.disks[slot.disk] = {
          x: domainX + 0.4,
          y: y + 0.12,
          w: Math.min(3.4, domainW - 0.8),
          h: dh,
        };
      }
      // The domain's box covers the slots of its parts, not the disks under it.
      if (slot.disk === undefined) body += h;
      y += h;
    }
    const domain = model.domains.find((d) => d.id === row.domain);
    if (domain === undefined) return;
    // A domain nothing hangs off needs no more than its words and cores: it sits mid-way.
    const bare = row.slots.every((s) => s.gpu === undefined && s.nic === undefined);
    const height = bare ? Math.min(body, BARE_H) : body;
    const box = { x: domainX, y: top + (body - height) / 2, w: domainW, h: height };
    const headH = Math.min(0.6, Math.max(0.3, body * 0.32));
    const head = { x: box.x + 0.15, y: box.y + 0.06, w: box.w - 0.3, h: headH - 0.08 };
    out.domains.push({ ...box, id: domain.id, head, cores: [] });
    const area = { x: head.x, y: box.y + headH + 0.04, w: head.w, h: box.h - headH - 0.12 };
    grids.push({ count: domain.cores, area });
  });
  coreGrids(grids).forEach((cores, i) => (out.domains[i].cores = cores));

  // Socket frames around their rows.
  for (const socket of model.sockets) {
    const own = rows.flatMap((r, i) => (r.socket === socket.id ? [i] : []));
    if (own.length === 0) continue;
    const ids = own.map((i) => rows[i].domain);
    const boxes: NodeBox[] = out.domains.filter((d) => ids.includes(d.id));
    const disks = own.flatMap((i) =>
      rows[i].slots.flatMap((s) => (s.disk === undefined ? [] : [out.disks[s.disk]])),
    );
    const top = Math.min(...boxes.map((b) => b.y)) - SOCKET_HEAD;
    const end = Math.max(...[...boxes, ...disks].map((b) => b.y + b.h)) + SOCKET_PAD;
    out.sockets.push({
      id: socket.id,
      cores: socket.cores,
      x: domainX - 0.2,
      y: top,
      w: COLUMN.frameRight - domainX + 0.2,
      h: end - top,
    });
  }

  for (const s of wiring.switches) {
    const at = nicY[s.nics[0]] || gpuY[s.gpus[0]];
    const size = COLUMN.dot.size;
    out.switches.push({
      id: s.id,
      x: COLUMN.dot.x,
      y: at - size / 2,
      w: size,
      h: size,
    });
  }
  return out;
}
