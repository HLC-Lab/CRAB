// Where each letter of a string goes, and which sizes text takes. No canvas here: the widths come
// from a `measure` the caller gives.

/** Css px a label can have. */
export const LADDER = [11, 13, 16, 20, 26, 34] as const;
/** Device px glyphs are made at while the zoom moves; the quads are scaled from the nearest one. */
const MOVING = [11, 13, 16, 20, 26, 34, 44, 56, 72, 96, 128] as const;
/** Advances are measured at this size and scaled: once per string and font. */
export const MEASURE_PX = 100;

/** The largest ladder step that is not over `css`; under the first one, the first one. */
export function snapSize(css: number): number {
  let best: number = LADDER[0];
  for (const s of LADDER) if (s <= css + 0.01) best = s;
  return best;
}

export function movingSize(device: number): number {
  let best: number = MOVING[0];
  for (const s of MOVING) if (Math.abs(s - device) < Math.abs(best - device)) best = s;
  return best;
}

export interface Pen {
  /** The letters of the string. */
  chars: string[];
  /** Left of each letter from the string's start, at `MEASURE_PX`. */
  x: number[];
  width: number;
}

const DIGITS = "0123456789";

/**
 * Letter positions with pair kerning and tabular figures (a number does not jitter when it changes),
 * from a `measure` of strings at `MEASURE_PX`. Each string and pair is measured once.
 */
export function makeMetrics(measure: (text: string) => number): {
  pen: (text: string) => Pen;
  digit: () => number;
  advance: (ch: string) => number;
} {
  const widths = new Map<string, number>();
  const pens = new Map<string, Pen>();
  const width = (s: string): number => {
    let w = widths.get(s);
    if (w === undefined) widths.set(s, (w = measure(s)));
    return w;
  };
  let tabular = 0;
  const digit = () => tabular || (tabular = Math.max(...[...DIGITS].map(width)));
  const advance = (ch: string) => (DIGITS.includes(ch) ? digit() : width(ch));
  const pen = (text: string): Pen => {
    let p = pens.get(text);
    if (p) return p;
    const chars = [...text];
    const x: number[] = [];
    let at = 0;
    chars.forEach((ch, i) => {
      x.push(at);
      at += advance(ch);
      const next = chars[i + 1];
      if (next !== undefined && !DIGITS.includes(ch) && !DIGITS.includes(next))
        at += width(ch + next) - width(ch) - width(next);
    });
    p = { chars, x, width: at };
    if (pens.size > 30000) pens.clear();
    pens.set(text, p);
    return p;
  };
  return { pen, digit, advance };
}

/**
 * `text` as it fits in `max` (same unit as `widthOf`): whole, or cut with an ellipsis, or empty when
 * not even two letters and the ellipsis fit.
 */
export function cutText(text: string, max: number, widthOf: (s: string) => number): string {
  if (widthOf(text) <= max) return text;
  const chars = [...text];
  let lo = 0;
  let hi = chars.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (widthOf(chars.slice(0, mid).join("") + "…") <= max) lo = mid;
    else hi = mid - 1;
  }
  return lo < 2 ? "" : chars.slice(0, lo).join("").trimEnd() + "…";
}
