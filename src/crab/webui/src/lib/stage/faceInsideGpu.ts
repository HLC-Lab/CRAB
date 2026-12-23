// The GPU row of an open node, the NVLink or NVSwitch under it, and the PCIe switches under that.
// Every GPU has one PCIe line straight through it: its domain above, its switch below. Pure: no DOM.

import { formatMib, type NodeModel } from "@/lib/nodeLayout";
import { gpuTitle, nvswitchTitle } from "@/lib/nodeText";
import { nvLinkText, type WiringFact } from "@/lib/nodeWiring";
import {
  cardOf,
  factsOf,
  lineOf,
  shortPci,
  wire,
  type Box,
  type Drawing,
  type Sizes,
} from "@/lib/stage/faceInsideDrawing";
import { fitting, textWidth } from "@/lib/stage/faceText";

/** Where on a GPU its PCIe line runs, as a share of its width. */
const STEM = 0.84;
export const stemOf = (gpu: Box) => gpu.x + gpu.w * STEM;

/** Whether the model name fits on the title's line of a GPU `w` wide. */
function beside(m: Sizes, name: string, kind: string, w: number): boolean {
  const room = w - 2 * Math.min(m.inset * 1.6, w * 0.08);
  return textWidth(name, m.head, "ui", true) + textWidth(kind, m.f, "ui") + m.f <= room;
}

const kindOf = (model: NodeModel, i: number) => model.gpus[i].name ?? "type unknown";

/** The least height of the GPU row, with GPUs `w` wide. */
export function gpuHeight(d: Drawing, w: number): number {
  const { model, m } = d;
  const under = model.gpus.some((g, i) => !beside(m, `GPU ${g.index}`, kindOf(model, i), w));
  const rows = lineOf(m.head) + (under ? lineOf(m.f) : 0) + lineOf(m.s) + lineOf(m.f);
  return rows + m.inset * 3;
}

function drawGpu(d: Drawing, i: number, box: Box): void {
  const { sheet, info, wiring } = d;
  const { f, s, head, inset } = d.m;
  const g = d.model.gpus[i];
  const id = `gpu${i}`;
  const line = wiring.unlinked.has(id) ? null : "gpu";
  sheet.box(id, box.x, box.y, box.w, box.h, "panel", line, inset);
  const pad = Math.min(inset * 1.6, box.w * 0.08);
  const room = box.w - pad * 2;
  let y = box.y + inset + lineOf(head) / 2;
  const name = `GPU ${g.index}`;
  sheet.text(`${id}:title`, name, box.x + pad, y, head, room, { strong: true });
  const kind = kindOf(d.model, i);
  if (beside(d.m, name, kind, box.w)) {
    const right = { align: "right", tone: "soft" } as const;
    sheet.text(`${id}:kind`, kind, box.x + box.w - pad, y, f, room, right);
    y += (lineOf(head) + lineOf(f)) / 2;
  } else {
    y += (lineOf(head) + lineOf(f)) / 2;
    sheet.text(`${id}:kind`, kind, box.x + pad, y, f, room, { tone: "soft" });
    y += (lineOf(f) + lineOf(s)) / 2;
  }
  const barY = box.y + box.h - inset - lineOf(f) - 4;
  const fits = () => y + lineOf(s) / 2 <= barY;
  const pci = shortPci(g.pci);
  if (pci !== "" && fits()) {
    const words = fitting([`PCI ${pci}`, pci], room, s, "mono");
    sheet.text(`${id}:pci`, words, box.x + pad, y, s, room, { font: "mono", tone: "soft" });
    y += lineOf(s);
  }
  if (wiring.unlinked.has(id)) {
    if (fits()) {
      const words = fitting(["link not known", "no link"], room, s);
      sheet.text(`${id}:unknown`, words, box.x + pad, y, s, room, { tone: "soft" });
    }
    sheet.unknownFrame(`${id}:frame`, box.x, box.y, box.w, box.h);
  }
  // Memory nobody reported says nothing: a bar reading "unknown" on every card is noise.
  if (g.memMib !== null) {
    sheet.box(`${id}:mem`, box.x + pad, barY, room, lineOf(f) + 4, "memory", null, inset * 0.6);
    const centre = { align: "center" } as const;
    const mid = barY + lineOf(f) / 2 + 2;
    sheet.text(`${id}:memory`, formatMib(g.memMib), box.x + box.w / 2, mid, f, room - 4, centre);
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
      const xa = gpus[a]?.x ?? a;
      const xb = gpus[b]?.x ?? b;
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

const laneStep = (m: Sizes) => Math.max(7, m.f * 0.5);
const barHeight = (m: Sizes) => Math.max(8, Math.round(m.f * 0.6));

/** The height of the NVLink band, its words under its lines. */
export function nvlinkHeight(d: Drawing, gpus: Box[]): number {
  const { f, gap } = d.m;
  const words = lineOf(f);
  if (d.model.nvswitch !== null) return gap + barHeight(d.m) + 4 + words;
  const pairs = pairFacts(d);
  if (pairs.length > 0) {
    return gap + (lanesOf(gpus, pairs).count - 1) * laneStep(d.m) + gap / 2 + words;
  }
  return d.model.nvOmitted ? words + gap : 0;
}

/** `NVLink · 6 links, 300 GB/s per pair`, shorter wordings after it. */
function meshWords(model: NodeModel): string[] {
  const counts = model.nvPairs.map((p) => Number(p.label.slice(2)));
  const low = Math.min(...counts);
  const high = Math.max(...counts);
  return low === high
    ? [`NVLink · ${nvLinkText(model, low)}`, `NVLink · ${low} per pair`, `NVLink ${low}`]
    : [`NVLink · ${low} to ${high} links per pair`, `NVLink ${low} to ${high}`];
}

/** NVLink from `y` down: a bar every GPU reaches, or one line per pair. */
export function drawNvlink(d: Drawing, gpus: Box[], y: number, stems: number[]): void {
  const { sheet, info, model } = d;
  const { f, gap } = d.m;
  if (gpus.length === 0) return;
  const left = Math.min(...gpus.map((b) => b.x));
  const right = Math.max(...gpus.map((b) => b.x + b.w));
  const free = widestFree(stems, left, right);
  const height = nvlinkHeight(d, gpus);
  const title = (words: string[], tone: "nvlink" | "soft") => {
    const text = fitting(words, free.w - 6, f, "ui", true);
    sheet.text(
      "nvlink:title",
      text,
      free.x + free.w / 2,
      y + height - lineOf(f) / 2,
      f,
      free.w - 4,
      {
        align: "center",
        strong: true,
        tone,
      },
    );
  };

  if (model.nvswitch !== null) {
    const top = y + gap;
    const barH = barHeight(d.m);
    // The bar is broken where a PCIe line passes, so the line is not read as joining it.
    const half = Math.max(5, f * 0.45);
    const spokes = factsOf(d, "nvlink").map((fact) => {
      const box = gpus[Number(fact.from.slice(3))];
      return { fact, x: box.x + box.w * 0.42 };
    });
    let from = left;
    for (const cut of [...stems, right + half].sort((a, b) => a - b)) {
      const to = cut - half;
      // A piece of bar no GPU reaches is not drawn.
      if (spokes.some((s) => s.x > from && s.x < to)) {
        sheet.box("nvsw", from, top, to - from, barH, "nvlink", null, 3);
      }
      from = cut + half;
    }
    for (const { fact, x } of spokes) wire(d, fact, [x, y, x, top], Math.max(3, f * 0.3));
    const label = model.nvswitch.label;
    title([`NVSwitch · every pair ${label}`, `NVSwitch ${label}`, label], "nvlink");
    info.cards.set("nvsw", cardOf(nvswitchTitle(model)));
    return;
  }

  const pairs = pairFacts(d);
  if (pairs.length === 0) {
    if (model.nvOmitted) title(["NVLink: too many pairs to draw, see the matrix"], "soft");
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
  for (const fact of pairs) {
    const a = Number(fact.from.slice(3));
    const b = Number(fact.to.slice(3));
    const lane = y + gap + lanes.of.get(`${a}:${b}`)! * laneStep(d.m);
    const xa = foot(a, b);
    const xb = foot(b, a);
    const width = Math.max(2, f * 0.13 * (1 + (fact.links ?? 1) / 4));
    wire(d, fact, [xa, y, xa, lane, xb, lane, xb, y], width);
  }
  title(meshWords(model), "nvlink");
  info.cards.set("nvlink", { title: "NVLink", rows: [{ label: "", value: meshWords(model)[0] }] });
}

/** A PCIe switch under the GPUs behind it. */
export function drawSwitches(d: Drawing, gpus: Box[], y: number, h: number): Map<string, Box> {
  const { sheet, info, model, wiring } = d;
  const { s, inset } = d.m;
  const out = new Map<string, Box>();
  for (const sw of wiring.switches) {
    const own = sw.gpus.map((g) => gpus[g]);
    const x = Math.min(...own.map((b) => b.x));
    const box = { x, y, w: Math.max(...own.map((b) => b.x + b.w)) - x, h };
    out.set(sw.id, box);
    sheet.box(sw.id, box.x, box.y, box.w, box.h, "panel", "pcie", inset * 0.7);
    const dist = sw.nics.map((n) => model.nics[n].dist ?? "")[0] ?? "";
    const words = dist === "" ? [] : [`PCIe switch · ${dist}`];
    const text = fitting([...words, "PCIe switch", "PCIe"], box.w - 8, s);
    const centre = { align: "center", tone: "soft" } as const;
    sheet.text(`${sw.id}:title`, text, box.x + box.w / 2, box.y + box.h / 2, s, box.w - 6, centre);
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
