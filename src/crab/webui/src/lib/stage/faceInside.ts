// The open face of a node tile: its wiring diagram, laid out like a datasheet. The parts are those of
// the node model and the wires are exactly the facts of `nodeWiring`, one each. CPU domains sit on
// top, one column per GPU below them, then NVLink, the PCIe switches, the network cards, and the
// cables leaving through the left edge. What is not known is framed in dashes and said so. Here the
// bands get their heights and columns; `faceInside{Cpu,Gpu,Net}.ts` draw them. Pure: no DOM.

import type { NodeModel } from "@/lib/nodeLayout";
import { domainOf, nodeWiring } from "@/lib/nodeWiring";
import type { FaceFacts } from "@/lib/stage/face";
import { cpuHeight, domainsOf, drawCpus, header } from "@/lib/stage/faceInsideCpu";
import {
  factsOf,
  lineOf,
  sizesOf,
  wire,
  type Box,
  type Drawing,
} from "@/lib/stage/faceInsideDrawing";
import {
  drawGpus,
  drawNvlink,
  drawSwitches,
  gpuHeight,
  nvlinkHeight,
  stemOf,
} from "@/lib/stage/faceInsideGpu";
import { remember } from "@/lib/stage/faceInsideLight";
import {
  betweenHeight,
  drawBetween,
  drawCables,
  drawDrops,
  drawRow,
  drawStubs,
  netCards,
  netParts,
  rowHeight,
} from "@/lib/stage/faceInsideNet";
import { Sheet, TILE_ASPECT, stepOf } from "@/lib/stage/faceText";
import type { FacePart } from "@/lib/stage/types";

export { linesOf, partAt, type PartLines } from "@/lib/stage/faceInsideLight";

/** Css px of the tile each step is laid out at, with its title and fact sizes there. */
export const INSIDE_STEPS = [
  { w: 900, title: 20, fact: 14 },
  { w: 1125, title: 23, fact: 15 },
  { w: 1400, title: 26, fact: 16 },
  { w: 1750, title: 30, fact: 17 },
  { w: 2200, title: 34, fact: 18 },
] as const;
const STEP_WIDTHS = INSIDE_STEPS.map((s) => s.w);

/** The width laid out when the caller does not say one. */
const DEFAULT_WIDTH = 1125;

/** A GPU's place in the row, and the CPU domain above it. */
interface Slot {
  gpu: number | null;
  domain: number | null;
}

/** One column per GPU under its domain, one for a domain without any, the unplaced GPUs last. */
function slotsOf(model: NodeModel): Slot[] {
  const every = (domain: number | null) => model.gpus.map((_, gpu): Slot => ({ gpu, domain }));
  // With the layout unknown, the one box of all cores spans every GPU.
  if (!model.domainsKnown) {
    const all = model.domains[0]?.id ?? null;
    return model.gpus.length > 0
      ? every(all)
      : model.domains.map((d) => ({ gpu: null, domain: d.id }));
  }
  const placed = new Set<number>();
  const slots: Slot[] = domainsOf(model).flatMap((d) => {
    const own = model.gpus.flatMap((g, i) => (domainOf(model, g.numa) === d.id ? [i] : []));
    own.forEach((i) => placed.add(i));
    return own.length > 0
      ? own.map((gpu): Slot => ({ gpu, domain: d.id }))
      : [{ gpu: null, domain: d.id }];
  });
  return [...slots, ...every(null).filter((s) => !placed.has(s.gpu!))];
}

/** The box of each slot's column, `x` and `w` only, wider gaps between domains and sockets. */
function columnsOf(model: NodeModel, slots: Slot[], x0: number, x1: number, gap: number) {
  const socketOf = new Map(model.domains.map((d) => [d.id, d.socket]));
  const socketGap = gap * 4.4;
  const before = slots.map((slot, i) => {
    if (i === 0) return 0;
    const last = slots[i - 1].domain;
    if (last !== null && slot.domain !== null) {
      if (socketOf.get(last) !== socketOf.get(slot.domain)) return socketGap;
      if (last === slot.domain) return gap;
    }
    return gap * 1.6;
  });
  const free = x1 - x0 - before.reduce((a, b) => a + b, 0);
  const w = free / Math.max(1, slots.length);
  let at = x0;
  return slots.map((_, i) => {
    at += before[i];
    const x = at;
    at += w;
    return { x, w };
  });
}

/** `grow` lays the drawing out on a larger sheet, for a node whose parts do not fit the step's. */
function draw(model: NodeModel, facts: FaceFacts, step: number, grow = 1): FacePart[] {
  const { title, fact } = INSIDE_STEPS[step];
  const w = INSIDE_STEPS[step].w * grow;
  const sheet = new Sheet(w, w / (facts.aspect ?? TILE_ASPECT));
  const m = sizesOf(title, fact);
  const { f, gap, inset } = m;
  const d: Drawing = {
    sheet,
    info: { edges: [], sockets: new Map(), cards: new Map() },
    model,
    wiring: nodeWiring(model),
    facts,
    m,
  };
  const gpuNode = model.gpus.length > 0;
  const parts = netParts(d);

  const track = Math.max(6, f * 0.45);
  const x0 = f + (parts.cables > 0 ? (parts.cables - 1) * track + f * 0.8 : 0);
  const x1 = w - f;
  const socketInset = model.sockets.length > 0 ? inset : 0;
  const slots = slotsOf(model);
  const across = columnsOf(model, slots, x0 + socketInset, x1 - socketInset, gap);

  // ---- heights: the least each band needs, then the spare shared out
  const top = header(d);
  const cpu = cpuHeight(model, m);
  const between = parts.between.length > 0 ? betweenHeight(d, parts) + gap * 1.5 : 0;
  const upperGap = gpuNode ? Math.max(f * 2, between) : 0;
  const gpuMin = gpuNode ? gpuHeight(d, Math.min(...across.map((c) => c.w))) : 0;
  const gpuAt: Box[] = [];
  slots.forEach((slot, i) => {
    if (slot.gpu !== null) gpuAt[slot.gpu] = { ...across[i], y: 0, h: gpuMin };
  });
  const nvH = gpuNode ? nvlinkHeight(d, gpuAt) : 0;
  const swH = d.wiring.switches.length > 0 ? lineOf(f) + 8 : 0;
  const swGap = swH > 0 ? gap * 1.5 : 0;
  const rowH = rowHeight(d, parts);
  const rowGap = rowH > 0 ? gap * 2 : 0;
  const trackH = parts.cables > 0 ? parts.cables * track + gap : 0;
  const fixed =
    top + cpu.min + upperGap + gpuMin + nvH + swGap + swH + rowGap + rowH + trackH + gap;
  const spare = sheet.h - fixed;
  // What is left of the cores past their smallest, or what the tile is short of.
  const room = cpu.cores + spare - f;
  if (room < -0.5) return draw(model, facts, step, (grow * (sheet.h - room + 2)) / sheet.h);
  const open = Math.max(0, spare);
  // Short of room only the cores give way.
  const share = spare < 0 ? 1 : gpuNode ? 0.65 : 0.85;
  const cores = Math.max(f, cpu.cores + spare * share);
  const cpuH = cpu.min - cpu.cores + cores;
  const gpuH = gpuNode ? gpuMin + open * 0.1 : 0;
  const gapAbove = upperGap + (gpuNode ? open * 0.1 : 0);
  const gapRow = rowGap + open * (gpuNode ? 0.15 : 0.15);

  const gpuY = top + cpuH + gapAbove;
  const nvY = gpuY + gpuH;
  const swY = nvY + nvH + swGap;
  const rowY = (gpuNode ? swY + swH : top + cpuH) + gapRow;

  // ---- the bands
  const columns = new Map<number, Box>();
  const domainY = top + (model.sockets.length > 0 ? lineOf(m.head) + inset * 2 : 0);
  const domainH = top + cpuH - socketInset - domainY;
  slots.forEach((slot, i) => {
    if (slot.domain === null) return;
    const have = columns.get(slot.domain);
    const x = have?.x ?? across[i].x;
    columns.set(slot.domain, { x, y: domainY, w: across[i].x + across[i].w - x, h: domainH });
  });
  drawCpus(d, columns, top, cpuH);

  const gpus = gpuAt.map((box) => ({ ...box, y: gpuY, h: gpuH }));
  drawGpus(d, gpus);
  const stems = d.wiring.switches.flatMap((sw) => sw.gpus.map((g) => stemOf(gpus[g])));
  drawNvlink(d, gpus, nvY, stems);
  const switches = drawSwitches(d, gpus, swY, swH);
  const ground = { columns, gpus, switches, x0, x1 };
  const near = drawBetween(d, parts, ground, top + cpuH + (gapAbove - betweenHeight(d, parts)) / 2);
  const row = drawRow(d, parts, ground, rowY, rowH);
  netCards(d);

  // ---- the PCIe lines: through a GPU from its domain to its switch, a card up to its switch
  for (const fact of factsOf(d, "pcie")) {
    const gpu = fact.from.startsWith("gpu") ? gpus[Number(fact.from.slice(3))] : null;
    if (fact.to.startsWith("sw")) {
      const sw = switches.get(fact.to)!;
      if (gpu !== null) {
        wire(d, fact, [stemOf(gpu), gpu.y + gpu.h, stemOf(gpu), sw.y]);
        continue;
      }
      const card = row.get(fact.from)!;
      const x = card.x + card.w / 2;
      const end = x > sw.x + inset && x < sw.x + sw.w - inset ? x : sw.x + sw.w / 2;
      const mid = (card.y + sw.y + sw.h) / 2;
      wire(d, fact, [x, card.y, x, mid, end, mid, end, sw.y + sw.h]);
      continue;
    }
    const domain = columns.get(Number(fact.to.slice(4)));
    if (gpu !== null && domain !== undefined) {
      wire(d, fact, [stemOf(gpu), domain.y + domain.h, stemOf(gpu), gpu.y]);
    }
  }
  drawDrops(d, ground, near, row);
  drawCables(d, row, rowY + rowH, track);
  drawStubs(d, near, row, gpuY);

  remember(sheet.parts, d.info);
  return sheet.parts;
}

const drawn = new WeakMap<NodeModel, Map<string, FacePart[]>>();

/**
 * The parts of an open node `tileCssPx` wide. The same model, facts and size step give the same
 * array, so a node is laid out once a step.
 */
export function insideOf(
  model: NodeModel,
  facts: FaceFacts,
  tileCssPx: number = DEFAULT_WIDTH,
): FacePart[] {
  const step = stepOf(STEP_WIDTHS, tileCssPx);
  let own = drawn.get(model);
  if (own === undefined) drawn.set(model, (own = new Map()));
  const key = `${step}|${JSON.stringify(facts)}`;
  let parts = own.get(key);
  if (parts === undefined) own.set(key, (parts = draw(model, facts, step)));
  return parts;
}
