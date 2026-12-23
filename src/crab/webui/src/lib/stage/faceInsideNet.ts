// The network cards and disks of an open node, and their wires. A card on a fabric port sits in the
// bottom row and its cables leave through the left edge, nested so none crosses another. On a GPU
// node a card or disk that only hangs off a CPU domain sits between the CPUs and the GPUs.
// Pure: no DOM.

import { formatGb, formatRate, layerName, type NicPart, type NodeModel } from "@/lib/nodeLayout";
import { diskTitle, nicTitle } from "@/lib/nodeText";
import { domainOf, type WiringFact } from "@/lib/nodeWiring";
import {
  cardOf,
  factsOf,
  lineOf,
  onFabric,
  shortPci,
  stack,
  wire,
  type Box,
  type Drawing,
  type TextRow,
} from "@/lib/stage/faceInsideDrawing";
import { stemOf } from "@/lib/stage/faceInsideGpu";
import { fitting } from "@/lib/stage/faceText";

/** `200 Gb/s InfiniBand`, shorter wordings after it; two ports are `2 × 200 Gb/s IB`. */
function rates(c: NicPart): string[] {
  const port = c.ports[0];
  if (port === undefined) return ["ports unknown"];
  const many = c.ports.length > 1 ? `${c.ports.length} × ` : "";
  const rate = many + (formatRate(port.rateMbps) || "rate unknown");
  return [`${rate} ${port.layer ?? ""}`.trim(), `${rate} ${layerName(port.layer)}`.trim(), rate];
}

const isDown = (c: NicPart) => c.ports.some((p) => p.up === false);

export interface Parts {
  /** Ids in the bottom row. */
  row: string[];
  /** Ids between the CPUs and the GPUs. */
  between: string[];
  /** The node's network cards are not known. */
  noNics: boolean;
  /** Cables that leave the tile. */
  cables: number;
  /** The parts between are one line high: there is little room, and no two share a domain. */
  oneLine: boolean;
}

const indexOf = (id: string) => Number(id.replace(/\D/g, ""));
const partOf = (model: NodeModel, id: string) =>
  id.startsWith("nic") ? model.nics[indexOf(id)] : model.disks[indexOf(id)];

export function netParts(d: Drawing): Parts {
  const { model, wiring, facts } = d;
  const behind = new Set(wiring.switches.flatMap((sw) => sw.nics));
  const gpuNode = model.gpus.length > 0;
  const onDomain = (numa: number | null) => gpuNode && domainOf(model, numa) !== null;
  const row: string[] = [];
  const between: string[] = [];
  model.nics.forEach((c, i) => {
    (!behind.has(i) && !onFabric(c) && onDomain(c.numa) ? between : row).push(`nic${i}`);
  });
  model.disks.forEach((k, i) => (onDomain(k.numa) ? between : row).push(`disk${i}`));
  const noNics = model.nics.length === 0;
  const assumed = noNics ? Math.min(8, facts.links?.count ?? 0) : 0;
  const domains = between.map((id) => partOf(model, id).numa);
  const oneLine = d.m.f <= 14 && new Set(domains).size === domains.length;
  return { row, between, noNics, cables: factsOf(d, "cable").length + assumed, oneLine };
}

/** Lines a card in the bottom row says under its name. */
function rowLines(d: Drawing, id: string): number {
  const i = indexOf(id);
  const unlinked = d.wiring.unlinked.has(id) ? 1 : 0;
  if (id.startsWith("disk")) return 1 + unlinked;
  const c = d.model.nics[i];
  const where = c.pci !== null || c.numa !== null ? 1 : 0;
  const shared = (d.facts.sharedBy ?? 0) > 1 && onFabric(c) ? 1 : 0;
  return 1 + where + unlinked + shared + (isDown(c) ? 1 : 0);
}

export function rowHeight(d: Drawing, parts: Parts): number {
  if (parts.row.length === 0 && !parts.noNics) return 0;
  const lines = Math.max(1, ...parts.row.map((id) => rowLines(d, id)));
  return lineOf(d.m.f) + lines * lineOf(d.m.s) + d.m.inset * 2;
}

export const betweenHeight = (d: Drawing, parts: Parts) =>
  (parts.oneLine ? 1 : 2) * lineOf(d.m.s) + 6;

/** Spread boxes of width `w` near their wished centres, inside `[x0, x1]`, none over another. */
function packed(centres: number[], w: number, x0: number, x1: number, gap: number): number[] {
  const order = centres.map((_, i) => i).sort((a, b) => centres[a] - centres[b]);
  const x = new Array<number>(centres.length);
  let floor = x0;
  for (const i of order) {
    x[i] = Math.max(floor, centres[i] - w / 2);
    floor = x[i] + w + gap;
  }
  let ceil = x1;
  for (const i of [...order].reverse()) {
    x[i] = Math.min(x[i], ceil - w);
    ceil = x[i] - gap;
  }
  return x;
}

export interface Ground {
  /** The column of each domain. */
  columns: Map<number, Box>;
  gpus: Box[];
  switches: Map<string, Box>;
  /** The row's span. */
  x0: number;
  x1: number;
}

/** The boxes of the bottom row, under their switch, else their domain, the unplaced last. */
export function drawRow(
  d: Drawing,
  parts: Parts,
  ground: Ground,
  y: number,
  h: number,
): Map<string, Box> {
  const { sheet, model, wiring } = d;
  const { f, s, gap, inset } = d.m;
  const { columns, switches, x0, x1 } = ground;
  const mid = (domain: number | null) => {
    const box = domain === null ? undefined : columns.get(domain);
    return box === undefined ? x1 : box.x + box.w / 2;
  };
  const wished = parts.row.map((id, k) => {
    const i = indexOf(id);
    const sw = id.startsWith("nic") ? wiring.switches.find((x) => x.nics.includes(i)) : undefined;
    if (sw !== undefined) {
      const box = switches.get(sw.id)!;
      return box.x + (box.w * (sw.nics.indexOf(i) + 1)) / (sw.nics.length + 1);
    }
    // The order among a domain's parts is kept by a hair.
    return mid(domainOf(model, partOf(model, id).numa)) + k * 0.01;
  });
  if (parts.noNics) wished.push(mid(model.domains[0]?.id ?? null) - 0.01);
  const count = wished.length;
  const w = Math.min(f * 12, (x1 - x0 - gap * (count - 1)) / Math.max(1, count));
  const xs = packed(wished, w, x0, x1, gap);
  const out = new Map<string, Box>();

  const card = (id: string, box: Box, rows: TextRow[], tone: "nic" | "edge", dashed: boolean) => {
    sheet.box(id, box.x, box.y, box.w, box.h, "panel", dashed ? null : tone, inset);
    if (dashed) sheet.unknownFrame(`${id}:frame`, box.x, box.y, box.w, box.h);
    const tall = rows.reduce((sum, r) => sum + lineOf(r.size), 0);
    stack(sheet, rows, box.x + box.w / 2, box.y + (box.h - tall) / 2, box.w - 8);
  };

  parts.row.forEach((id, k) => {
    const box = { x: xs[k], y, w, h };
    out.set(id, box);
    const i = indexOf(id);
    const room = box.w - 8;
    const rows: TextRow[] = [{ id: `${id}:name`, text: "", size: f, mono: true, strong: true }];
    const add = (piece: string, text: string, soft = false) => {
      if (text !== "") rows.push({ id: `${id}:${piece}`, text, size: s, soft });
    };
    if (id.startsWith("disk")) {
      const disk = model.disks[i];
      rows[0].text = disk.name;
      add("rate", disk.sizeGb === null ? "local disk" : `${formatGb(disk.sizeGb)} disk`);
    } else {
      const c = model.nics[i];
      rows[0].text = c.name;
      add("rate", fitting(rates(c), room, s));
      // Behind a switch no wire says which domain the card is on, so its words do.
      const behind = wiring.switches.some((x) => x.nics.includes(i));
      const numa = c.numa !== null && behind ? `NUMA ${c.numa}` : "";
      const pci = shortPci(c.pci);
      add("where", fitting([[pci, numa].filter(Boolean).join(" · "), pci || numa], room, s), true);
      if (isDown(c)) add("down", "down", true);
      const shared = d.facts.sharedBy ?? 0;
      if (shared > 1 && onFabric(c)) {
        add("shared", fitting([`shared by ${shared} nodes`, `shared by ${shared}`], room, s), true);
        // A second outline: the card belongs to the tray, not to this node alone.
        sheet.box(`${id}:tray`, box.x - 4, box.y - 4, box.w + 8, box.h + 8, "well", "nic", inset);
      }
    }
    const unlinked = wiring.unlinked.has(id);
    if (unlinked) add("unknown", fitting(["link not known", "no link"], room, s), true);
    card(id, box, rows, id.startsWith("nic") ? "nic" : "edge", unlinked);
  });

  if (parts.noNics) {
    const box = { x: xs[count - 1], y, w, h };
    out.set("nicx", box);
    const room = box.w - 8;
    const name = fitting(["network cards", "network"], room, f, "ui", true);
    const rows = [
      { id: "nicx:name", text: name, size: f, strong: true },
      { id: "nicx:unknown", text: "not known", size: s, soft: true },
    ];
    card("nicx", box, rows, "edge", true);
  }
  return out;
}

/** Cards and disks between the CPUs and the GPUs: left of their domain's first PCIe line. */
export function drawBetween(d: Drawing, parts: Parts, ground: Ground, y: number): Map<string, Box> {
  const { sheet, model } = d;
  const { s, gap, inset } = d.m;
  const out = new Map<string, Box>();
  const byDomain = new Map<number, string[]>();
  for (const id of parts.between) {
    const domain = domainOf(model, partOf(model, id).numa)!;
    byDomain.set(domain, [...(byDomain.get(domain) ?? []), id]);
  }
  for (const [domain, ids] of byDomain) {
    const column = ground.columns.get(domain)!;
    const first = ground.gpus.find((g) => g.x >= column.x - 1 && g.x < column.x + column.w);
    const right = first === undefined ? column.x + column.w : stemOf(first) - gap;
    const w = (right - column.x - gap * (ids.length - 1)) / ids.length;
    ids.forEach((id, k) => {
      const box = { x: column.x + k * (w + gap), y, w, h: betweenHeight(d, parts) };
      out.set(id, box);
      const room = w - 6;
      const i = indexOf(id);
      let name: string;
      let details: string[];
      if (id.startsWith("disk")) {
        const disk = model.disks[i];
        const size = disk.sizeGb === null ? "" : formatGb(disk.sizeGb);
        name = disk.name;
        details = size === "" ? ["local disk"] : [`${size} disk`, size];
      } else {
        const c = model.nics[i];
        name = c.name;
        details = isDown(c) ? [...rates(c).map((r) => `${r} · down`), "down"] : rates(c);
      }
      sheet.box(id, box.x, box.y, box.w, box.h, "panel", "edge", inset * 0.7);
      const rows = [{ id: `${id}:name`, text: name, size: s, mono: true, strong: true }];
      const detail = { id: `${id}:detail`, size: s, soft: true, mono: false, strong: false };
      if (parts.oneLine) {
        // Name and detail on the one line.
        const words = details.map((x) => `${name} · ${x}`);
        rows[0].text = fitting([...words, name], room, s, "mono", true);
      } else rows.push({ ...detail, text: fitting(details, room, s) });
      stack(sheet, rows, box.x + box.w / 2, box.y + 3, room);
    });
  }
  return out;
}

export function netCards(d: Drawing): void {
  const { info, model, facts } = d;
  model.nics.forEach((c, i) => info.cards.set(`nic${i}`, cardOf(nicTitle(c, facts.sharedBy))));
  model.disks.forEach((k, i) => info.cards.set(`disk${i}`, cardOf(diskTitle(model, k))));
}

/** The wires from a CPU domain down to a card or disk. */
export function drawDrops(
  d: Drawing,
  ground: Ground,
  between: Map<string, Box>,
  row: Map<string, Box>,
): void {
  const { gap, inset } = d.m;
  const gpuNode = d.model.gpus.length > 0;
  const drop = (fact: WiringFact) => {
    const domain = ground.columns.get(indexOf(fact.to));
    if (domain === undefined) return;
    const bottom = domain.y + domain.h;
    const near = between.get(fact.from);
    if (near !== undefined) {
      const x = near.x + near.w / 2;
      wire(d, fact, [x, bottom, x, near.y]);
      return;
    }
    const box = row.get(fact.from)!;
    const x = box.x + box.w / 2;
    const under = x > domain.x + inset && x < domain.x + domain.w - inset;
    if (!gpuNode && under) {
      wire(d, fact, [x, bottom, x, box.y]);
      return;
    }
    // Past a row of GPUs the wire takes the gutter at the domain's left edge.
    const lane = gpuNode ? domain.x - gap * 0.5 : domain.x + domain.w / 2;
    const turn = box.y - gap;
    wire(d, fact, [lane, bottom, lane, turn, x, turn, x, box.y]);
  };
  for (const fact of factsOf(d, "disk")) drop(fact);
  for (const fact of factsOf(d, "pcie")) {
    if (fact.from.startsWith("nic") && fact.to.startsWith("numa")) drop(fact);
  }
}

/**
 * The cables, from the foot of the row to the left edge: the rightmost takes the lowest track, the
 * leftmost upright and the lowest way out, so none crosses another. They leave side by side about
 * the middle of the edge, where the node's drop arrives.
 */
export function drawCables(d: Drawing, row: Map<string, Box>, floor: number, track: number): void {
  const { sheet, info, model, facts } = d;
  const { f, gap } = d.m;
  const cables: { x: number; y: number; fact: WiringFact | null; down: boolean }[] = [];
  for (const fact of factsOf(d, "cable")) {
    const box = row.get(fact.from)!;
    const c = model.nics[indexOf(fact.from)];
    const port = fact.port ?? 0;
    const x = box.x + (box.w * (port + 1)) / (c.ports.length + 1);
    cables.push({ fact, x, y: box.y + box.h, down: c.ports[port].up === false });
  }
  const unknown = row.get("nicx");
  if (unknown !== undefined) {
    const n = Math.min(8, facts.links?.count ?? 0);
    for (let i = 0; i < n; i += 1) {
      const x = unknown.x + (unknown.w * (i + 1)) / (n + 1);
      cables.push({ fact: null, x, y: unknown.y + unknown.h, down: true });
    }
  }
  cables.sort((a, b) => a.x - b.x);
  const n = cables.length;
  cables.forEach((c, i) => {
    const under = floor + gap * 0.5 + track * (i + 0.5);
    const up = f * 0.8 + (n - 1 - i) * track;
    const out = sheet.h / 2 + (i - (n - 1) / 2) * track;
    const points = [c.x, c.y, c.x, under, up, under, up, out, 0, out];
    const width = Math.max(2, f * 0.17);
    if (c.fact !== null) wire(d, c.fact, points, width, c.down);
    else {
      const id = `wire:nicx:leaf:${i}`;
      sheet.wire(id, points, "net", width, true);
      info.edges.push({ from: "nicx", to: "leaf", wire: id });
    }
  });
}

/** A port that is not on this fabric: a short line that ends in a bar. */
export function drawStubs(
  d: Drawing,
  between: Map<string, Box>,
  row: Map<string, Box>,
  gpuTop: number,
): void {
  const { f, gap } = d.m;
  for (const fact of factsOf(d, "stub")) {
    const box = between.get(fact.from) ?? row.get(fact.from)!;
    const c = d.model.nics[indexOf(fact.from)];
    const port = fact.port ?? 0;
    const x = box.x + (box.w * (port + 1)) / (c.ports.length + 1);
    const foot = box.y + box.h;
    // Above the GPUs the stub stops clear of them.
    const end = between.has(fact.from) ? Math.min(foot + gap, (foot + gpuTop) / 2) : foot + gap;
    const bar = f * 0.45;
    const down = c.ports[port].up === false;
    wire(d, fact, [x, foot, x, end, x - bar, end, x + bar, end], undefined, down);
  }
}
