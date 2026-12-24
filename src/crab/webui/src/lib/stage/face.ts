// The face of a closed node tile: the more room the tile has, the more it says. Each size step is
// laid out at its own width in css px and only grows from there, so no text is ever under 11 px.
// Pure: no DOM, no canvas.

import { Sheet, TILE_ASPECT, shortName, stepOf, textWidth } from "@/lib/stage/faceText";
import type { FacePart } from "@/lib/stage/types";
import type { NodeModel } from "@/lib/nodeLayout";
import { ratesText } from "@/lib/nodeCables";
import { fabricLayer } from "@/lib/nodeWiring";

export interface FaceJob {
  id: string;
  name: string | null;
  user: string | null;
  /** How many nodes the job has. */
  nodes: number | null;
  /** Slurm's run time and time limit, as written (`4:18:35`, `1-00:00:00`). */
  elapsed: string | null;
  limit: string | null;
  /** The other jobs that share the node: one line each, on a large tile. */
  also?: string[];
}

export interface FaceHardware {
  sockets: number | null;
  /** Physical cores; Slurm's CPUs when nothing better is known. */
  cores: number | null;
  memGb: number | null;
  gpus: number;
  gpuName: string | null;
}

export interface FaceLinks {
  /** The Gb/s of each cable to the fabric, null when a port gives no rate. */
  rates: (number | null)[];
}

/** What is known of one node. A `null` is unknown and is not drawn. */
export interface FaceFacts {
  name: string;
  state: string | null;
  job: FaceJob | null;
  hardware: FaceHardware | null;
  links: FaceLinks | null;
  /** Nodes that use the same network card (CPU trays). */
  sharedBy: number | null;
  /** Width over height of the tile, from the layout. */
  aspect?: number;
}

export function hardwareOf(model: NodeModel): FaceHardware {
  const cores = model.domains.reduce((sum, d) => sum + d.cores, 0);
  return {
    sockets: model.sockets.length || null,
    cores: cores || model.cpus,
    memGb: model.totalMemKb === null ? null : Math.round(model.totalMemKb / 1048576),
    gpus: model.gpus.length,
    gpuName: model.gpus[0]?.name ?? null,
  };
}

/** The node's active ports on the fabric, or null when the node's cards are not known. */
export function linksOf(model: NodeModel): FaceLinks | null {
  const layer = fabricLayer(model);
  const ports = model.nics
    .flatMap((c) => c.ports)
    .filter((p) => p.layer === layer && p.up !== false);
  if (ports.length === 0) return null;
  const gbps = (mbps: number | null) => (mbps === null ? null : Math.round(mbps / 100) / 10);
  return { rates: ports.map((p) => gbps(p.rateMbps)) };
}

export function memoryText(gb: number): string {
  return gb >= 1024 ? `${Math.round((gb / 1024) * 10) / 10} TB` : `${gb} GB`;
}

/** `4 × H100 · 512 GB`, or `2 × 56 cores · 256 GB`. */
export function hardwareText(h: FaceHardware): string {
  const bits: string[] = [];
  if (h.gpus > 0) bits.push(`${h.gpus} × ${h.gpuName ?? "GPU"}`);
  else if (h.cores !== null) {
    bits.push(
      h.sockets !== null && h.sockets > 1 && h.cores % h.sockets === 0
        ? `${h.sockets} × ${h.cores / h.sockets} cores`
        : `${h.cores} cores`,
    );
  }
  if (h.memGb !== null) bits.push(memoryText(h.memGb));
  return bits.join(" · ");
}

export function linksText(links: FaceLinks, sharedBy: number | null): string {
  const shared = sharedBy !== null && sharedBy > 1 ? ` · shared by ${sharedBy}` : "";
  return `${ratesText(links.rates)}${shared}`;
}

interface Step {
  /** Css px of the tile this step is laid out at. */
  w: number;
  name: number;
  fact: number;
}

/** 44 the number, 80 the name, 120 the state and the job, 170 the hardware, 360 it as blocks. */
export const FACE_STEPS: readonly Step[] = [
  { w: 44, name: 11, fact: 11 },
  { w: 80, name: 11, fact: 11 },
  { w: 120, name: 16, fact: 11 },
  { w: 170, name: 16, fact: 12 },
  { w: 200, name: 20, fact: 12 },
  { w: 240, name: 20, fact: 12 },
  { w: 360, name: 24, fact: 14 },
  { w: 540, name: 28, fact: 16 },
  { w: 800, name: 34, fact: 18 },
];
const STEP_WIDTHS = FACE_STEPS.map((s) => s.w);

function drawFace(facts: FaceFacts, step: number): FacePart[] {
  const { w, name, fact } = FACE_STEPS[step];
  const sheet = new Sheet(w, w / (facts.aspect ?? TILE_ASPECT));
  const h = sheet.h;
  const state = facts.state ?? "state unknown";

  if (step === 0 || step === 1) {
    const text = step === 0 ? shortName(facts.name) : facts.name;
    sheet.text("face:name", text, w / 2, h / 2, name, w - 6, {
      font: "mono",
      strong: true,
      align: "center",
    });
    return sheet.parts;
  }
  const pad = Math.round(fact * 0.8);
  const line = Math.round(fact * 1.4);
  const room = w - 2 * pad;
  let y = pad + name * 0.6;
  // The state sits right of the name; under it when the two do not fit one line.
  const nameWide = textWidth(facts.name, name, "mono", true);
  const stateWide = textWidth(state, fact, "ui") + fact * 1.1;
  const oneLine = step >= 4 && nameWide + stateWide + fact <= room;
  sheet.text("face:name", facts.name, pad, y, name, oneLine ? room - stateWide : room, {
    font: "mono",
    strong: true,
  });
  if (!oneLine) y += name * 0.6 + line / 2 + 1;
  const dot = Math.round(fact * 0.6);
  const stateX = oneLine ? w - pad - stateWide : pad;
  sheet.box("face:dot", stateX, y - dot / 2, dot, dot, "state", null, dot / 2);
  sheet.text("face:state", state, stateX + dot + fact * 0.4, y, fact, room - dot - fact * 0.4, {
    tone: "soft",
  });
  y += oneLine ? name * 0.6 + line / 2 + fact * 0.2 : line;

  // From the bottom up: hardware and links, which the job's lines must not reach.
  const foot: [string, string][] = [];
  if (step >= 3 && facts.hardware !== null) {
    foot.push(["face:hardware", hardwareText(facts.hardware)]);
  }
  if (step >= 4 && facts.links !== null) {
    foot.push(["face:links", linksText(facts.links, facts.sharedBy)]);
  }
  const job = facts.job;
  const also = job?.also ?? [];
  // The words at the foot, which the job's lines must not reach.
  const floor = h - pad - foot.length * line;
  const written = () =>
    foot.forEach(([id, text], i) => {
      sheet.text(id, text, pad, h - pad - (foot.length - i - 0.5) * line, fact, room);
    });
  /** From 360 px the hardware is drawn under the job's lines, in place of the words. */
  const below = (from: number) => {
    const top = from - line / 2 + pad;
    if (step < 6 || !schematic(sheet, facts, fact, pad, top, h - pad - top)) written();
    return sheet.parts;
  };
  if (job === null) return below(y);
  const count = job.nodes === null ? "" : `${job.nodes} node${job.nodes === 1 ? "" : "s"}`;
  // A shared node says how many more jobs it runs, on the line of the first.
  const more = also.length > 0 ? ` +${also.length}` : "";
  const holder = (id: string) => [id, job.user ?? ""].filter(Boolean).join(" · ") + more;
  // On a small tile the word "job" would push the user's name off the end, then the number would cut
  // the name: the name stays whole and the number takes a line of its own, when there is one.
  const fits = (text: string) => textWidth(text, fact, "ui") <= room;
  const alone = job.user ? job.user + more : "";
  const forms = [holder(`job ${job.id}`), holder(String(job.id))];
  const who = forms.find(fits) ?? (alone && fits(alone) ? alone : `${job.id}${more}`);
  const rows: [string, string][] = [];
  const all = [who, count].filter(Boolean).join(" · ");
  if (fits(all)) rows.push(["face:job", all]);
  else if (who === alone) rows.push(["face:job", who], ["face:id", `job ${job.id}`]);
  else rows.push(["face:job", who], ["face:nodes", count]);
  if (who === alone && !fits(all)) rows.push(["face:nodes", count]);
  if (step >= 5 && job.name !== null) rows.push(["face:jobname", job.name]);
  if (step >= 4 && job.elapsed !== null) {
    const limit = job.limit === null ? "" : ` of ${job.limit}`;
    rows.push(["face:time", `${job.elapsed}${limit}`]);
  }
  if (step >= 6) also.forEach((line, i) => rows.push([`face:also${i}`, line]));
  for (const [id, text] of rows) {
    if (text === "" || y + fact * 0.5 > floor - 2) continue;
    sheet.text(id, text, pad, y, fact, room, id === "face:job" ? {} : { tone: "soft" });
    y += line;
  }
  return below(y);
}

/** A row of the schematic: boxes side by side, each with the first of its wordings that fits. */
interface Row {
  id: string;
  /** Share of the schematic's height. */
  weight: number;
  fill: "panel" | "memory";
  line: "edge" | "gpu" | "nic" | null;
  boxes: string[][];
}

/** The most boxes a row draws; a node with more says its count in words. */
const MOST = 8;

function rowsOf({ hardware, links, sharedBy }: FaceFacts): Row[] {
  if (hardware === null) return [];
  const rows: Row[] = [];
  const { sockets, cores, memGb, gpus, gpuName } = hardware;
  const n = sockets !== null && sockets <= MOST && (cores ?? 0) % sockets === 0 ? sockets : 1;
  if (cores !== null) {
    const each = `${cores / n} cores`;
    const boxes = Array.from({ length: n }, (_, i) =>
      sockets === null ? [each] : [`socket ${i} · ${each}`, each, `${cores / n}`],
    );
    rows.push({ id: "face:cpu", weight: 1.3, fill: "panel", line: "edge", boxes });
  }
  if (memGb !== null) {
    const memory = memoryText(memGb);
    const boxes = [[`${memory} memory`, memory]];
    rows.push({ id: "face:memory", weight: 1, fill: "memory", line: null, boxes });
  }
  if (gpus > 0) {
    const kind = gpuName ?? "GPU";
    const boxes =
      gpus <= MOST
        ? Array.from({ length: gpus }, (_, i) => [`GPU ${i} · ${kind}`, `GPU ${i}`, `${i}`])
        : [[`${gpus} × ${kind}`]];
    rows.push({ id: "face:gpu", weight: 1.6, fill: "panel", line: "gpu", boxes });
  }
  if (links !== null) {
    const shared = sharedBy !== null && sharedBy > 1 ? ` · shared by ${sharedBy}` : "";
    const boxes =
      links.rates.length <= MOST
        ? links.rates.map((r) => {
            const rate = r === null ? "link" : `${r} Gb/s`;
            return [`${rate}${shared}`, rate, ""];
          })
        : [[linksText(links, sharedBy)]];
    rows.push({ id: "face:link", weight: 1, fill: "panel", line: "nic", boxes });
  }
  return rows;
}

/** The node's hardware as blocks between `top` and `top + h`; false when there is no room. */
function schematic(
  sheet: Sheet,
  facts: FaceFacts,
  fact: number,
  pad: number,
  top: number,
  h: number,
): boolean {
  const rows = rowsOf(facts);
  const gap = Math.round(fact * 0.5);
  const total = rows.reduce((sum, r) => sum + r.weight, 0);
  const unit = (h - gap * (rows.length - 1)) / total;
  if (rows.length === 0 || rows.some((r) => unit * r.weight < fact * 1.3)) return false;
  let y = top;
  for (const row of rows) {
    const tall = unit * row.weight;
    const w = (sheet.w - 2 * pad - gap * (row.boxes.length - 1)) / row.boxes.length;
    row.boxes.forEach((words, i) => {
      const x = pad + i * (w + gap);
      sheet.box(`${row.id}${i}`, x, y, w, tall, row.fill, row.line, fact * 0.4);
      const text = words.find((s) => textWidth(s, fact, "ui") <= w - 6) ?? "";
      const centre = { align: "center" } as const;
      sheet.text(`${row.id}${i}:text`, text, x + w / 2, y + tall / 2, fact, w - 4, centre);
    });
    y += tall + gap;
  }
  return true;
}

/** Faces drawn, by facts and step. A map draws a few hundred; the bound is for a long session. */
const drawn = new Map<string, FacePart[]>();
const byFacts = new WeakMap<FaceFacts, FacePart[][]>();
const KEPT = 4096;

/** The parts of a closed tile `tileCssPx` wide. The same facts and step give the same array. */
export function faceOf(facts: FaceFacts, tileCssPx: number): FacePart[] {
  const step = stepOf(STEP_WIDTHS, tileCssPx);
  let own = byFacts.get(facts);
  if (own === undefined) byFacts.set(facts, (own = []));
  const known = own[step];
  if (known !== undefined) return known;
  // Below the step that shows a fact, two nodes that differ only in it share a face.
  const key = `${step}|${JSON.stringify(facts)}`;
  let parts = drawn.get(key);
  if (parts === undefined) {
    if (drawn.size >= KEPT) drawn.clear();
    drawn.set(key, (parts = drawFace(facts, step)));
  }
  own[step] = parts;
  return parts;
}
