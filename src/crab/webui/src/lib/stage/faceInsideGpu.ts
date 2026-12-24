// The GPU row of an open node, the NVLink or NVSwitch under it, and the PCIe switches under that.
// Every GPU has one PCIe line straight through it: its chip above, its switch below. Pure: no DOM.

import { formatMib, type NodeModel } from "@/lib/nodeLayout";
import { gpuTitle, nvswitchTitle } from "@/lib/nodeText";
import { domainOf, nvLinkText, type WiringFact } from "@/lib/nodeWiring";
import {
  cardOf,
  factsOf,
  FACT,
  HEAD,
  lineOf,
  shortPci,
  SMALL,
  wire,
  type Box,
  type Drawing,
} from "@/lib/stage/faceInsideDrawing";
import { fitting, textWidth } from "@/lib/stage/faceText";

/** Where on a GPU its PCIe line runs, as a share of its width. */
const STEM = 0.84;
export const stemOf = (gpu: Box) => gpu.x + gpu.w * STEM;

function drawGpu(d: Drawing, i: number, box: Box): void {
  const { sheet, info, wiring, model } = d;
  const g = model.gpus[i];
  const id = `gpu${i}`;
  const line = wiring.unlinked.has(id) ? null : "gpu";
  sheet.box(id, box.x, box.y, box.w, box.h, "panel", line, 5);
  const pad = Math.min(8, box.w * 0.08);
  const room = box.w - pad * 2;
  let y = box.y + 2 + lineOf(HEAD) / 2;
  const name = `GPU ${g.index}`;
  sheet.text(`${id}:title`, name, box.x + pad, y, HEAD, room, { strong: true });
  // A GPU nobody named is just a GPU: its title says it already.
  const kind = g.name ?? "";
  const titleW = textWidth(name, HEAD, "ui", true);
  if (kind !== "" && titleW + textWidth(kind, FACT, "ui") + 8 <= room) {
    const right = { align: "right", tone: "soft" } as const;
    sheet.text(`${id}:kind`, kind, box.x + box.w - pad, y, FACT, room, right);
    y += (lineOf(HEAD) + lineOf(SMALL)) / 2;
  } else if (kind !== "") {
    y += (lineOf(HEAD) + lineOf(SMALL)) / 2;
    sheet.text(`${id}:kind`, kind, box.x + pad, y, SMALL, room, { tone: "soft" });
    y += lineOf(SMALL);
  } else y += (lineOf(HEAD) + lineOf(SMALL)) / 2;

  const numa = domainOf(model, g.numa);
  const pci = shortPci(g.pci);
  const where = numa === null ? "" : `NUMA ${numa}`;
  const both = [where, pci].filter(Boolean).join(" · ");
  const rows =
    textWidth(both, SMALL, "mono") <= room
      ? [both]
      : [where, fitting([`PCI ${pci}`, pci], room, SMALL, "mono")];
  if (wiring.unlinked.has(id)) {
    rows.push(fitting(["link not known", "no link"], room, SMALL));
    sheet.unknownFrame(`${id}:frame`, box.x, box.y, box.w, box.h);
  }
  const barY = box.y + box.h - lineOf(FACT) - 4;
  let n = 0;
  for (const words of rows.filter(Boolean)) {
    // Memory has the foot of the box: a line that would run into it is in the card instead.
    if (y + lineOf(SMALL) / 2 > (g.memMib === null ? box.y + box.h : barY)) break;
    const piece = `${id}:where${n}`;
    sheet.text(piece, words, box.x + pad, y, SMALL, room, { font: "mono", tone: "soft" });
    y += lineOf(SMALL);
    n += 1;
  }
  // Memory nobody reported says nothing: a bar reading "unknown" on every card is noise.
  if (g.memMib !== null) {
    sheet.box(`${id}:mem`, box.x + pad, barY, room, lineOf(FACT) + 1, "memory", null, 3);
    const centre = { align: "center" } as const;
    const mid = barY + lineOf(FACT) / 2 + 1;
    sheet.text(`${id}:memory`, formatMib(g.memMib), box.x + box.w / 2, mid, FACT, room - 4, centre);
  }
  info.cards.set(id, cardOf(gpuTitle(g)));
}

export function drawGpus(d: Drawing, gpus: Box[]): void {
  gpus.forEach((box, i) => drawGpu(d, i, box));
}

/** The widest stretch of `[x0, x1]` clear of the upright wires at `stems`. */
function widestFree(stems: number[], x0: number, x1: number): { x: number; w: number } {
  const cuts = [x0, ...stems.filter((s) => s > x0 && s < x1).sort((a, b) => a - b), x1];
  const centre = (x0 + x1) / 2;
  let best = { x: x0, w: 0 };
  for (let i = 1; i < cuts.length; i += 1) {
    const w = cuts[i] - cuts[i - 1];
    // Of equal stretches the middle one, so a label does not hug an edge.
    const off = Math.abs((cuts[i] + cuts[i - 1]) / 2 - centre);
    const bestOff = Math.abs(best.x + best.w / 2 - centre);
    if (w > best.w + 1 || (w > best.w - 1 && off < bestOff)) best = { x: cuts[i - 1], w };
  }
  return best;
}

/** The lane of each NVLink pair under the GPUs: short pairs first, no two on one lane overlapping. */
function lanesOf(gpus: Box[], pairs: WiringFact[]) {
  const spans = pairs
    .map((f) => {
      const a = Number(f.from.slice(3));
      const b = Number(f.to.slice(3));
      const xa = gpus[a].x;
      const xb = gpus[b].x;
      return { key: `${a}:${b}`, lo: Math.min(xa, xb), hi: Math.max(xa, xb) };
    })
    .sort((p, q) => p.hi - p.lo - (q.hi - q.lo) || p.lo - q.lo);
  const taken: { lo: number; hi: number }[][] = [];
  const of = new Map<string, number>();
  for (const span of spans) {
    let lane = taken.findIndex((row) => row.every((r) => span.hi < r.lo || span.lo > r.hi));
    if (lane < 0) lane = taken.push([]) - 1;
    taken[lane].push(span);
    of.set(span.key, lane);
  }
  return { of, count: taken.length };
}

const pairFacts = (d: Drawing) => factsOf(d, "nvlink").filter((x) => x.to !== "nvsw");

/** `NVLink · 6 links, 300 GB/s per pair`, shorter wordings after it. */
function meshWords(model: NodeModel): string[] {
  const counts = model.nvPairs.map((p) => Number(p.label.slice(2)));
  const low = Math.min(...counts);
  const high = Math.max(...counts);
  return low === high
    ? [`NVLink · ${nvLinkText(model, low)}`, `NVLink · ${low} per pair`, `NVLink ${low}`]
    : [`NVLink · ${low} to ${high} links per pair`, `NVLink ${low} to ${high}`];
}

/** NVLink in `band`: a bar every GPU reaches, or one line per pair, its words under it. */
export function drawNvlink(d: Drawing, gpus: Box[], band: Box, stems: number[]): void {
  const { sheet, info, model } = d;
  if (gpus.length === 0) return;
  const { y } = band;
  const left = Math.min(...gpus.map((b) => b.x));
  const right = Math.max(...gpus.map((b) => b.x + b.w));
  const free = widestFree(stems, left, right);
  const title = (words: string[], tone: "nvlink" | "soft") => {
    const text = fitting(words, free.w - 6, FACT, "ui", true);
    const x = free.x + free.w / 2;
    const at = y + band.h - lineOf(FACT) / 2;
    sheet.text("nvlink:title", text, x, at, FACT, free.w - 4, {
      align: "center",
      strong: true,
      tone,
    });
  };

  if (model.nvswitch !== null) {
    const top = y + 7;
    // The bar is broken where a PCIe line passes, so the line is not read as joining it.
    const half = 5;
    const spokes = factsOf(d, "nvlink").map((fact) => {
      const box = gpus[Number(fact.from.slice(3))];
      return { fact, x: box.x + box.w * 0.42 };
    });
    let from = left;
    for (const cut of [...stems, right + half].sort((a, b) => a - b)) {
      const to = cut - half;
      // A piece of bar no GPU reaches is not drawn.
      if (spokes.some((s) => s.x > from && s.x < to)) {
        sheet.box("nvsw", from, top, to - from, 8, "nvlink", null, 3);
      }
      from = cut + half;
    }
    for (const { fact, x } of spokes) wire(d, fact, [x, y, x, top], 3.5);
    const label = model.nvswitch.label;
    title([`NVSwitch · every pair ${label}`, `NVSwitch ${label}`, label], "nvlink");
    info.cards.set("nvsw", cardOf(nvswitchTitle(model)));
    return;
  }

  const pairs = pairFacts(d);
  if (pairs.length === 0) {
    if (model.nvOmitted) {
      title(["NVLink: too many pairs to draw, see the matrix", "NVLink: see matrix"], "soft");
    }
    return;
  }
  const lanes = lanesOf(gpus, pairs);
  const partners = new Map<number, number[]>();
  for (const { a, b } of model.nvPairs) {
    partners.set(a, [...(partners.get(a) ?? []), b]);
    partners.set(b, [...(partners.get(b) ?? []), a]);
  }
  // Each pair has its own foot on each GPU, in the order the partners stand.
  const foot = (g: number, to: number) => {
    const own = [...partners.get(g)!].sort((a, b) => gpus[a].x - gpus[b].x);
    return gpus[g].x + gpus[g].w * (0.08 + (0.66 * (own.indexOf(to) + 0.5)) / own.length);
  };
  // The lanes share the room over the words.
  const step = Math.min(6, (band.h - lineOf(FACT) - 6) / Math.max(1, lanes.count - 1));
  for (const fact of pairs) {
    const a = Number(fact.from.slice(3));
    const b = Number(fact.to.slice(3));
    const lane = y + 5 + lanes.of.get(`${a}:${b}`)! * step;
    const xa = foot(a, b);
    const xb = foot(b, a);
    // Never so wide that two lanes touch.
    const width = Math.min(1.4 + (fact.links ?? 1) / 4, step * 0.6);
    wire(d, fact, [xa, y, xa, lane, xb, lane, xb, y], width);
  }
  title(meshWords(model), "nvlink");
  info.cards.set("nvlink", { title: "NVLink", rows: [{ label: "", value: meshWords(model)[0] }] });
}

/** A PCIe switch under the GPUs behind it. */
export function drawSwitches(d: Drawing, gpus: Box[], band: Box): Map<string, Box> {
  const { sheet, info, model, wiring } = d;
  const out = new Map<string, Box>();
  for (const sw of wiring.switches) {
    const own = sw.gpus.map((g) => gpus[g]);
    const x = Math.min(...own.map((b) => b.x));
    const box = { x, y: band.y, w: Math.max(...own.map((b) => b.x + b.w)) - x, h: band.h };
    out.set(sw.id, box);
    sheet.box(sw.id, box.x, box.y, box.w, box.h, "panel", "pcie", 4);
    const dist = sw.nics.map((n) => model.nics[n].dist ?? "")[0] ?? "";
    const words = dist === "" ? [] : [`PCIe switch · ${dist}`];
    const text = fitting([...words, "PCIe switch", "PCIe"], box.w - 8, SMALL);
    const centre = { align: "center", tone: "soft" } as const;
    const mid = box.y + box.h / 2;
    sheet.text(`${sw.id}:title`, text, box.x + box.w / 2, mid, SMALL, box.w - 6, centre);
    const members = [
      ...sw.gpus.map((g) => `GPU${model.gpus[g].index}`),
      ...sw.nics.map((n) => model.nics[n].name),
    ];
    info.cards.set(sw.id, {
      title: "PCIe switch",
      rows: [
        { label: "behind it", value: members.join(", ") },
        ...(dist === "" ? [] : [{ label: "distance", value: dist }]),
      ],
    });
  }
  return out;
}
