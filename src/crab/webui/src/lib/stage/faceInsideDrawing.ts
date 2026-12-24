// What the pieces of an open node's drawing share: the sheet and its sizes, the node, and the record
// of which parts each wire joins. Pure: no DOM.

import type { CardRow } from "@/lib/fabricMapCard";
import type { NicPart, NodeModel } from "@/lib/nodeLayout";
import type { Wiring, WiringFact } from "@/lib/nodeWiring";
import type { FaceFacts } from "@/lib/stage/face";
import type { Sheet } from "@/lib/stage/faceText";
import type { FaceTone } from "@/lib/stage/types";

/**
 * The sheet is drawn once, in css px of a tile this wide, and then only scales with the zoom: at
 * this width its smallest text is 11 px, which is where the inside is fully open.
 */
export const INSIDE_WIDTH = 760;

/** Text sizes of the sheet: the node's name, a part's title, a fact, the small print. */
export const NAME = 18;
export const HEAD = 13;
export const FACT = 12;
export const SMALL = 11;
export const INSET = 5;

/** Height of a line of text of this size. */
export const lineOf = (size: number) => Math.round(size * 1.3);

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

export interface Drawing {
  sheet: Sheet;
  info: Info;
  model: NodeModel;
  wiring: Wiring;
  facts: FaceFacts;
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
  width = 2,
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
