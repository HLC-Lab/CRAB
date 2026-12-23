// What the pieces of an open node's drawing share: the sheet, the node, the sizes of its step, and
// the record of which parts each wire joins. Pure: no DOM.

import type { CardRow } from "@/lib/fabricMapCard";
import type { NicPart, NodeModel } from "@/lib/nodeLayout";
import type { Wiring, WiringFact } from "@/lib/nodeWiring";
import type { FaceFacts } from "@/lib/stage/face";
import type { Sheet } from "@/lib/stage/faceText";
import type { FaceTone } from "@/lib/stage/types";

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PartCard {
  title: string;
  rows: CardRow[];
}

/** One edge of the drawing: the two parts a wire joins, and the wire. */
export interface Edge {
  from: string;
  to: string;
  wire: string;
}

/** What `partAt` and `linesOf` need of a drawing besides its parts. */
export interface Info {
  edges: Edge[];
  /** The domains of each socket. */
  sockets: Map<string, string[]>;
  cards: Map<string, PartCard>;
}

/** Css px of one size step. */
export interface Sizes {
  /** Title, fact and small text. */
  t: number;
  f: number;
  s: number;
  /** A part's own title. */
  head: number;
  gap: number;
  inset: number;
}

export const sizesOf = (t: number, f: number): Sizes => ({
  t,
  f,
  s: Math.max(11, f - 2),
  head: Math.round((t + f) / 2),
  gap: Math.round(f * 0.6),
  inset: Math.round(f * 0.45),
});

/** Height of a line of text of this size. */
export const lineOf = (size: number) => Math.round(size * 1.35);

export interface Drawing {
  sheet: Sheet;
  info: Info;
  model: NodeModel;
  wiring: Wiring;
  facts: FaceFacts;
  m: Sizes;
}

export const factsOf = (d: Drawing, kind: WiringFact["kind"]) =>
  d.wiring.facts.filter((x) => x.kind === kind);

export const wireId = (fact: WiringFact) =>
  `wire:${fact.from}:${fact.to}${fact.port === undefined ? "" : `:${fact.port}`}`;

const TONES: Record<WiringFact["kind"], FaceTone> = {
  nvlink: "nvlink",
  cable: "net",
  stub: "nic",
  pcie: "pcie",
  socket: "pcie",
  disk: "pcie",
};

/** Draw one fact's wire, and remember what it joins. */
export function wire(
  d: Drawing,
  fact: WiringFact,
  points: number[],
  width = Math.max(2, d.m.f * 0.16),
  dashed = false,
): void {
  const id = wireId(fact);
  d.sheet.wire(id, points, TONES[fact.kind], width, dashed);
  d.info.edges.push({ from: fact.from, to: fact.to, wire: id });
}

/** A tooltip of `nodeText.ts` (a title, then `label: value` lines) as a card. */
export function cardOf(text: string): PartCard {
  const [title, ...rows] = text.split("\n");
  return {
    title,
    rows: rows.map((line) => {
      const m = /^([a-z][a-z ]*): (.*)$/i.exec(line);
      return m === null ? { label: "", value: line } : { label: m[1], value: m[2] };
    }),
  };
}

export const shortPci = (pci: string | null) => (pci === null ? "" : pci.replace(/^0000:/, ""));

export const onFabric = (c: NicPart) => c.ports.some((p) => p.layer === "InfiniBand");

export interface TextRow {
  id: string;
  text: string;
  size: number;
  mono?: boolean;
  strong?: boolean;
  soft?: boolean;
}

/** Lines of text centred one under the other, from `y`. */
export function stack(sheet: Sheet, rows: TextRow[], cx: number, y: number, room: number): void {
  let at = y;
  for (const row of rows) {
    const h = lineOf(row.size);
    sheet.text(row.id, row.text, cx, at + h / 2, row.size, room, {
      align: "center",
      font: row.mono ? "mono" : "ui",
      strong: row.strong ?? false,
      tone: row.soft ? "soft" : "text",
    });
    at += h;
  }
}
