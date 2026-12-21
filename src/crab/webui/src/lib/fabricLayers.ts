// The map's two layers. The static layer (background, frames, links, switches, nodes, group names)
// only changes when the view, the data or the selection does; it is painted into an offscreen canvas
// and put on the screen in one `drawImage` per frame. The overlay (lit links, rings, hover, words of
// the links under the pointer, the drag box) is painted over it every frame. A pointer that moves
// across the map therefore costs one overlay, not the whole picture; a pan or zoom repaints both.
// The browser's canvas is the host's to hand over (`SurfaceFactory`), so a test runs it with fakes.

import { drawFabric, drawOverlay, drawStatic, type DrawFrame } from "@/lib/fabricDraw";
import type { FabricLayout } from "@/lib/fabricLayout";

export interface Surface {
  canvas: { width: number; height: number };
  ctx: CanvasRenderingContext2D;
}

/** An offscreen surface of this many device pixels, or null where there is none (no DOM). */
export type SurfaceFactory = (width: number, height: number) => Surface | null;

export function domSurface(width: number, height: number): Surface | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  return ctx === null ? null : { canvas, ctx };
}

const ids = new WeakMap<object, number>();
let nextId = 1;

/** A number that names an object for as long as it lives, to tell "the same one" in a key. */
export function idOf(value: object | null | undefined): number {
  if (value === null || value === undefined) return 0;
  let id = ids.get(value);
  if (id === undefined) {
    id = nextId++;
    ids.set(value, id);
  }
  return id;
}

const hasGlobal = new WeakMap<FabricLayout, boolean>();

/** Whether the layout has global links, whose look follows the hovered group even with the view unmoved. */
function followsHover(layout: FabricLayout): boolean {
  let known = hasGlobal.get(layout);
  if (known === undefined) {
    known = layout.cables.some((c) => c.kind === "global");
    hasGlobal.set(layout, known);
  }
  return known;
}

function hoverKey(f: DrawFrame): string {
  const h = f.hover;
  if (h === null || !followsHover(f.layout)) return "";
  return h.kind === "node" ? `n${f.index.leafOf[h.node]}` : "group" in h ? `g${h.group}` : "";
}

/**
 * What the static layer depends on, as a string: equal keys mean the static layer would paint the
 * same picture. `version` is the page's counter for data that changes in place.
 */
export function staticKey(f: DrawFrame, version = 0): string {
  const { view } = f;
  const sel = f.selection;
  return [
    `${f.width}x${f.height}@${f.dpr}`,
    `${view.x.toFixed(2)},${view.y.toFixed(2)},${view.k.toFixed(5)}`,
    `c${idOf(f.colors)}`,
    `l${idOf(f.layout)}`,
    `s${idOf(f.states)}`,
    `o${idOf(f.overlay)}`,
    `L${idOf(f.cableLoad)}`,
    `v${version}`,
    `sel${idOf(sel)}:${sel === null ? 0 : sel.version}`,
    hoverKey(f),
  ].join("|");
}

export class FrameLayers {
  /** How many times the static layer was painted: a frame that reuses it does not count. */
  redraws = 0;
  private surface: Surface | null = null;
  private key = "";
  private labels: number[] = [];

  constructor(private readonly factory: SurfaceFactory = domSurface) {}

  /** Paint a frame: the static layer from its surface (made again when `key` changed), then the overlay. */
  paint(ctx: CanvasRenderingContext2D, f: DrawFrame, key: string): void {
    const w = Math.max(1, Math.round(f.width * f.dpr));
    const h = Math.max(1, Math.round(f.height * f.dpr));
    if (
      this.surface === null ||
      this.surface.canvas.width !== w ||
      this.surface.canvas.height !== h
    ) {
      this.surface = this.factory(w, h);
      this.key = "";
    }
    if (this.surface === null) {
      drawFabric(ctx, f);
      return;
    }
    if (key !== this.key) {
      this.labels = drawStatic(this.surface.ctx, f);
      this.key = key;
      this.redraws += 1;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.surface.canvas as unknown as CanvasImageSource, 0, 0);
    drawOverlay(ctx, f, this.labels);
  }

  /** Forget the static layer: the next frame paints it again. */
  invalidate(): void {
    this.key = "";
  }
}
