// What the closed and the open face of a node are built with: a sheet in css px of the tile's design
// size that hands out `FacePart`s in tile units, and a guess of a text's width, so a layout can pick
// the wording that fits before the painter cuts it. Pure: no DOM, no canvas.

import type { FacePart, FaceTone } from "@/lib/stage/types";

export type FaceFont = "ui" | "mono";

/** Width over height of a tile, when the facts do not say. */
export const TILE_ASPECT = 1.6;
/**
 * Between two network cables of one node where they reach its left edge, as a share of its height:
 * the map draws them this far apart and the inside of an open node takes them over there.
 */
export const CABLE_PITCH = 0.05;

/** Average glyph width as a share of the font size: generous, so a text that fits is never cut. */
const ADVANCE: Record<FaceFont, number> = { ui: 0.57, mono: 0.61 };

export function textWidth(text: string, size: number, font: FaceFont, strong = false): number {
  return text.length * size * ADVANCE[font] * (strong && font === "ui" ? 1.06 : 1);
}

/** The first wording that fits `room` px, else the last one (the painter cuts it). */
export function fitting(
  options: readonly string[],
  room: number,
  size: number,
  font: FaceFont = "ui",
  strong = false,
): string {
  const kept = options.filter((o) => o !== "");
  return kept.find((o) => textWidth(o, size, font, strong) <= room) ?? kept[kept.length - 1] ?? "";
}

/** `node6485` to `6485`; a name with no number at its end is kept. */
export function shortName(name: string): string {
  return /\d+$/.exec(name)?.[0] ?? name;
}

export interface TextStyle {
  tone?: FaceTone;
  font?: FaceFont;
  strong?: boolean;
  align?: "left" | "center" | "right";
}

/** Collects the parts of one drawing made `w` by `h` css px, in the order they are painted. */
export class Sheet {
  readonly parts: FacePart[] = [];

  /** `keep`: its texts are drawn at any size, however small the tile makes them. */
  constructor(
    readonly w: number,
    readonly h: number,
    private readonly keep = false,
  ) {}

  box(
    id: string,
    x: number,
    y: number,
    w: number,
    h: number,
    fill: FaceTone,
    line: FaceTone | null = null,
    r = 0,
  ): void {
    this.parts.push({
      type: "box",
      id,
      x: x / this.w,
      y: y / this.h,
      w: w / this.w,
      h: h / this.h,
      fill,
      line,
      r: r / this.h,
    });
  }

  /** `y` is the middle of the line, `room` the width past which it is cut. */
  text(
    id: string,
    text: string,
    x: number,
    y: number,
    size: number,
    room: number,
    style: TextStyle = {},
  ): void {
    if (text === "") return;
    this.parts.push({
      type: "text",
      id,
      text,
      x: x / this.w,
      y: y / this.h,
      size: size / this.h,
      align: style.align ?? "left",
      tone: style.tone ?? "text",
      font: style.font ?? "ui",
      strong: style.strong ?? false,
      max: room / this.w,
      ...(this.keep ? { keep: true } : {}),
    });
  }

  /** Corners as x, y in turn, in px. */
  wire(id: string, points: number[], tone: FaceTone, width: number, dashed = false): void {
    this.parts.push({
      type: "wire",
      id,
      points: points.map((v, i) => v / (i % 2 === 0 ? this.w : this.h)),
      tone,
      w: width / this.h,
      dashed,
    });
  }

  /** A dashed frame: what is in it is not known. */
  unknownFrame(id: string, x: number, y: number, w: number, h: number): void {
    this.wire(id, [x, y, x + w, y, x + w, y + h, x, y + h, x, y], "pcie", 1.5, true);
  }
}

/** The step a width belongs to: the widest design width it reaches, else the first. */
export function stepOf(widths: readonly number[], tileCssPx: number): number {
  let step = 0;
  while (step + 1 < widths.length && tileCssPx >= widths[step + 1]) step += 1;
  return step;
}
