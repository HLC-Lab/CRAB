// The fabric map's canvas plumbing: the animation frame loop, sizing the canvas for the screen's
// pixel density, watching the box for resizes and the page for a theme change, and reading the
// palette from the page's custom properties. `FabricMap.vue` owns the data and the events; this
// owns when and how big the picture is painted. The browser objects are the host's to hand over,
// so a test can run it with fakes.

import { DEFAULT_COLORS, readColors, type FabColors } from "@/lib/fabricDraw";
import type { Lod } from "@/lib/fabricLayout";
import type { FabricMapController } from "@/lib/fabricMapController";

export function prefersReducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** What one paint needs besides the data: the 2D context, the size and the palette. */
export interface PaintTarget {
  ctx: CanvasRenderingContext2D;
  controller: FabricMapController;
  width: number;
  height: number;
  dpr: number;
  colors: FabColors;
}

export interface CanvasHost {
  canvas(): HTMLCanvasElement | null;
  /** The element whose size the canvas follows and whose custom properties hold the palette. */
  root(): HTMLElement | null;
  controller(): FabricMapController | null;
  paint(target: PaintTarget): void;
  /** The box changed size (CSS pixels). */
  resized(width: number, height: number): void;
  /** The level of detail changed during a frame. */
  lodChanged(lod: Lod): void;
}

export class MapCanvas {
  width = 0;
  height = 0;
  private dpr = 1;
  private colors: FabColors = DEFAULT_COLORS;
  private colorsStale = true;
  private frameId = 0;
  private lod: Lod | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private themeObserver: MutationObserver | null = null;

  constructor(private readonly host: CanvasHost) {}

  /** Ask for a frame; many calls before it runs make one frame. */
  request(): void {
    if (this.frameId !== 0 || typeof requestAnimationFrame !== "function") return;
    this.frameId = requestAnimationFrame((now) => this.frame(now));
  }

  private frame(now: number): void {
    this.frameId = 0;
    const ctl = this.host.controller();
    const more = ctl !== null && ctl.step(now);
    this.draw();
    if (more) this.request();
  }

  /** Paint now, without waiting for a frame. */
  draw(): void {
    const el = this.host.canvas();
    const ctl = this.host.controller();
    if (el === null || ctl === null || this.width === 0) return;
    const ctx = el.getContext("2d");
    if (ctx === null) return;
    const root = this.host.root();
    if (this.colorsStale && root !== null) {
      const style = getComputedStyle(root);
      this.colors = readColors((name) => style.getPropertyValue(name));
      this.colorsStale = false;
    }
    this.host.paint({
      ctx,
      controller: ctl,
      width: this.width,
      height: this.height,
      dpr: this.dpr,
      colors: this.colors,
    });
    if (ctl.lod !== this.lod) {
      this.lod = ctl.lod;
      this.host.lodChanged(ctl.lod);
    }
  }

  /** Size the canvas to its box and the screen's pixel density, then paint in the same task. */
  measure(): void {
    const el = this.host.canvas();
    if (el === null) return;
    this.dpr = (typeof devicePixelRatio === "number" && devicePixelRatio) || 1;
    this.width = el.clientWidth;
    this.height = el.clientHeight;
    el.width = Math.max(1, Math.round(this.width * this.dpr));
    el.height = Math.max(1, Math.round(this.height * this.dpr));
    this.host.resized(this.width, this.height);
    this.host.controller()?.setSize(this.width, this.height);
    // Setting the canvas size cleared it: paint again so a resize never shows a blank.
    this.draw();
    this.request();
  }

  /** A new controller replaced the old one: forget the level and paint. */
  reset(): void {
    this.lod = null;
  }

  /** Start watching the box and the theme. */
  start(): void {
    const root = this.host.root();
    if (typeof ResizeObserver !== "undefined" && root !== null) {
      this.resizeObserver = new ResizeObserver(() => this.measure());
      this.resizeObserver.observe(root);
    }
    if (typeof MutationObserver !== "undefined") {
      this.themeObserver = new MutationObserver(() => {
        this.colorsStale = true;
        this.request();
      });
      this.themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["class"],
      });
    }
  }

  stop(): void {
    if (this.frameId !== 0 && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this.frameId);
    }
    this.frameId = 0;
    this.resizeObserver?.disconnect();
    this.themeObserver?.disconnect();
    this.resizeObserver = null;
    this.themeObserver = null;
  }
}
