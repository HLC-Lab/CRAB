// The network cards and disks of an open node, and their wires. A card on a fabric port sits in the
// bottom row and its cables leave through the left edge, nested so none crosses another. On a GPU
// node a card or disk that only hangs off its chip sits in the band where the PCIe lines run, between
// them. Pure: no DOM.

import { formatGb, formatRate, layerName, type NicPart, type NodeModel } from "@/lib/nodeLayout";
import { diskTitle, nicTitle } from "@/lib/nodeText";
import { domainOf, type WiringFact } from "@/lib/nodeWiring";
import {
  cardOf,
  factsOf,
  FACT,
  lineOf,
  onFabric,
  shortPci,
  SMALL,
  stack,
  wire,
  type Box,
  type Drawing,
  type TextRow,
} from "@/lib/stage/faceInsideDrawing";
import { stemOf } from "@/lib/stage/faceInsideGpu";
import { CABLE_PITCH, fitting, textWidth } from "@/lib/stage/faceText";

/** Between two cable tracks, at most. */
export const TRACK = 4.6;
/** The widest a card of the bottom row is drawn. */
const CARD_WIDTH = 150;
const CARD_GAP = 7;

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
  /** Ids in the PCIe band, between the chips and the GPUs. */
  between: string[];
  /** The node's network cards are not known. */
  noNics: boolean;
  /** Cables that leave the tile. */
  cables: number;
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
  const assumed = noNics ? Math.min(8, facts.links?.rates.length ?? 0) : 0;
  return { row, between, noNics, cables: factsOf(d, "cable").length + assumed };
}

export interface Ground {
  /** The box of each chip, `[x0, x1]` of its devices and the foot PCIe leaves it from. */
  chips: Box[];
  /** The chip of each domain. */
  chipOf: Map<number, number>;
  gpus: Box[];
  switches: Map<string, Box>;
  /** The row's span. */
  x0: number;
  x1: number;
}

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

/** The chip a part hangs off, or null when its domain is not known. */
function chipBox(d: Drawing, ground: Ground, numa: number | null): Box | null {
  const domain = domainOf(d.model, numa);
  const i = domain === null ? undefined : ground.chipOf.get(domain);
  return i === undefined ? null : ground.chips[i];
}

/** The lines a card of the bottom row says under its name. */
function cardRows(d: Drawing, id: string, room: number): TextRow[] {
  const { model, wiring, facts } = d;
  const i = indexOf(id);
  const rows: TextRow[] = [{ id: `${id}:name`, text: "", size: FACT, mono: true, strong: true }];
  const add = (piece: string, text: string, soft = false) => {
    if (text !== "") rows.push({ id: `${id}:${piece}`, text, size: SMALL, soft });
  };
  const numa = domainOf(model, partOf(model, id).numa);
  const at = numa === null ? "" : `NUMA ${numa}`;
  if (id.startsWith("disk")) {
    const disk = model.disks[i];
    rows[0].text = disk.name;
    add("rate", disk.sizeGb === null ? "local disk" : `${formatGb(disk.sizeGb)} disk`);
    add("where", at, true);
  } else {
    const c = model.nics[i];
    rows[0].text = c.name;
    add("rate", fitting(rates(c), room, SMALL));
    const pci = shortPci(c.pci);
    add("where", fitting([[pci, at].filter(Boolean).join(" · "), at, pci], room, SMALL), true);
    if (isDown(c)) add("down", "down", true);
    const shared = facts.sharedBy ?? 0;
    if (shared > 1 && onFabric(c)) {
      add(
        "shared",
        fitting([`shared by ${shared} nodes`, `shared by ${shared}`], room, SMALL),
        true,
      );
    }
  }
  if (wiring.unlinked.has(id))
    add("unknown", fitting(["link not known", "no link"], room, SMALL), true);
  return rows;
}

function drawCard(d: Drawing, id: string, box: Box, rows: TextRow[], dashed: boolean): void {
  const { sheet } = d;
  const tone = id.startsWith("nic") ? "nic" : "edge";
  sheet.box(id, box.x, box.y, box.w, box.h, "panel", dashed ? null : tone, 5);
  if (dashed) sheet.unknownFrame(`${id}:frame`, box.x, box.y, box.w, box.h);
  const tall = rows.reduce((sum, r) => sum + lineOf(r.size), 0);
  stack(sheet, rows, box.x + box.w / 2, box.y + Math.max(1, (box.h - tall) / 2), box.w - 8);
}

/** The boxes of the bottom row, under their switch, else their chip, the unplaced last. */
export function drawRow(d: Drawing, parts: Parts, ground: Ground, band: Box): Map<string, Box> {
  const { sheet, model, wiring, facts } = d;
  const { switches, x0, x1 } = ground;
  const mid = (numa: number | null) => {
    const box = chipBox(d, ground, numa);
    return box === null ? x1 : box.x + box.w / 2;
  };
  const wished = parts.row.map((id, k) => {
    const i = indexOf(id);
    const sw = id.startsWith("nic") ? wiring.switches.find((x) => x.nics.includes(i)) : undefined;
    if (sw !== undefined) {
      const box = switches.get(sw.id)!;
      return box.x + (box.w * (sw.nics.indexOf(i) + 1)) / (sw.nics.length + 1);
    }
    // The order among a chip's parts is kept by a hair.
    return mid(partOf(model, id).numa) + k * 0.01;
  });
  if (parts.noNics) wished.push((x0 + x1) / 2);
  const count = wished.length;
  const w = Math.min(CARD_WIDTH, (x1 - x0 - CARD_GAP * (count - 1)) / Math.max(1, count));
  const xs = packed(wished, w, x0, x1, CARD_GAP);
  const out = new Map<string, Box>();

  parts.row.forEach((id, k) => {
    const box = { x: xs[k], y: band.y, w, h: band.h };
    out.set(id, box);
    const c = id.startsWith("nic") ? model.nics[indexOf(id)] : null;
    // A second outline: the card belongs to the tray, not to this node alone.
    if (c !== null && (facts.sharedBy ?? 0) > 1 && onFabric(c)) {
      sheet.box(`${id}:tray`, box.x - 3, box.y - 3, box.w + 6, box.h + 6, "well", "nic", 5);
    }
    drawCard(d, id, box, cardRows(d, id, box.w - 8), wiring.unlinked.has(id));
  });

  if (parts.noNics) {
    const box = { x: xs[count - 1], y: band.y, w, h: band.h };
    out.set("nicx", box);
    const room = box.w - 8;
    const name = fitting(["network cards", "network"], room, FACT, "ui", true);
    const rows = [
      { id: "nicx:name", text: name, size: FACT, strong: true },
      { id: "nicx:unknown", text: "not known", size: SMALL, soft: true },
    ];
    drawCard(d, "nicx", box, rows, true);
  }
  return out;
}

/** The stretches of `[x0, x1]` clear of the upright wires at `stems`, the widest first. */
function freeStretches(stems: number[], x0: number, x1: number): { x: number; w: number }[] {
  const cuts = [x0 - 4, ...stems.filter((s) => s > x0 && s < x1).sort((a, b) => a - b), x1 + 4];
  return cuts
    .slice(1)
    .map((to, i) => ({ x: cuts[i] + 4, w: to - cuts[i] - 8 }))
    .sort((a, b) => b.w - a.w);
}

/** Cards and disks in the PCIe band, each between two PCIe lines of its chip. */
export function drawBetween(d: Drawing, parts: Parts, ground: Ground, band: Box): Map<string, Box> {
  const { sheet, model } = d;
  const out = new Map<string, Box>();
  const byChip = new Map<Box, string[]>();
  for (const id of parts.between) {
    const chip = chipBox(d, ground, partOf(model, id).numa)!;
    byChip.set(chip, [...(byChip.get(chip) ?? []), id]);
  }
  const stems = ground.gpus.map(stemOf);
  for (const [chip, ids] of byChip) {
    const free = freeStretches(stems, chip.x, chip.x + chip.w);
    // As many per stretch as needed, the widest stretches first.
    const per = Math.ceil(ids.length / free.length);
    ids.forEach((id, k) => {
      const stretch = free[Math.floor(k / per)];
      const share = Math.min(per, ids.length - Math.floor(k / per) * per);
      const w = Math.min(CARD_WIDTH, (stretch.w - CARD_GAP * (share - 1)) / share);
      const left = stretch.x + (stretch.w - share * w - (share - 1) * CARD_GAP) / 2;
      const box = { x: left + (k % per) * (w + CARD_GAP), y: band.y, w, h: band.h };
      out.set(id, box);
      const room = box.w - 6;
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
      // Two lines: the band has no room for a third. The domain stands by the name, or under it.
      const at = `NUMA ${domainOf(model, partOf(model, id).numa)}`;
      const titled = `${name} · ${at}`;
      const short = textWidth(titled, SMALL, "mono", true) > room;
      const rows: TextRow[] = [
        { id: `${id}:name`, text: short ? name : titled, size: SMALL, mono: true, strong: true },
        {
          id: `${id}:detail`,
          text: short ? at : fitting(details, room, SMALL),
          size: SMALL,
          soft: true,
        },
      ];
      sheet.box(id, box.x, box.y, box.w, box.h, "panel", "edge", 4);
      const tall = rows.length * lineOf(SMALL);
      stack(sheet, rows, box.x + box.w / 2, box.y + (box.h - tall) / 2, room);
    });
  }
  return out;
}

export function netCards(d: Drawing): void {
  const { info, model, facts } = d;
  model.nics.forEach((c, i) => info.cards.set(`nic${i}`, cardOf(nicTitle(c, facts.sharedBy))));
  model.disks.forEach((k, i) => info.cards.set(`disk${i}`, cardOf(diskTitle(model, k))));
}

/** The wires from a chip's foot down to a card or disk. */
export function drawDrops(
  d: Drawing,
  ground: Ground,
  between: Map<string, Box>,
  row: Map<string, Box>,
): void {
  const gpuNode = d.model.gpus.length > 0;
  const drop = (fact: WiringFact) => {
    const i = ground.chipOf.get(Number(fact.to.slice(4)));
    if (i === undefined) return;
    const chip = ground.chips[i];
    const foot = chip.y + chip.h;
    const near = between.get(fact.from);
    if (near !== undefined) {
      const x = near.x + near.w / 2;
      wire(d, fact, [x, foot, x, near.y]);
      return;
    }
    const box = row.get(fact.from)!;
    const x = box.x + box.w / 2;
    const under = x > chip.x + 5 && x < chip.x + chip.w - 5;
    if (!gpuNode && under) {
      wire(d, fact, [x, foot, x, box.y]);
      return;
    }
    // Past a row of GPUs the wire takes the gap between two of them, else the chip's left edge.
    const gaps = ground.gpus.map((g) => g.x - 4).filter((g) => g > chip.x && g < chip.x + chip.w);
    const lane = gpuNode
      ? (gaps.sort((a, b) => Math.abs(a - x) - Math.abs(b - x))[0] ?? chip.x + 4)
      : chip.x + chip.w / 2;
    const turn = box.y - 6;
    wire(d, fact, [lane, foot, lane, turn, x, turn, x, box.y]);
  };
  for (const fact of factsOf(d, "disk")) drop(fact);
  for (const fact of factsOf(d, "pcie")) {
    if (fact.from.startsWith("nic") && fact.to.startsWith("numa")) drop(fact);
  }
}

/**
 * The cables, from the foot of the row to the left edge: the rightmost takes the lowest track, the
 * leftmost upright and the lowest way out, so none crosses another. They leave side by side about
 * the middle of the edge, where the node's cables on the map arrive. A port that is down stops
 * short under its card: the map draws no line for it.
 */
export function drawCables(d: Drawing, row: Map<string, Box>, floor: number, bottom: number): void {
  const { sheet, info, model, facts } = d;
  const cables: { x: number; y: number; fact: WiringFact | null; down: boolean }[] = [];
  for (const fact of factsOf(d, "cable")) {
    const box = row.get(fact.from)!;
    const c = model.nics[indexOf(fact.from)];
    const port = fact.port ?? 0;
    const x = box.x + (box.w * (port + 1)) / (c.ports.length + 1);
    const y = box.y + box.h;
    if (c.ports[port].up === false) wire(d, fact, [x, y, x, floor + 3], 2, true);
    else cables.push({ fact, x, y, down: false });
  }
  const unknown = row.get("nicx");
  if (unknown !== undefined) {
    const n = Math.min(8, facts.links?.rates.length ?? 0);
    for (let i = 0; i < n; i += 1) {
      const x = unknown.x + (unknown.w * (i + 1)) / (n + 1);
      cables.push({ fact: null, x, y: unknown.y + unknown.h, down: true });
    }
  }
  cables.sort((a, b) => a.x - b.x);
  const n = cables.length;
  const track = Math.min(TRACK, (bottom - floor - 3) / Math.max(1, n));
  cables.forEach((c, i) => {
    const under = floor + 3 + track * (i + 0.5);
    const up = 8 + (n - 1 - i) * TRACK;
    const out = sheet.h * (0.5 + (i - (n - 1) / 2) * CABLE_PITCH);
    const points = [c.x, c.y, c.x, under, up, under, up, out, 0, out];
    if (c.fact !== null) wire(d, c.fact, points, 2, c.down);
    else {
      const id = `wire:nicx:leaf:${i}`;
      sheet.wire(id, points, "net", 2, true);
      info.edges.push({ from: "nicx", to: "leaf", wire: id });
    }
  });
}
