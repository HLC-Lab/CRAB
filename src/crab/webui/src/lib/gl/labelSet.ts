// Which labels show. The rules (priority, fit, collision) are those of `drawLabels`: it runs against
// a recorder instead of a canvas, and each string it would have written becomes an item anchored in
// the world. That happens only when the zoom changes by a step or the view leaves the margin it was
// recorded with, so no text is measured or rasterised per frame.

import type { View } from "@/lib/fabricMapView";

export interface LabelItem {
  text: string;
  font: string;
  color: string;
  /** Halo colour, or null for plain text. */
  halo: string | null;
  align: "left" | "center";
  /** Anchor in the world; the text's baseline is "middle" there. */
  wx: number;
  wy: number;
  alpha: number;
  maxWidth?: number;
  /** A background and border behind the text (the link count of a pair). */
  pill?: { fill: string; border: string };
}

/** A zoom change past this factor asks for the labels again. */
export const LABEL_STEP = 1.4;
/** The labels are recorded for a view this much larger than the stage (per side, as a share). */
export const LABEL_MARGIN = 0.3;

export interface RecordedView {
  view: View;
  width: number;
  height: number;
  /** False when the view was recorded without a margin (the settled picture). */
  padded: boolean;
}

export function marginView(
  view: View,
  width: number,
  height: number,
  padded: boolean,
): RecordedView {
  const ox = padded ? Math.round(width * LABEL_MARGIN) : 0;
  const oy = padded ? Math.round(height * LABEL_MARGIN) : 0;
  return {
    view: { x: view.x + ox, y: view.y + oy, k: view.k },
    width: width + 2 * ox,
    height: height + 2 * oy,
    padded,
  };
}

/** Whether the labels recorded for `old` still do for `view`. A settled view must match exactly. */
export function labelsHold(
  old: RecordedView | null,
  view: View,
  width: number,
  height: number,
  gesturing: boolean,
): boolean {
  if (old === null) return false;
  const ox = (old.width - width) / 2;
  const oy = (old.height - height) / 2;
  if (!gesturing)
    return (
      !old.padded &&
      old.view.x === view.x &&
      old.view.y === view.y &&
      old.view.k === view.k &&
      old.width === width &&
      old.height === height
    );
  const s = view.k / old.view.k;
  if (s > LABEL_STEP || s < 1 / LABEL_STEP) return false;
  // The part of the recorded stage that is on screen now, in recorded px.
  const left = -view.x / s + old.view.x;
  const top = -view.y / s + old.view.y;
  return (
    left >= -1 &&
    top >= -1 &&
    left + width / s <= old.width + 1 &&
    top + height / s <= old.height + 1 &&
    ox >= 0 &&
    oy >= 0
  );
}

/** What `drawLabels` needs of a canvas, keeping what it writes instead of drawing it. */
export function labelRecorder(
  measure: (text: string, font: string) => number,
  recorded: RecordedView,
): { ctx: CanvasRenderingContext2D; items: LabelItem[] } {
  const items: LabelItem[] = [];
  const state = {
    font: "10px monospace",
    fillStyle: "#000",
    strokeStyle: "#000",
    textAlign: "left" as CanvasTextAlign,
    textBaseline: "alphabetic" as CanvasTextBaseline,
    globalAlpha: 1,
    lineWidth: 1,
    lineJoin: "miter" as CanvasLineJoin,
  };
  const stack: (typeof state)[] = [];
  const { view } = recorded;
  let halo: { text: string; x: number; y: number; color: string } | null = null;
  const ctx = Object.assign(state, {
    save: () =>
      void stack.push({
        ...state,
        font: ctx.font,
        fillStyle: ctx.fillStyle,
        strokeStyle: ctx.strokeStyle,
        textAlign: ctx.textAlign,
        textBaseline: ctx.textBaseline,
        globalAlpha: ctx.globalAlpha,
        lineWidth: ctx.lineWidth,
        lineJoin: ctx.lineJoin,
      }),
    restore: () => void Object.assign(ctx, stack.pop()),
    measureText: (text: string) => ({ width: measure(text, ctx.font) }) as TextMetrics,
    strokeText: (text: string, x: number, y: number) => {
      halo = { text, x, y, color: String(ctx.strokeStyle) };
    },
    fillText: (text: string, x: number, y: number, maxWidth?: number) => {
      const under = halo !== null && halo.text === text && halo.x === x && halo.y === y;
      items.push({
        text,
        font: ctx.font,
        color: String(ctx.fillStyle),
        halo: under ? halo!.color : null,
        align: ctx.textAlign === "center" ? "center" : "left",
        wx: (x - view.x) / view.k,
        wy: (y - view.y) / view.k,
        alpha: ctx.globalAlpha,
        maxWidth,
      });
      halo = null;
    },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, items };
}

export function labelKey(item: LabelItem): string {
  return `${item.text}|${item.font}|${item.color}|${item.halo}|${Math.round(item.wx)}|${Math.round(item.wy)}`;
}

/** The atlas entry a label shares with every label that looks the same. */
export function spriteKey(item: LabelItem): string {
  return `${item.text}|${item.font}|${item.color}|${item.halo}|${item.maxWidth ?? ""}|${item.pill?.fill ?? ""}`;
}

export interface Faded {
  item: LabelItem;
  alpha: number;
  leaving: boolean;
}

/** New labels appear from nothing, gone ones leave; `still` skips the fades. */
export function retarget(
  shown: Map<string, Faded>,
  items: LabelItem[],
  still: boolean,
): Map<string, Faded> {
  const next = new Map<string, Faded>();
  for (const item of items) {
    const key = labelKey(item);
    const old = shown.get(key);
    next.set(key, { item, alpha: still ? 1 : (old?.alpha ?? 0), leaving: false });
  }
  if (!still)
    for (const [key, old] of shown)
      if (!next.has(key) && old.alpha > 0) next.set(key, { ...old, leaving: true });
  return next;
}

/** Move every label `dt` ms towards shown or gone; true while one still moves. */
export function stepFades(shown: Map<string, Faded>, dt: number, ms: number): boolean {
  let moving = false;
  for (const [key, f] of shown) {
    const to = f.leaving ? 0 : 1;
    const by = dt / ms;
    f.alpha = f.leaving ? Math.max(to, f.alpha - by) : Math.min(to, f.alpha + by);
    if (f.alpha !== to) moving = true;
    else if (f.leaving) shown.delete(key);
  }
  return moving;
}
