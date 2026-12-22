// A painter made ready before there is a map to draw. Starting WebGL (the context, the shader programs)
// holds the page for a few hundred milliseconds: the page does it while it waits for the cluster's
// answer, when nothing moves, so the map that comes next takes over a painter that can draw at once.

import { GlPainter } from "@/lib/gl/painter";

export interface WarmPainter {
  canvas: HTMLCanvasElement;
  painter: GlPainter;
}

let spare: WarmPainter | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

export function glCanvasElement(): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.className = "fm-gl";
  return canvas;
}

/** Start the spare painter, one step per task. Does nothing without WebGL2 or when there is one. */
export function warmPainter(): void {
  if (spare !== null || timer !== undefined) return;
  const step = () => {
    timer = undefined;
    try {
      if (spare === null) {
        const canvas = glCanvasElement();
        spare = { canvas, painter: new GlPainter(canvas) };
      } else if (spare.painter.prepare()) return;
      timer = setTimeout(step, 0);
    } catch {
      dropWarmPainter();
    }
  };
  // After the page's own first picture.
  timer = setTimeout(step, 30);
}

/** Hand the spare over, ready or part way; null when there is none. */
export function takeWarmPainter(): WarmPainter | null {
  clearTimeout(timer);
  timer = undefined;
  const taken = spare;
  spare = null;
  return taken;
}

/** The page closed before a map took the spare. */
export function dropWarmPainter(): void {
  takeWarmPainter()?.painter.destroy();
}
