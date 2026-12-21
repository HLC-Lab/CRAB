// The inside of one node in the scene map's tile: sockets, NUMA domains with their core grids and
// memory, GPUs with their NVLink mesh or NVSwitch bar, PCIe lines, NICs with a wire per port to the
// leaf anchor, and disks. Built from the node model (lib/nodeLayout.ts) and placed inside the tile's
// own rectangle (16 x 10 world units, the bottom NAME_BAND kept for the name). Pure: no canvas.
//
// Tile-local coordinates: x 0..16, y 0..10. The left edge is the cable side: the NICs sit there and
// an InfiniBand port's wire ends on ANCHOR. Everything else sits right of the NIC strip, above the
// name band. Nothing overlaps the name band.

import type { NodeDetailAnswer } from "@/api/types";
import { TILE_H, TILE_W } from "@/lib/fabricSceneLayout";
import {
  diskLabel,
  formatKb,
  type DiskPart,
  type DomainPart,
  type GpuPart,
  type NicPart,
  type NodeModel,
} from "@/lib/nodeLayout";
import { diskTitle, domainTitle, gpuTitle, nicTitle, nvswitchTitle } from "@/lib/nodeText";
import type { CardRow, HoverCard } from "@/lib/fabricMapCard";

/** The point on the tile's left edge where the InfiniBand ports of the node meet the leaf cable. */
export const ANCHOR = { x: 0, y: TILE_H / 2 };
/** The strip along the bottom of the tile kept clear for the node's name. */
export const NAME_BAND = 1.5;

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
}

export interface InteriorDomain extends NodeBox {
  id: number;
  cores: NodeBox[];
  mem: NodeBox;
}

export interface InteriorLink {
  kind: "nvlink" | "pcie" | "numa";
  /** Polylines in tile coordinates: each is `[x0, y0, x1, y1, ...]`. */
  segs: number[][];
}

export interface InteriorWire {
  layer: "ib" | "eth" | "other";
  /** Polyline in tile coordinates. */
  points: [number, number][];
  nic: number;
  port: number;
}

export interface Interior {
  model: NodeModel;
  sharedBy: number | null;
  chassis: NodeBox;
  sockets: NodeBox[];
  gpus: InteriorGpu[];
  nics: InteriorNic[];
  domains: InteriorDomain[];
  disks: NodeBox[];
  nvswitch: NodeBox | null;
  links: InteriorLink[];
  wires: InteriorWire[];
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

const CH_X = 0.24;
const CH_Y = 0.22;
const CH_W = TILE_W - 2 * CH_X;
const CH_H = TILE_H - NAME_BAND - CH_Y - 0.2;
const RIGHT_X0 = 3.0;
const RIGHT_X1 = CH_X + CH_W - 0.14;

function cubicPoints(
  p0: [number, number],
  p1: [number, number],
  p2: [number, number],
  p3: [number, number],
  steps = 10,
): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    const a = u * u * u;
    const b = 3 * u * u * t;
    const c = 3 * u * t * t;
    const d = t * t * t;
    out.push([
      clamp(a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], 0, TILE_W),
      clamp(a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1], 0, TILE_H),
    ]);
  }
  return out;
}

/**
 * Build the geometry of one node's interior inside its tile. The same model always gives the same
 * boxes (a pure function); `sharedBy` only reaches the hover cards through the returned interior.
 */
export function buildInterior(model: NodeModel, opts?: { sharedBy?: number | null }): Interior {
  const sharedBy = opts?.sharedBy ?? null;
  const chassis: NodeBox = { x: CH_X, y: CH_Y, w: CH_W, h: CH_H };
  const domainsIn = model.domains;

  // Sockets by their domain's `socket`, two rows when there are two.
  const socketIds: number[] = [];
  for (const s of model.sockets) if (!socketIds.includes(s.id)) socketIds.push(s.id);
  for (const d of domainsIn) if (!socketIds.includes(d.socket)) socketIds.push(d.socket);
  if (socketIds.length === 0) socketIds.push(0);
  const rows = socketIds.length;

  const bodyTop = CH_Y + 0.12;
  let bodyBottom = CH_Y + CH_H - 0.12;
  const disks: NodeBox[] = [];
  if (model.disks.length > 0) {
    const dh = 0.5;
    const dy = bodyBottom - dh;
    const area = RIGHT_X1 - RIGHT_X0;
    const n = model.disks.length;
    const gap = 0.14;
    const dw = Math.min(2.6, (area - (n - 1) * gap) / n);
    for (let i = 0; i < n; i++) {
      disks.push({ x: RIGHT_X0 + i * (dw + gap), y: dy, w: dw, h: dh });
    }
    bodyBottom = dy - 0.12;
  }
  const rowGap = 0.22;
  const rowH = Math.max(0.4, (bodyBottom - bodyTop - (rows - 1) * rowGap) / rows);

  const sockets: NodeBox[] = [];
  const domains: InteriorDomain[] = [];
  const gpus: InteriorGpu[] = new Array(model.gpus.length);
  const gpuDomain: number[] = new Array(model.gpus.length).fill(-1);

  const domainOfGpu = (g: GpuPart): number => {
    if (domainsIn.length === 0) return -1;
    if (g.numa !== null) {
      const i = domainsIn.findIndex((d) => d.id === g.numa);
      if (i >= 0) return i;
    }
    return 0;
  };
  const gpusByDomain: number[][] = domainsIn.map(() => []);
  model.gpus.forEach((g, i) => {
    const di = domainOfGpu(g);
    gpuDomain[i] = di;
    if (di >= 0) gpusByDomain[di].push(i);
  });

  const domGap = 0.22;
  socketIds.forEach((sid, r) => {
    const y = bodyTop + r * (rowH + rowGap);
    const socketDomains = domainsIn.map((d, i) => ({ d, i })).filter((x) => x.d.socket === sid);
    const list = socketDomains.length > 0 ? socketDomains : [];
    if (list.length === 0) return;
    const k = list.length;
    const availW = RIGHT_X1 - RIGHT_X0;
    const domW = (availW - (k - 1) * domGap) / k;
    sockets.push({ x: RIGHT_X0, y, w: availW, h: rowH });
    list.forEach(({ d, i }, j) => {
      const x = RIGHT_X0 + j * (domW + domGap);
      const box: NodeBox = { x, y, w: domW, h: rowH };
      const pad = 0.07;
      const headerH = Math.min(0.34, rowH * 0.14);
      const memH = Math.min(0.42, rowH * 0.15);
      const memY = y + rowH - memH - 0.06;
      const contentY0 = y + headerH + 0.05;
      const contentY1 = memY - 0.06;

      const gpuIds = gpusByDomain[i] ?? [];
      const m = gpuIds.length;
      let coresTop = contentY0;
      if (m > 0) {
        const gh = clamp((contentY1 - contentY0) * 0.4, 0.18, 1.05);
        const gGap = Math.min(0.14, (domW - 2 * pad) * 0.08);
        const gw = Math.max(0.05, (domW - 2 * pad - (m - 1) * gGap) / m);
        for (let q = 0; q < m; q++) {
          const gi = gpuIds[q];
          const gb: InteriorGpu = {
            x: x + pad + q * (gw + gGap),
            y: contentY0,
            w: gw,
            h: gh,
            index: model.gpus[gi].index,
          };
          gpus[gi] = gb;
        }
        coresTop = contentY0 + gh + 0.05;
      }

      const coreCount = Math.max(0, d.cores);
      const cores: NodeBox[] = [];
      if (coreCount > 0) {
        const areaW = Math.max(0.05, domW - 2 * pad);
        const areaH = Math.max(0.05, contentY1 - coresTop);
        let cols = Math.max(
          1,
          Math.min(coreCount, Math.round(Math.sqrt((coreCount * areaW) / areaH))),
        );
        let rowsC = Math.ceil(coreCount / cols);
        // Prefer a grid that does not leave a hole wider than a cell in the last row.
        if (rowsC > 1 && cols > 1 && cols - (coreCount % cols) > cols * 0.55) {
          const altCols = Math.ceil(coreCount / rowsC);
          if (altCols <= coreCount) cols = altCols;
        }
        rowsC = Math.ceil(coreCount / cols);
        const cw = areaW / cols;
        const ch = areaH / rowsC;
        const ix = Math.min(0.035, cw * 0.16);
        const iy = Math.min(0.035, ch * 0.16);
        for (let c = 0; c < coreCount; c++) {
          const col = c % cols;
          const row = Math.floor(c / cols);
          cores.push({
            x: x + pad + col * cw + ix,
            y: coresTop + row * ch + iy,
            w: Math.max(0.004, cw - 2 * ix),
            h: Math.max(0.004, ch - 2 * iy),
          });
        }
      }
      domains.push({
        ...box,
        id: d.id,
        cores,
        mem: { x: x + pad, y: memY, w: domW - 2 * pad, h: memH },
      });
    });
  });

  // NICs: side by side in the cable strip, each in its own x slice so a port wire names its card.
  const nics: InteriorNic[] = [];
  const nNic = model.nics.length;
  const nicTop = CH_Y + 0.18;
  const nicBottom = CH_Y + CH_H - 0.16;
  if (nNic > 0) {
    const availX = 2.35 - 0.35;
    const slice = availX / nNic;
    const gap = Math.min(0.08, slice * 0.14);
    const w = Math.max(0.04, slice - gap);
    const availH = nicBottom - nicTop;
    const gapY = Math.min(0.1, (availH * 0.1) / nNic);
    const h = Math.min(0.84, (availH - (nNic - 1) * gapY) / nNic);
    const y0 = nicTop + (availH - (nNic * h + (nNic - 1) * gapY)) / 2;
    model.nics.forEach((c, i) => {
      nics.push({
        x: 0.35 + i * slice + gap / 2,
        y: y0 + i * (h + gapY),
        w,
        h,
        index: c.index,
      });
    });
  }

  // NVSwitch bar, between the sockets.
  let nvswitch: NodeBox | null = null;
  if (model.nvswitch !== null) {
    const w = Math.min(4.6, (RIGHT_X1 - RIGHT_X0) * 0.38);
    const h = 0.5;
    nvswitch = {
      x: (RIGHT_X0 + RIGHT_X1) / 2 - w / 2,
      y: CH_Y + CH_H / 2 - h / 2,
      w,
      h,
    };
  }

  // Links
  const links: InteriorLink[] = [];
  const gpuBox = (i: number): InteriorGpu | undefined => gpus[i];
  if (nvswitch !== null) {
    const sw = nvswitch;
    gpus.forEach((g) => {
      if (g === undefined) return;
      const cx = g.x + g.w / 2;
      const above = g.y + g.h / 2 < sw.y + sw.h / 2;
      const y0 = above ? g.y + g.h : g.y;
      const y1 = above ? sw.y : sw.y + sw.h;
      const x1 = clamp(cx, sw.x + 0.08, sw.x + sw.w - 0.08);
      links.push({ kind: "nvlink", segs: [[cx, y0, x1, y1]] });
    });
  } else if (model.nvPairs.length > 0) {
    for (const p of model.nvPairs) {
      const a = gpuBox(p.a);
      const b = gpuBox(p.b);
      if (a === undefined || b === undefined) continue;
      const p0: [number, number] = [a.x + a.w / 2, a.y + a.h / 2];
      const p2: [number, number] = [b.x + b.w / 2, b.y + b.h / 2];
      const bow =
        (a.y === b.y ? -1 : a.y < b.y ? -1 : 1) * 0.35 * Math.min(1, Math.abs(p2[0] - p0[0]) / 1.5);
      const c: [number, number] = [(p0[0] + p2[0]) / 2, (p0[1] + p2[1]) / 2 + bow];
      const pts: number[] = [];
      for (let s = 0; s <= 8; s++) {
        const t = s / 8;
        const u = 1 - t;
        pts.push(
          clamp(u * u * p0[0] + 2 * u * t * c[0] + t * t * p2[0], 0, TILE_W),
          clamp(u * u * p0[1] + 2 * u * t * c[1] + t * t * p2[1], 0, TILE_H),
        );
      }
      links.push({ kind: "nvlink", segs: [pts] });
    }
  }
  // PCIe lines: each GPU to its domain, each NIC to the first domain on its socket.
  gpus.forEach((g, i) => {
    if (g === undefined) return;
    const di = gpuDomain[i];
    if (di < 0 || domains[di] === undefined) return;
    const d = domains[di];
    const cx = g.x + g.w / 2;
    const below = d.y + d.h / 2 > g.y + g.h / 2;
    const y0 = below ? g.y + g.h : g.y;
    const y1 = below ? d.y : d.y + d.h;
    links.push({ kind: "pcie", segs: [[cx, y0, cx, y1]] });
  });
  nics.forEach((n, i) => {
    if (domains.length === 0) return;
    const di = i < domains.length ? i : 0;
    const d = domains[di];
    const cy = n.y + Math.min(n.h / 2, 0.3);
    links.push({ kind: "pcie", segs: [[n.x + n.w, cy, d.x, cy]] });
  });
  // Cross-socket link (UPI): one line between the rows when there are two.
  if (rows > 1) {
    const top = sockets[0];
    const bot = sockets[1];
    if (top !== undefined && bot !== undefined) {
      const cx = (RIGHT_X0 + RIGHT_X1) / 2;
      links.push({
        kind: "numa",
        segs: [[cx, top.y + top.h, cx, bot.y]],
      });
    }
  }

  // Wires: one per port, from the card's top edge to the anchor (InfiniBand) or its own edge.
  const wires: InteriorWire[] = [];
  let otherIndex = 0;
  model.nics.forEach((c: NicPart, ni) => {
    const n = nics[ni];
    if (n === undefined) return;
    const k = c.ports.length;
    c.ports.forEach((port, pi) => {
      const x0 = clamp(n.x + n.w * ((pi + 0.5) / Math.max(1, k)), n.x, n.x + n.w);
      const start: [number, number] = [x0, n.y];
      const layer: InteriorWire["layer"] =
        port.layer === "InfiniBand" ? "ib" : port.layer === "Ethernet" ? "eth" : "other";
      let end: [number, number];
      if (layer === "ib") end = [ANCHOR.x, ANCHOR.y];
      else {
        const ey = clamp(8.9 - (otherIndex % 3) * 0.16, 0, TILE_H - 0.05);
        otherIndex += 1;
        end = [0, ey];
      }
      const c1: [number, number] = [clamp(start[0] - 0.8, 0, TILE_W), start[1]];
      const c2: [number, number] = [clamp(end[0] + 0.8, 0, TILE_W), end[1]];
      wires.push({
        layer,
        points: cubicPoints(start, c1, c2, end, 10),
        nic: c.index,
        port: pi,
      });
    });
  });

  return {
    model,
    sharedBy,
    chassis,
    sockets,
    gpus,
    nics,
    domains,
    disks,
    nvswitch,
    links,
    wires,
  };
}

/**
 * The opacity of the interior's text by the tile's width on screen: the text fades in as its size
 * reaches reading size (and never draws below 7 px).
 */
export function interiorWeights(tw: number): { text: number; font: number } {
  const raw = Math.min(13, (tw / TILE_W) * 0.5);
  const font = Math.max(7, raw);
  const x = clamp((raw - 9) / 3, 0, 1);
  return { text: x * x * (3 - 2 * x), font };
}

export interface InteriorHit {
  id: string;
  kind: "gpu" | "nic" | "numa" | "nvswitch" | "disk";
}

/** What part of the interior is under a tile-local point, or null. */
export function interiorHit(interior: Interior, lx: number, ly: number): InteriorHit | null {
  const ch = interior.chassis;
  if (lx < ch.x || lx > ch.x + ch.w || ly < ch.y || ly > ch.y + ch.h) return null;
  const inside = (r: NodeBox) => lx >= r.x && lx <= r.x + r.w && ly >= r.y && ly <= r.y + r.h;
  for (let i = interior.gpus.length - 1; i >= 0; i--) {
    const g = interior.gpus[i];
    if (g !== undefined && inside(g)) return { id: `gpu${g.index}`, kind: "gpu" };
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
  if (id.startsWith("gpu")) {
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

/** The label of a disk chip inside the tile (`nvme0n1 · 480 GB`). */
export function diskText(d: DiskPart): string {
  return diskLabel(d);
}

/** The memory line of a NUMA domain (`NUMA 0 · 40 cores · 128 GB`). */
export function domainMemoryText(model: NodeModel, d: DomainPart): string {
  const mem = d.memKb !== null ? formatKb(d.memKb) : "";
  return mem === "" ? `NUMA ${d.id}` : `NUMA ${d.id} · ${mem}`;
}

export type { NodeDetailAnswer };
