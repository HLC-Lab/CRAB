// The top of an open node: its title block, then the chips (sockets) with their NUMA domains, cores
// and memory, and the link between them. PCIe leaves a chip at its foot, so a chip split in more
// domains keeps its devices under its whole width. Pure: no DOM.

import type { DomainPart, NodeModel, SocketPart } from "@/lib/nodeLayout";
import { domainTitle } from "@/lib/nodeText";
import { domainOf } from "@/lib/nodeWiring";
import { hardwareText, memoryText } from "@/lib/stage/face";
import {
  cardOf,
  factsOf,
  FACT,
  HEAD,
  INSET,
  lineOf,
  NAME,
  SMALL,
  wire,
  wireId,
  type Box,
  type Drawing,
} from "@/lib/stage/faceInsideDrawing";
import { fitting, textWidth, type Sheet } from "@/lib/stage/faceText";

const shortCpu = (name: string | null) =>
  name?.replace(/^(Intel|AMD)\s+/i, "").replace(/\s*@.*$/, "") ?? "";

/** Two lines: who and what the node is on the left, its job on the right. */
export function header(d: Drawing): void {
  const { sheet, model, facts } = d;
  const pad = 12;
  const w = sheet.w;
  const half = w / 2 - pad;
  const first = 22;
  const second = 42;
  sheet.text("head:name", facts.name, pad, first, NAME, half, { font: "mono", strong: true });

  const job =
    facts.job ??
    (model.job === null ? null : { ...model.job, nodes: null, elapsed: null, limit: null });
  if (job !== null) {
    const count = job.nodes === null ? "" : `${job.nodes} node${job.nodes === 1 ? "" : "s"}`;
    // A shared node: how many more jobs run on it (the node panel lists them).
    const others = "also" in job ? (job.also?.length ?? 0) : 0;
    const more = others > 0 ? `+${others} more job${others === 1 ? "" : "s"}` : "";
    const who = (id: string) => [id, job.user ?? "", count, more].filter(Boolean).join(" · ");
    const named = job.name ? [who(`job ${job.id} (${job.name})`)] : [];
    const words = fitting([...named, who(`job ${job.id}`)], half, HEAD, "ui", true);
    sheet.text("head:job", words, w - pad, first, HEAD, half, { align: "right", strong: true });
    const limit = job.limit === null ? "" : ` of ${job.limit}`;
    const time = job.elapsed === null ? "" : `${job.elapsed}${limit}`;
    sheet.text("head:time", time, w - pad, second, FACT, w * 0.3, {
      align: "right",
      tone: "soft",
    });
  }

  const dot = 7;
  sheet.box("head:dot", pad, second - dot / 2, dot, dot, "state", null, dot / 2);
  const bits = [facts.state ?? "state unknown"];
  if (facts.hardware !== null) bits.push(hardwareText(facts.hardware));
  if (model.gpus.length > 0 && facts.hardware?.cores) bits.push(`${facts.hardware.cores} cores`);
  if ((model.threadsPerCore ?? 1) > 1) bits.push(`${model.threadsPerCore} threads per core`);
  const x = pad + dot + 6;
  sheet.text("head:facts", bits.filter(Boolean).join(" · "), x, second, FACT, w * 0.68, {
    tone: "soft",
  });
}

/** The domains as they are drawn: by socket, then by number. */
export const domainsOf = (model: NodeModel): DomainPart[] =>
  [...model.domains].sort((a, b) => a.socket - b.socket || a.id - b.id);

/** What PCIe comes out of: a socket, or each domain where the sockets are not known. */
export interface Chip {
  socket: SocketPart | null;
  domains: DomainPart[];
}

export function chipsOf(model: NodeModel): Chip[] {
  const domains = domainsOf(model);
  if (model.domainsKnown && model.sockets.length > 0) {
    return [...model.sockets]
      .sort((a, b) => a.id - b.id)
      .map((socket) => ({ socket, domains: domains.filter((x) => x.socket === socket.id) }))
      .filter((c) => c.domains.length > 0);
  }
  return domains.map((x) => ({ socket: null, domains: [x] }));
}

/**
 * The domain that every device of a split chip reports, and the line that says so: without it the
 * other domain reads as having nothing.
 */
export function listedOn(model: NodeModel, chip: Chip): { domain: number; words: string } | null {
  if (chip.socket === null || chip.domains.length < 2) return null;
  const own = new Set(chip.domains.map((x) => x.id));
  const on = new Set<number>();
  const kinds = [
    ["GPUs", model.gpus],
    ["network cards", model.nics],
    ["disks", model.disks],
  ] as const;
  const named: string[] = [];
  for (const [kind, parts] of kinds) {
    const here = parts.map((p) => domainOf(model, p.numa)).filter((n) => n !== null && own.has(n));
    if (here.length === 0) continue;
    named.push(kind);
    for (const n of here) on.add(n!);
  }
  if (on.size !== 1) return null;
  const all = named.length > 1 ? `${named.slice(0, -1).join(", ")} and ${named.at(-1)}` : named[0];
  const part = chip.domains.length === 2 ? "half" : "domain";
  const text = `${all} are listed on this ${part}`;
  return { domain: [...on][0], words: text[0].toUpperCase() + text.slice(1) };
}

/** The words of `listedOn` on as many lines as `room` needs. */
function noteLines(words: string, room: number): string[] {
  if (textWidth(words, SMALL, "ui") <= room) return [words];
  const at = words.indexOf(" are listed");
  const second = words.slice(at + 1);
  return [words.slice(0, at), fitting([second, second.replace("are ", "")], room, SMALL)];
}

/**
 * Cores as a block of equal squares, as large as the room allows: of the blocks that large, the one
 * with the fewest places left empty, then the one shaped most like the room.
 */
function coreGrid(sheet: Sheet, id: string, count: number, area: Box, most: number): void {
  if (count <= 0 || area.w <= 0 || area.h <= 0) return;
  let best = { cols: 1, pitch: 0, empty: 0, off: 0 };
  for (let cols = 1; cols <= count; cols += 1) {
    const rows = Math.ceil(count / cols);
    const pitch = Math.min(most, area.w / cols, area.h / rows);
    const empty = cols * rows - count;
    const off = Math.abs(Math.log(cols / rows / (area.w / area.h)));
    const better =
      pitch > best.pitch + 0.5 ||
      (pitch > best.pitch - 0.5 &&
        (empty < best.empty || (empty === best.empty && off < best.off)));
    if (better) best = { cols, pitch, empty, off };
  }
  const { cols, pitch } = best;
  const side = pitch * 0.74;
  const left = area.x + (area.w - cols * pitch + (pitch - side)) / 2;
  const top = area.y + (area.h - Math.ceil(count / cols) * pitch + (pitch - side)) / 2;
  for (let i = 0; i < count; i += 1) {
    const x = left + (i % cols) * pitch;
    const y = top + Math.floor(i / cols) * pitch;
    sheet.box(`${id}:core${i}`, x, y, side, side, "cpu", null, side * 0.18);
  }
}

/** `note` is this domain's own lines; `noted` how many every domain of the chip leaves room for. */
function drawDomain(d: Drawing, domain: DomainPart, box: Box, note: string[], noted: number): void {
  const { sheet, info, model } = d;
  const id = `numa${domain.id}`;
  const known = model.domainsKnown;
  sheet.box(id, box.x, box.y, box.w, box.h, "panel", known ? "edge" : null, INSET);
  if (!known) sheet.unknownFrame(`${id}:frame`, box.x, box.y, box.w, box.h);
  const pad = Math.min(7, box.w * 0.08);
  const room = box.w - pad * 2;
  const name = known ? `NUMA ${domain.id}` : "All cores";
  const cores = `${domain.cores} ${known ? "cores" : "CPUs"}`;
  const first = box.y + 3 + lineOf(FACT) / 2;
  sheet.text(`${id}:title`, name, box.x + pad, first, FACT, room, { strong: true });
  // A narrow domain has no room for the count beside its name: it takes the cpu list's line.
  const beside = textWidth(name, FACT, "ui", true) + textWidth(cores, SMALL, "ui") + 8 <= room;
  if (beside) {
    const right = { align: "right", tone: "soft" } as const;
    sheet.text(`${id}:count`, cores, box.x + box.w - pad, first, SMALL, room, right);
  }
  const list = !known
    ? fitting(["NUMA layout unknown", "layout unknown"], room, SMALL)
    : fitting([`cpu ${domain.cpuList}`, domain.cpuList], room, SMALL, "mono");
  let y = first + (lineOf(FACT) + lineOf(SMALL)) / 2;
  sheet.text(`${id}:list`, beside ? list : cores, box.x + pad, y, SMALL, room, {
    tone: "soft",
    font: known && beside ? "mono" : "ui",
  });
  y += lineOf(SMALL) / 2;
  note.forEach((words, i) => {
    const at = y + lineOf(SMALL) * (i + 0.5);
    sheet.text(`${id}:note${i}`, words, box.x + pad, at, SMALL, room, {
      strong: true,
      tone: "soft",
    });
  });
  y += lineOf(SMALL) * noted;

  const memory = domain.memKb === null ? "" : memoryText(Math.round(domain.memKb / 1048576));
  const barH = memory === "" ? 0 : lineOf(FACT) + 1;
  const barY = box.y + box.h - barH - 4;
  const area = { x: box.x + pad, y: y + 3, w: room, h: barY - y - 6 };
  coreGrid(sheet, id, domain.cores, area, 30);
  info.cards.set(id, cardOf(domainTitle(model, domain)));
  if (memory === "") return;
  const mem = `mem${domain.id}`;
  sheet.box(mem, box.x + pad, barY, room, barH, "memory", null, 3);
  const words = fitting([`${memory} memory`, memory], room - 6, FACT);
  const centre = { align: "center" } as const;
  sheet.text(`${mem}:title`, words, box.x + box.w / 2, barY + barH / 2, FACT, room - 4, centre);
  info.cards.set(mem, {
    title: known ? `NUMA ${domain.id} memory` : "memory",
    rows: [
      { label: "memory", value: memory },
      { label: "source", value: domain.source },
    ],
  });
}

/** Each chip in its box, its domains side by side and even, and the link between two chips. */
export function drawCpus(d: Drawing, chips: Chip[], boxes: Box[]): void {
  const { sheet, info, model } = d;
  const headH = lineOf(HEAD) + 4;

  chips.forEach((chip, i) => {
    const box = boxes[i];
    const note = listedOn(model, chip);
    const socket = chip.socket;
    let inner = box;
    if (socket !== null) {
      const id = `socket${socket.id}`;
      sheet.box(id, box.x, box.y, box.w, box.h, "well", "edge", INSET + 1);
      const cores = `${socket.cores} cores`;
      const coresW = textWidth(cores, FACT, "ui") + 6;
      const room = box.w - 20 - coresW;
      const cpu = shortCpu(model.cpuModel);
      const names =
        cpu === ""
          ? [`socket ${socket.id}`]
          : [
              `socket ${socket.id} · ${cpu}`,
              `socket ${socket.id} · ${cpu.replace(/^Xeon\s+(Platinum|Gold)/, "Xeon")}`,
              `socket ${socket.id}`,
            ];
      const mid = box.y + headH / 2 + 1;
      const label = fitting(names, room, HEAD, "ui", true);
      sheet.text(`${id}:title`, label, box.x + 8, mid, HEAD, room, { strong: true });
      sheet.text(`${id}:cores`, cores, box.x + box.w - 8, mid, FACT, coresW, {
        align: "right",
        tone: "soft",
      });
      info.sockets.set(
        id,
        chip.domains.map((o) => `numa${o.id}`),
      );
      info.cards.set(id, {
        title: `socket ${socket.id}`,
        rows: [
          ...(model.cpuModel === null ? [] : [{ label: "CPU", value: model.cpuModel }]),
          { label: "cores", value: String(socket.cores) },
          { label: "NUMA domains", value: chip.domains.map((o) => o.id).join(", ") },
        ],
      });
      inner = {
        x: box.x + INSET,
        y: box.y + headH,
        w: box.w - INSET * 2,
        h: box.h - headH - INSET,
      };
    }
    const n = chip.domains.length;
    const w = (inner.w - INSET * (n - 1)) / n;
    const lines = note === null ? [] : noteLines(note.words, w - 14);
    chip.domains.forEach((domain, k) => {
      const at = { x: inner.x + k * (w + INSET), y: inner.y, w, h: inner.h };
      drawDomain(d, domain, at, note?.domain === domain.id ? lines : [], lines.length);
    });
  });

  if (chips.length === 0) {
    const [box] = boxes;
    sheet.box("cpux", box.x, box.y, box.w, box.h, "well", null, INSET);
    sheet.unknownFrame("cpux:frame", box.x, box.y, box.w, box.h);
    const centre = { align: "center", tone: "soft" } as const;
    sheet.text(
      "cpux:title",
      "CPU not known",
      box.x + box.w / 2,
      box.y + box.h / 2,
      HEAD,
      box.w,
      centre,
    );
  }

  for (const fact of factsOf(d, "socket")) {
    const a = chips.findIndex((c) => `socket${c.socket?.id}` === fact.from);
    const b = chips.findIndex((c) => `socket${c.socket?.id}` === fact.to);
    if (a < 0 || b < 0) continue;
    const from = boxes[a].x + boxes[a].w;
    const to = boxes[b].x;
    const mid = boxes[a].y + boxes[a].h / 2;
    wire(d, fact, [from, mid, to, mid], 4);
    const centre = { align: "center", tone: "soft" } as const;
    const id = `${wireId(fact)}:label`;
    sheet.text(id, fact.detail, (from + to) / 2, mid - 10, SMALL, to - from, centre);
  }
}
