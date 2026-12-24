// The open face of a node tile: its wiring diagram, laid out once like a printed sheet. The bands
// (title, chips, GPUs, NVLink, PCIe switches, cards, cable tracks, the line saying where it all comes
// from) stand at the same places whatever is known, so a node whose facts arrive late keeps its
// shape; zooming only scales it. The parts are those of the node model and the wires are exactly the
// facts of `nodeWiring`, one each. What is not known is framed in dashes and said so.
// `faceInside{Cpu,Gpu,Net}.ts` draw the parts. Pure: no DOM.

import type { NodeModel } from "@/lib/nodeLayout";
import { originLine } from "@/lib/nodeText";
import { domainOf, nodeWiring } from "@/lib/nodeWiring";
import type { FaceFacts } from "@/lib/stage/face";
import { chipsOf, drawCpus, header, type Chip } from "@/lib/stage/faceInsideCpu";
import {
  factsOf,
  INSIDE_WIDTH,
  SMALL,
  wire,
  type Box,
  type Drawing,
} from "@/lib/stage/faceInsideDrawing";
import { drawGpus, drawNvlink, drawSwitches, stemOf } from "@/lib/stage/faceInsideGpu";
import { remember } from "@/lib/stage/faceInsideLight";
import {
  drawBetween,
  drawCables,
  drawDrops,
  drawRow,
  netCards,
  netParts,
  TRACK,
} from "@/lib/stage/faceInsideNet";
import { Sheet, TILE_ASPECT } from "@/lib/stage/faceText";
import type { FacePart } from "@/lib/stage/types";

export { linesOf, partAt, type PartLines } from "@/lib/stage/faceInsideLight";
export { INSIDE_WIDTH } from "@/lib/stage/faceInsideDrawing";

/** Between two chips, where the link between sockets runs. */
const CHIP_GAP = 28;
const GPU_GAP = 7;
const GPU_HEIGHT = 78;
const NVLINK_HEIGHT = 40;
const SWITCH_HEIGHT = 17;
const ROW_HEIGHT = 56;
/** Under the row: the cable tracks, then the line that says where the facts come from. */
const TRACKS_HEIGHT = 42;
const FOOT_HEIGHT = 18;
const CPU_TOP = 56;
/** The PCIe lines between the chips and the GPUs. */
const PCIE_HEIGHT = 38;

/** One chip over its GPUs, or the GPUs no domain names. */
interface Group {
  chip: Chip | null;
  gpus: number[];
}

function groupsOf(model: NodeModel): Group[] {
  const chips = chipsOf(model);
  const placed = new Set<number>();
  const groups: Group[] = chips.map((chip) => {
    const own = new Set(chip.domains.map((x) => x.id));
    // A node with no domain map has one chip, and every GPU stands under it.
    const gpus = model.gpus.flatMap((g, i) => {
      const domain = domainOf(model, g.numa);
      const here = chips.length === 1 || (domain !== null && own.has(domain));
      return here ? [i] : [];
    });
    gpus.sort((a, b) => (model.gpus[a].numa ?? 0) - (model.gpus[b].numa ?? 0) || a - b);
    gpus.forEach((i) => placed.add(i));
    return { chip, gpus };
  });
  const left = model.gpus.flatMap((_, i) => (placed.has(i) ? [] : [i]));
  if (left.length > 0) groups.push({ chip: null, gpus: left });
  return groups;
}

/** The span of each group across `[x0, x1]`: by its GPUs, by its domains on a node with none. */
function spansOf(groups: Group[], x0: number, x1: number): { x: number; w: number }[] {
  const weights = groups.map((g) => Math.max(g.gpus.length, g.chip?.domains.length ?? 0, 1));
  const total = weights.reduce((a, b) => a + b, 0);
  const free = x1 - x0 - CHIP_GAP * (groups.length - 1);
  let at = x0;
  return weights.map((weight) => {
    const span = { x: at, w: (free * weight) / total };
    at += span.w + CHIP_GAP;
    return span;
  });
}

function draw(model: NodeModel, facts: FaceFacts): FacePart[] {
  const w = INSIDE_WIDTH;
  const sheet = new Sheet(w, w / (facts.aspect ?? TILE_ASPECT), true);
  const d: Drawing = {
    sheet,
    info: { edges: [], sockets: new Map(), cards: new Map() },
    model,
    wiring: nodeWiring(model),
    facts,
  };
  const gpuNode = model.gpus.length > 0;
  const parts = netParts(d);

  const x0 = 12 + Math.max(4, parts.cables) * TRACK + 6;
  const x1 = w - 12;
  const groups = groupsOf(model);
  if (groups.length === 0) groups.push({ chip: null, gpus: [] });
  const spans = spansOf(groups, x0, x1);

  // ---- the bands, from the foot up: the chips take what is over
  const tracksEnd = sheet.h - FOOT_HEIGHT;
  const row = { x: x0, y: tracksEnd - TRACKS_HEIGHT - ROW_HEIGHT, w: x1 - x0, h: ROW_HEIGHT };
  const switches = { ...row, y: row.y - 8 - SWITCH_HEIGHT, h: SWITCH_HEIGHT };
  const nvlink = { ...row, y: switches.y - 2 - NVLINK_HEIGHT, h: NVLINK_HEIGHT };
  const gpuY = nvlink.y - GPU_HEIGHT;
  const cpuH = (gpuNode ? gpuY - PCIE_HEIGHT : row.y - 30) - CPU_TOP;

  header(d);
  const gpuBoxes: Box[] = [];
  const chips: Chip[] = [];
  const chipBoxes: Box[] = [];
  const chipOf = new Map<number, number>();
  groups.forEach((group, i) => {
    const span = spans[i];
    const inset = group.chip?.socket ? 5 : 0;
    const count = group.gpus.length;
    const each = (span.w - inset * 2 - GPU_GAP * (count - 1)) / Math.max(1, count);
    group.gpus.forEach((gpu, k) => {
      const x = span.x + inset + k * (each + GPU_GAP);
      gpuBoxes[gpu] = { x, y: gpuY, w: each, h: GPU_HEIGHT };
    });
    if (group.chip === null) return;
    for (const domain of group.chip.domains) chipOf.set(domain.id, chips.length);
    chips.push(group.chip);
    chipBoxes.push({ x: span.x, y: CPU_TOP, w: span.w, h: cpuH });
  });
  if (chips.length === 0) chipBoxes.push({ x: x0, y: CPU_TOP, w: x1 - x0, h: cpuH });
  drawCpus(d, chips, chipBoxes);

  drawGpus(d, gpuBoxes);
  const stems = d.wiring.switches.flatMap((sw) => sw.gpus.map((g) => stemOf(gpuBoxes[g])));
  drawNvlink(d, gpuBoxes, nvlink, stems);
  const boxes = drawSwitches(d, gpuBoxes, switches);
  const ground = { chips: chipBoxes, chipOf, gpus: gpuBoxes, switches: boxes, x0, x1 };
  const band = { ...row, y: CPU_TOP + cpuH + 1, h: PCIE_HEIGHT - 2 };
  const near = drawBetween(d, parts, ground, band);
  const cards = drawRow(d, parts, ground, row);
  netCards(d);

  // ---- the PCIe lines: from a chip's foot through a GPU to its switch, a card up to its switch
  for (const fact of factsOf(d, "pcie")) {
    const gpu = fact.from.startsWith("gpu") ? gpuBoxes[Number(fact.from.slice(3))] : null;
    if (fact.to.startsWith("sw")) {
      const sw = boxes.get(fact.to)!;
      if (gpu !== null) {
        wire(d, fact, [stemOf(gpu), gpu.y + gpu.h, stemOf(gpu), sw.y]);
        continue;
      }
      const card = cards.get(fact.from)!;
      const x = card.x + card.w / 2;
      const end = x > sw.x + 5 && x < sw.x + sw.w - 5 ? x : sw.x + sw.w / 2;
      const mid = (card.y + sw.y + sw.h) / 2;
      wire(d, fact, [x, card.y, x, mid, end, mid, end, sw.y + sw.h]);
      continue;
    }
    const at = chipOf.get(Number(fact.to.slice(4)));
    if (gpu !== null && at !== undefined) {
      const chip = chipBoxes[at];
      wire(d, fact, [stemOf(gpu), chip.y + chip.h, stemOf(gpu), gpu.y]);
    }
  }
  drawDrops(d, ground, near, cards);
  drawCables(d, cards, row.y + row.h, tracksEnd);

  sheet.text("head:source", originLine(model, facts.name), x0, sheet.h - 9, SMALL, x1 - x0, {
    tone: "soft",
  });
  remember(sheet.parts, d.info);
  return sheet.parts;
}

const drawn = new WeakMap<NodeModel, Map<string, FacePart[]>>();

/** The parts of an open node. The same model and facts give the same array: it is laid out once. */
export function insideOf(model: NodeModel, facts: FaceFacts): FacePart[] {
  let own = drawn.get(model);
  if (own === undefined) drawn.set(model, (own = new Map()));
  const key = JSON.stringify(facts);
  let parts = own.get(key);
  if (parts === undefined) own.set(key, (parts = draw(model, facts)));
  return parts;
}
