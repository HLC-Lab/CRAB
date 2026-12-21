/**
 * Fake 2D contexts for the scene renderer specs (not a spec itself).
 *
 * `plainSceneCtx` does nothing per call, so a frame drawn on it costs what the drawing code costs
 * (paths built, lists walked). `countingCtx` also counts the calls and keeps the curves and the text.
 */

const METHODS = [
  "beginPath",
  "moveTo",
  "lineTo",
  "bezierCurveTo",
  "stroke",
  "fill",
  "rect",
  "arc",
  "setLineDash",
  "setTransform",
  "fillRect",
  "strokeRect",
  "fillText",
  "strokeText",
  "closePath",
  "save",
  "clip",
  "restore",
  "drawImage",
];

export function plainSceneCtx(): CanvasRenderingContext2D {
  const noop = () => undefined;
  const ctx: Record<string, unknown> = {
    textAlign: "left",
    measureText: (text: string) => ({ width: text.length * 7 }),
  };
  for (const name of METHODS) ctx[name] = noop;
  return ctx as unknown as CanvasRenderingContext2D;
}

export interface Counted {
  ctx: CanvasRenderingContext2D;
  calls: Record<string, number>;
  /** Start and end of every cubic curve (world units under the last transform). */
  curves: Array<{ x1: number; y1: number; x2: number; y2: number }>;
  texts: string[];
  transforms: number[][];
}

export function countingCtx(): Counted {
  const calls: Record<string, number> = {};
  const curves: Counted["curves"] = [];
  const texts: string[] = [];
  const transforms: number[][] = [];
  let at = { x: 0, y: 0 };
  const ctx: Record<string, unknown> = {
    textAlign: "left",
    measureText: (text: string) => ({ width: text.length * 7 }),
  };
  for (const name of METHODS) {
    ctx[name] = (...args: number[]) => {
      calls[name] = (calls[name] ?? 0) + 1;
      if (name === "moveTo") at = { x: args[0], y: args[1] };
      if (name === "bezierCurveTo") {
        curves.push({ x1: at.x, y1: at.y, x2: args[4], y2: args[5] });
        at = { x: args[4], y: args[5] };
      }
      if (name === "fillText") texts.push(String(args[0]));
      if (name === "setTransform") transforms.push(args);
    };
  }
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls, curves, texts, transforms };
}
