// The words of one node's drawing: a box for each, clear of every wire and of the other parts, the
// texts that may go in it from the longest to the shortest, and its size in css px (11, 12 or 14).
// The same numbers as the side panel: both read the node model. Pure: no canvas.

import { BODY_BOTTOM, LEGEND_H, type NodeBox, type NodeBoxes } from "@/lib/fabricSceneNodeBoxes";
import type { NodeWires } from "@/lib/fabricSceneNodeWires";
import { gpuLine2 } from "@/lib/nodeText";
import { diskLabel, formatKb, layerName, sharedNote, type NodeModel } from "@/lib/nodeLayout";
import { nvLinkText, type Wiring } from "@/lib/nodeWiring";

export interface InteriorLabel {
  box: NodeBox;
  /** The id of the part the words belong to (`gpu0`, `numa1`, `socket0`...), or null. */
  owner: string | null;
  options: string[];
  size: 11 | 12 | 14;
  tone: "text" | "dim";
  align: "left" | "center";
}

const LINK_UNKNOWN = "link not known";
const CABLE_LABEL_H = 0.46;

function label(
  box: NodeBox,
  owner: string | null,
  options: string[],
  size: InteriorLabel["size"] = 11,
  tone: InteriorLabel["tone"] = "dim",
  align: InteriorLabel["align"] = "center",
): InteriorLabel {
  return { box, owner, options: options.filter((o) => o !== ""), size, tone, align };
}

/** Lines stacked in the middle of a part's box. */
function stacked(box: NodeBox, owner: string, lines: [string[], 11 | 12, "text" | "dim"][]) {
  // Tight lines: a part's words read as one block.
  const h = Math.min(0.34, box.h / lines.length);
  const top = box.y + (box.h - h * lines.length) / 2;
  return lines.map(([options, size, tone], i) =>
    label({ x: box.x + 0.05, y: top + i * h, w: box.w - 0.1, h }, owner, options, size, tone),
  );
}

/** `200 Gb/s InfiniBand`, shortened as the room shrinks. */
function rateTexts(rateMbps: number | null, layer: string | null, down: boolean): string[] {
  const long = rateMbps === null ? "rate unknown" : `${Math.round(rateMbps / 100) / 10} Gb/s`;
  const short = rateMbps === null ? "?" : `${Math.round(rateMbps / 100) / 10}G`;
  const full = [`${long} ${layer ?? ""}`, `${long} ${layerName(layer)}`, long, short];
  const texts = full.map((t) => t.trim());
  return down ? [...texts.map((t) => `down · ${t}`), "down"] : texts;
}

function cableLabels(model: NodeModel, boxes: NodeBoxes, wires: NodeWires): InteriorLabel[] {
  const cables = wires.wires
    .filter((w) => w.fact.kind === "cable" || w.fact.kind === "stub")
    .sort((a, b) => a.points[0][1] - b.points[0][1]);
  let above = 0.05;
  return cables.flatMap(({ fact, points }) => {
    const i = Number(fact.from.slice(3));
    const y = points[0][1];
    const h = Math.min(CABLE_LABEL_H, y - above - 0.04);
    above = y;
    // A shared card sits on the edge: its rate is written inside it.
    if (boxes.nics[i].shared) return [];
    const port = model.nics[i].ports[fact.port ?? 0];
    const box = { x: 0.15, y: y - h - 0.02, w: boxes.nics[i].x - 0.25, h };
    return [label(box, null, rateTexts(port.rateMbps, port.layer, port.up === false))];
  });
}

export function nodeLabels(
  model: NodeModel,
  wiring: Wiring,
  boxes: NodeBoxes,
  wires: NodeWires,
  sharedBy: number | null,
): InteriorLabel[] {
  const out: InteriorLabel[] = cableLabels(model, boxes, wires);

  const cpu = model.cpuModel;
  const shortCpu = cpu?.replace(/^(Intel|AMD)\s+/i, "").replace(/\s*@.*$/, "") ?? null;
  for (const s of boxes.sockets) {
    const box = { x: s.x + 0.15, y: s.y + 0.04, w: s.w - 0.3, h: 0.42 };
    const name = `Socket ${s.id}`;
    const cores = `${s.cores} cores`;
    out.push(
      label(
        box,
        `socket${s.id}`,
        [
          cpu === null ? "" : `${name} · ${cpu.replace(/\s*@.*$/, "")} · ${cores}`,
          shortCpu === null ? "" : `${name} · ${shortCpu} · ${cores}`,
          `${name} · ${cores}`,
          cores,
        ],
        12,
        "text",
        "left",
      ),
    );
  }

  const threads = model.threadsPerCore ?? 1;
  for (const box of boxes.domains) {
    const d = model.domains.find((x) => x.id === box.id)!;
    const name = model.domainsKnown ? `NUMA ${d.id}` : "All cores";
    const cores = `${d.cores} cores`;
    const many = threads > 1 ? `, ${d.cores * threads} threads` : "";
    const mem = d.memKb === null ? "" : ` · ${formatKb(d.memKb)}`;
    out.push(
      label(
        box.head,
        `numa${d.id}`,
        [
          model.domainsKnown ? "" : `All ${cores} · NUMA layout unknown`,
          `${name} · ${cores}${many}${mem}`,
          `${name} · ${cores}${mem}`,
          `${name} · ${cores}`,
          cores,
        ],
        11,
        "dim",
        "left",
      ),
    );
  }

  boxes.gpus.forEach((box, i) => {
    const g = model.gpus[i];
    const lines: [string[], 11 | 12, "text" | "dim"][] = [
      [[`GPU${g.index}`], 12, "text"],
      [[gpuLine2(g), g.name ?? "type unknown"], 11, "dim"],
    ];
    if (wiring.unlinked.has(`gpu${i}`)) lines.push([[LINK_UNKNOWN, "?"], 11, "dim"]);
    out.push(...stacked(box, `gpu${i}`, lines));
  });

  boxes.nics.forEach((box, i) => {
    const card = model.nics[i];
    const port = card.ports[0];
    const down = card.ports.some((p) => p.up === false);
    const unknown = wiring.unlinked.has(`nic${i}`);
    const lines: [string[], 11 | 12, "text" | "dim"][] = [[[card.name], 12, "text"]];
    if (box.shared) {
      lines.push(
        [rateTexts(port?.rateMbps ?? null, port?.layer ?? null, down), 11, "dim"],
        [[sharedNote(sharedBy), "shared card", "shared"], 11, "dim"],
      );
    }
    if (unknown) lines.push([[LINK_UNKNOWN, "?"], 11, "dim"]);
    else if (!box.shared) {
      const numa = card.numa === null ? "" : `NUMA ${card.numa}`;
      lines.push([[down ? "down" : numa], 11, "dim"]);
    }
    out.push(...stacked(box, `nic${i}`, lines));
  });

  boxes.disks.forEach((box, i) => {
    const disk = model.disks[i];
    const unknown = wiring.unlinked.has(`disk${i}`);
    const full = diskLabel(disk);
    out.push(
      label(box, `disk${i}`, [unknown ? `${full} · ${LINK_UNKNOWN}` : full, full, disk.name]),
    );
  });

  for (const { fact, points } of wires.wires) {
    if (fact.kind !== "socket") continue;
    const [x, y0] = points[0];
    const y1 = points[1][1];
    const box = { x: x + 0.1, y: y0 + 0.02, w: 1.3, h: y1 - y0 - 0.04 };
    out.push(label(box, null, [fact.detail], 11, "dim", "left"));
  }

  const legend = { x: 4.6, y: BODY_BOTTOM - LEGEND_H + 0.06, w: 6.6, h: LEGEND_H - 0.08 };
  if (model.nvswitch !== null) {
    out.push(
      label(legend, "nvsw", [
        `NVSwitch, every GPU pair ${model.nvswitch.label}`,
        "NVSwitch, every GPU pair",
        "NVSwitch",
      ]),
    );
  } else if (model.nvPairs.length > 0) {
    const links = model.nvPairs.map((p) => Number(p.label.slice(2)));
    const low = Math.min(...links);
    const high = Math.max(...links);
    out.push(
      label(
        legend,
        null,
        low === high
          ? [`NVLink, ${nvLinkText(model, low)}`, `NVLink, ${low} links`, "NVLink"]
          : [`NVLink, ${low} to ${high} links per pair`, "NVLink"],
      ),
    );
  } else if (model.nvOmitted) {
    out.push(label(legend, null, ["NVLink pairs: see the matrix", "NVLink"]));
  }
  return out;
}
