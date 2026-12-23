// The top of an open node: its title block, then the sockets with their NUMA domains, cores and
// memory, and the link between sockets. Pure: no DOM.

import type { DomainPart, NodeModel } from "@/lib/nodeLayout";
import { domainTitle, probeLine } from "@/lib/nodeText";
import { hardwareText, memoryText } from "@/lib/stage/face";
import {
  cardOf,
  factsOf,
  lineOf,
  wire,
  wireId,
  type Box,
  type Drawing,
  type Sizes,
} from "@/lib/stage/faceInsideDrawing";
import { fitting, textWidth, type Sheet } from "@/lib/stage/faceText";

const shortCpu = (name: string | null) =>
  name?.replace(/^(Intel|AMD)\s+/i, "").replace(/\s*@.*$/, "") ?? "";

/** Two lines: who and what the node is on the left, its job on the right. Gives back their foot. */
export function header(d: Drawing): number {
  const { sheet, model, facts } = d;
  const { f, t, s } = d.m;
  const pad = f;
  const w = sheet.w;
  const half = w / 2 - pad;
  const first = pad + t * 0.65;
  const second = pad + t * 1.35 + f * 0.7;
  sheet.text("head:name", facts.name, pad, first, t, half, { font: "mono", strong: true });

  const job =
    facts.job ??
    (model.job === null ? null : { ...model.job, nodes: null, elapsed: null, limit: null });
  let jobWide = 0;
  if (job !== null) {
    const count = job.nodes === null ? "" : `${job.nodes} node${job.nodes === 1 ? "" : "s"}`;
    // A shared node: how many more jobs run on it (the node panel lists them).
    const others = "also" in job ? (job.also?.length ?? 0) : 0;
    const more = others > 0 ? `+${others} more job${others === 1 ? "" : "s"}` : "";
    const who = (id: string) => [id, job.user ?? "", count, more].filter(Boolean).join(" · ");
    const named = job.name ? [who(`job ${job.id} (${job.name})`)] : [];
    const words = fitting([...named, who(`job ${job.id}`)], w * 0.44, f * 1.15, "ui", true);
    jobWide = Math.min(half, textWidth(words, f * 1.15, "ui", true));
    sheet.text("head:job", words, w - pad, first, f * 1.15, half, { align: "right", strong: true });
    const limit = job.limit === null ? "" : ` of ${job.limit}`;
    const time = job.elapsed === null ? "" : `${job.elapsed}${limit}`;
    sheet.text("head:time", time, w - pad, second, f, w * 0.3, { align: "right", tone: "soft" });
  }

  // Where the facts come from, between the name and the job.
  const after = pad + Math.min(half, textWidth(facts.name, t, "mono", true)) + f * 1.2;
  const room = w - pad - jobWide - f - after;
  if (room > f * 8) {
    sheet.text("head:source", probeLine(model), after, first + (t - s) * 0.3, s, room, {
      tone: "soft",
    });
  }

  const dot = f * 0.62;
  sheet.box("head:dot", pad, second - dot / 2, dot, dot, "state", null, dot / 2);
  const bits = [facts.state ?? "state unknown"];
  if (facts.hardware !== null) bits.push(hardwareText(facts.hardware));
  if (model.gpus.length > 0 && facts.hardware?.cores) bits.push(`${facts.hardware.cores} cores`);
  if ((model.threadsPerCore ?? 1) > 1) bits.push(`${model.threadsPerCore} threads per core`);
  const x = pad + dot + f * 0.45;
  sheet.text("head:facts", bits.filter(Boolean).join(" · "), x, second, f, w * 0.66, {
    tone: "soft",
  });
  return second + f * 1.2;
}

/** The domains as they are drawn: by socket, then by number. */
export const domainsOf = (model: NodeModel): DomainPart[] =>
  [...model.domains].sort((a, b) => a.socket - b.socket || a.id - b.id);

/** The least height the CPU band needs, and the part of it that is cores (which may stretch). */
export function cpuHeight(model: NodeModel, m: Sizes): { min: number; cores: number } {
  const head = model.sockets.length > 0 ? lineOf(m.head) + m.inset : 0;
  const domain = lineOf(m.f) + lineOf(m.s);
  const memory = model.domains.some((x) => x.memKb !== null) ? lineOf(m.f) + 4 : 0;
  const cores = m.f * 2.2;
  const frames = m.inset * (model.sockets.length > 0 ? 4 : 2);
  return { min: head + domain + cores + memory + frames, cores };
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

function drawDomain(d: Drawing, domain: DomainPart, box: Box): void {
  const { sheet, info, model } = d;
  const { f, s, inset } = d.m;
  const id = `numa${domain.id}`;
  const known = model.domainsKnown;
  sheet.box(id, box.x, box.y, box.w, box.h, "panel", known ? "edge" : null, inset);
  if (!known) sheet.unknownFrame(`${id}:frame`, box.x, box.y, box.w, box.h);
  const pad = Math.min(inset * 1.4, box.w * 0.08);
  const room = box.w - pad * 2;
  const name = known ? `NUMA ${domain.id}` : "All cores";
  const cores = `${domain.cores} ${known ? "cores" : "CPUs"}`;
  const first = box.y + inset * 0.6 + lineOf(f) / 2;
  sheet.text(`${id}:title`, name, box.x + pad, first, f, room, { strong: true });
  // A narrow domain has no room for the count beside its name: it takes the cpu list's line.
  const beside = textWidth(name, f, "ui", true) + textWidth(cores, s, "ui") + f * 0.6 <= room;
  if (beside) {
    const right = { align: "right", tone: "soft" } as const;
    sheet.text(`${id}:count`, cores, box.x + box.w - pad, first, s, room, right);
  }
  const list = !known
    ? fitting(["NUMA layout unknown", "layout unknown"], room, s)
    : fitting([`cpu ${domain.cpuList}`, domain.cpuList], room, s, "mono");
  const second = first + (lineOf(f) + lineOf(s)) / 2;
  sheet.text(`${id}:list`, beside ? list : cores, box.x + pad, second, s, room, {
    tone: "soft",
    font: known && beside ? "mono" : "ui",
  });

  const memory = domain.memKb === null ? "" : memoryText(Math.round(domain.memKb / 1048576));
  const barH = memory === "" ? 0 : lineOf(f) + 4;
  const barY = box.y + box.h - barH - inset * 0.7;
  const gridTop = box.y + inset * 1.1 + lineOf(f) + lineOf(s);
  const area = { x: box.x + pad, y: gridTop, w: room, h: barY - gridTop - inset * 0.5 };
  coreGrid(sheet, id, domain.cores, area, f * 3);
  info.cards.set(id, cardOf(domainTitle(model, domain)));
  if (memory === "") return;
  const mem = `mem${domain.id}`;
  sheet.box(mem, box.x + pad, barY, room, barH, "memory", null, inset * 0.6);
  const words = fitting([`${memory} memory`, memory], room - 6, f);
  const centre = { align: "center" } as const;
  sheet.text(`${mem}:title`, words, box.x + box.w / 2, barY + barH / 2, f, room - 4, centre);
  info.cards.set(mem, {
    title: known ? `NUMA ${domain.id} memory` : "memory",
    rows: [
      { label: "memory", value: memory },
      { label: "source", value: domain.source },
    ],
  });
}

/** The socket frames and domains between `y` and `y + h`, each domain in its column. */
export function drawCpus(d: Drawing, columns: Map<number, Box>, y: number, h: number): void {
  const { sheet, info, model } = d;
  const { f, s, head, inset } = d.m;
  const domains = domainsOf(model).filter((x) => columns.has(x.id));
  const sockets = [...model.sockets].sort((a, b) => a.id - b.id);
  const headH = sockets.length > 0 ? lineOf(head) + inset : 0;

  for (const socket of sockets) {
    const own = domains.filter((x) => x.socket === socket.id);
    if (own.length === 0) continue;
    const id = `socket${socket.id}`;
    const a = columns.get(own[0].id)!;
    const b = columns.get(own[own.length - 1].id)!;
    const x = a.x - inset;
    const wide = b.x + b.w + inset - x;
    sheet.box(id, x, y, wide, h, "well", "edge", inset);
    const cores = `${socket.cores} cores`;
    const coresW = textWidth(cores, f, "ui") + inset;
    const room = wide - inset * 3 - coresW;
    const cpu = shortCpu(model.cpuModel);
    const names =
      cpu === ""
        ? [`socket ${socket.id}`]
        : [
            `socket ${socket.id} · ${cpu}`,
            `socket ${socket.id} · ${cpu.replace(/^Xeon\s+(Platinum|Gold)/, "Xeon")}`,
            `socket ${socket.id}`,
          ];
    const mid = y + headH / 2 + 1;
    const label = fitting(names, room, head, "ui", true);
    sheet.text(`${id}:title`, label, x + inset * 1.5, mid, head, room, { strong: true });
    sheet.text(`${id}:cores`, cores, x + wide - inset * 1.5, mid, f, coresW, {
      align: "right",
      tone: "soft",
    });
    info.sockets.set(
      id,
      own.map((o) => `numa${o.id}`),
    );
    info.cards.set(id, {
      title: `socket ${socket.id}`,
      rows: [
        ...(model.cpuModel === null ? [] : [{ label: "CPU", value: model.cpuModel }]),
        { label: "cores", value: String(socket.cores) },
        { label: "NUMA domains", value: own.map((o) => o.id).join(", ") },
      ],
    });
  }

  for (const domain of domains) drawDomain(d, domain, columns.get(domain.id)!);

  if (domains.length === 0) {
    const x = f;
    const w = sheet.w - 2 * f;
    sheet.box("cpux", x, y, w, h, "well", null, inset);
    sheet.unknownFrame("cpux:frame", x, y, w, h);
    const centre = { align: "center", tone: "soft" } as const;
    sheet.text("cpux:title", "CPU not known", x + w / 2, y + h / 2, head, w, centre);
  }

  for (const fact of factsOf(d, "socket")) {
    const left = domains.filter((x) => `socket${x.socket}` === fact.from).pop();
    const right = domains.find((x) => `socket${x.socket}` === fact.to);
    if (left === undefined || right === undefined) continue;
    const a = columns.get(left.id)!;
    const from = a.x + a.w + inset;
    const to = columns.get(right.id)!.x - inset;
    const mid = y + h / 2;
    wire(d, fact, [from, mid, to, mid], Math.max(4, f * 0.4));
    const centre = { align: "center", tone: "soft" } as const;
    const id = `${wireId(fact)}:label`;
    sheet.text(id, fact.detail, (from + to) / 2, mid - f * 0.9, s, to - from, centre);
  }
}
