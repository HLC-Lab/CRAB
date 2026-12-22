// The nine state glyphs as one strip of textures, drawn with the same paths as the 2D map.

import type { FabColors } from "@/lib/fabricDrawColors";
import { glyphPath } from "@/lib/fabricDrawNodes";
import { BUCKET_COUNT, UNKNOWN_BUCKET } from "@/lib/fabricIndex";

export function drawGlyphStrip(
  ctx: CanvasRenderingContext2D,
  colors: FabColors,
  size: number,
  r: number,
  stroke: number,
): void {
  ctx.lineWidth = stroke;
  ctx.lineCap = "round";
  for (let b = 0; b < BUCKET_COUNT; b++) {
    const ink = b === UNKNOWN_BUCKET ? colors.text3 : colors.ink;
    ctx.strokeStyle = ink;
    ctx.fillStyle = ink;
    for (const solid of [false, true]) {
      ctx.beginPath();
      glyphPath(ctx, b, size * (b + 0.5), size / 2, r, solid);
      if (solid) ctx.fill();
      else ctx.stroke();
    }
  }
}
