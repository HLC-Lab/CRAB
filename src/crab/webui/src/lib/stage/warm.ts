// A painter made ready before there is a map to draw. Starting WebGL (the context and the shader
// programs) takes a moment: the page does it while it waits for the cluster's answer, so the map
// that comes next can draw at once.

import { StagePainter } from "@/lib/stage/gl/painter";

export interface WarmPainter {
  canvas: HTMLCanvasElement;
  painter: StagePainter;
}

let spare: WarmPainter | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

/** A canvas with its painter. Throws where there is no WebGL2. */
export function makePainter(): WarmPainter {
  const canvas = document.createElement("canvas");
  canvas.className = "fm-canvas";
  return { canvas, painter: new StagePainter(canvas) };
}

/** Start the spare painter after the page's own first picture. */
export function warmPainter(): void {
  if (spare !== null || timer !== undefined) return;
  timer = setTimeout(() => {
    timer = undefined;
    try {
      spare = makePainter();
    } catch {
      // No WebGL2: the map says so when it comes.
    }
  }, 30);
}

/** The spare, or a painter made now. */
export function takePainter(): WarmPainter {
  clearTimeout(timer);
  timer = undefined;
  const taken = spare ?? makePainter();
  spare = null;
  return taken;
}

/** The page closed before a map took the spare. */
export function dropWarmPainter(): void {
  clearTimeout(timer);
  timer = undefined;
  spare?.painter.dispose();
  spare = null;
}
