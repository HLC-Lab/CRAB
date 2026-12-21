/**
 * Helpers for the specs that draw the fabric map on a fake 2D context (not a spec itself).
 *
 * `plainCtx` is a context whose methods do nothing: a frame drawn on it costs what the drawing code
 * itself costs (paths built, lists walked), without the overhead a Proxy adds per call, so the CPU
 * budgets measure the code and not the fake. `recordingCtx` also keeps what a test asks about:
 * the text drawn and the line segments stroked.
 */

const METHODS = [
  "beginPath",
  "moveTo",
  "lineTo",
  "stroke",
  "fill",
  "rect",
  "roundRect",
  "arc",
  "quadraticCurveTo",
  "setLineDash",
  "setTransform",
  "fillRect",
  "strokeRect",
  "strokeText",
  "fillText",
  "closePath",
  "clip",
  "save",
  "restore",
  "translate",
  "scale",
  "drawImage",
];

export const CHAR_PX = 7;

export function plainCtx(): CanvasRenderingContext2D {
  const noop = () => undefined;
  const ctx: Record<string, unknown> = {
    textAlign: "left",
    measureText: (text: string) => ({ width: text.length * CHAR_PX }),
  };
  for (const name of METHODS) ctx[name] = noop;
  return ctx as unknown as CanvasRenderingContext2D;
}

export interface Segment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  style: string;
  alpha: number;
  width: number;
}

export interface Recording {
  texts: { text: string; x: number; y: number }[];
  /** Every straight segment of a path that was stroked, with the style it was stroked in. */
  segments: Segment[];
  strokes: number;
}

/** A context that records the texts and the stroked line segments (moveTo then lineTo). */
export function recordingCtx(): { ctx: CanvasRenderingContext2D; rec: Recording } {
  const rec: Recording = { texts: [], segments: [], strokes: 0 };
  let pending: [number, number, number, number][] = [];
  let at: [number, number] = [0, 0];
  const state: Record<string, unknown> = {
    textAlign: "left",
    globalAlpha: 1,
    lineWidth: 1,
    strokeStyle: "",
  };
  const ctx: Record<string, unknown> = state;
  for (const name of METHODS) ctx[name] = () => undefined;
  ctx.measureText = (text: string) => ({ width: text.length * CHAR_PX });
  ctx.fillText = (text: string, x: number, y: number) => {
    rec.texts.push({ text, x, y });
  };
  ctx.beginPath = () => {
    pending = [];
  };
  ctx.moveTo = (x: number, y: number) => {
    at = [x, y];
  };
  ctx.lineTo = (x: number, y: number) => {
    pending.push([at[0], at[1], x, y]);
    at = [x, y];
  };
  ctx.stroke = () => {
    rec.strokes += 1;
    for (const [x1, y1, x2, y2] of pending) {
      rec.segments.push({
        x1,
        y1,
        x2,
        y2,
        style: String(state.strokeStyle),
        alpha: Number(state.globalAlpha),
        width: Number(state.lineWidth),
      });
    }
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, rec };
}
