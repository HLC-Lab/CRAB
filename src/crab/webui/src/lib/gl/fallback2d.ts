// The Canvas 2D picture, for a browser without WebGL2 or a context that was lost for good: the
// gesture bitmap of `fabricSceneCache.ts` over `drawScene`.

import { bitmapPlacement, covers, overscanView, type FrameScheduler } from "@/lib/fabricSceneCache";
import type { View } from "@/lib/fabricMapView";
import type { SceneTarget } from "@/lib/fabricSceneHit";
import { drawTop } from "@/lib/fabricSceneLabels";
import {
  drawHighlight,
  drawScene,
  type DrawStats,
  type SceneDrawInput,
} from "@/lib/fabricSceneRender";

export interface Frame2d {
  view: View;
  width: number;
  height: number;
  dpr: number;
  /** The draw input without the lit path, and with it. */
  base: SceneDrawInput;
  full: SceneDrawInput;
  hover: SceneTarget | null;
  pinned: SceneTarget | null;
  box: { x0: number; y0: number; x1: number; y1: number } | null;
}

export class Fallback2d {
  private bitmap: HTMLCanvasElement | null = null;
  /** The last bitmap canvas, so a gesture reuses its pixel buffer. */
  private spare: HTMLCanvasElement | null = null;
  private bitmapView: View = { x: 0, y: 0, k: 1 };
  private base: HTMLCanvasElement | null = null;
  private readonly stats: DrawStats = {
    level: "A",
    tileWidth: 0,
    tiles: 0,
    cables: 0,
    switches: 0,
  };

  constructor(private readonly scheduler: FrameScheduler) {}

  /** The picture that is kept no longer matches the data. */
  drop(): void {
    if (this.bitmap !== null) this.spare = this.bitmap;
    this.bitmap = null;
  }

  /** Forget everything (another bundle). */
  reset(): void {
    this.drop();
    this.base = null;
  }

  private highlightAndTop(ctx: CanvasRenderingContext2D, f: Frame2d): void {
    if (f.full.lit !== null || f.full.jobLit != null)
      drawHighlight(ctx, f.full, f.view, f.width, f.height, f.dpr);
    drawTop(ctx, {
      input: f.base,
      view: f.view,
      width: f.width,
      height: f.height,
      dpr: f.dpr,
      hover: f.hover,
      pinned: f.pinned,
      box: f.box,
    });
  }

  private kept(ctx: CanvasRenderingContext2D, f: Frame2d): void {
    ctx.setTransform(f.dpr, 0, 0, f.dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = f.base.colors.bg;
    ctx.fillRect(0, 0, f.width, f.height);
    const base = this.base!;
    ctx.drawImage(base, 0, 0, base.width, base.height, 0, 0, f.width, f.height);
  }

  /** The crisp picture for the current view: the base into its cache, then the stage over it. */
  private crisp(ctx: CanvasRenderingContext2D, f: Frame2d): void {
    const bw = Math.max(1, Math.round(f.width * f.dpr));
    const bh = Math.max(1, Math.round(f.height * f.dpr));
    const base = (this.base ??= document.createElement("canvas"));
    if (base.width !== bw) base.width = bw;
    if (base.height !== bh) base.height = bh;
    const bctx = base.getContext("2d");
    if (bctx === null) return;
    drawScene(bctx, f.base, f.view, f.width, f.height, f.dpr, this.stats);
    this.kept(ctx, f);
    this.highlightAndTop(ctx, f);
  }

  /** Draw what the scheduler asks for. True when it drew the crisp picture. */
  paint(ctx: CanvasRenderingContext2D, f: Frame2d): boolean {
    const { view, width, height, dpr } = f;
    const bm = this.bitmap;
    const place =
      bm !== null ? bitmapPlacement(this.bitmapView, bm.width / dpr, bm.height / dpr, view) : null;
    const action = this.scheduler.next(bm !== null, place !== null && covers(place, width, height));
    if (action === "idle") return false;
    if (action === "crisp" || (action === "highlight" && this.base === null)) {
      this.drop();
      this.crisp(ctx, f);
      return true;
    }
    if (action === "highlight") {
      this.kept(ctx, f);
      this.highlightAndTop(ctx, f);
      return false;
    }
    if (action === "rebuild") {
      const ov = overscanView(view, width, height);
      const next = (this.bitmap ??= this.spare ?? document.createElement("canvas"));
      // Setting a canvas size reallocates its pixels, which a software raster pays for.
      const bw = Math.max(1, Math.round(ov.w * dpr));
      const bh = Math.max(1, Math.round(ov.h * dpr));
      if (next.width !== bw) next.width = bw;
      if (next.height !== bh) next.height = bh;
      const bctx = next.getContext("2d");
      if (bctx === null) return false;
      drawScene(bctx, f.base, ov.view, ov.w, ov.h, dpr, this.stats);
      this.bitmapView = ov.view;
      this.scheduler.bitmapDrawn();
    }
    const map = this.bitmap;
    if (map === null) return false;
    // The bitmap, moved and stretched to the view: all the work a frame of a gesture does.
    const p = bitmapPlacement(this.bitmapView, map.width / dpr, map.height / dpr, view);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = f.base.colors.bg;
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(map, 0, 0, map.width, map.height, p.dx, p.dy, p.dw, p.dh);
    if (f.full.lit !== null || f.full.jobLit != null)
      drawHighlight(ctx, f.full, view, width, height, dpr);
    return false;
  }
}
