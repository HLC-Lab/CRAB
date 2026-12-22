// Strings rasterised once into one texture, at device pixels, and packed in rows. A batch of new
// strings is drawn into one staging canvas and uploaded in one call.

import { clampLinear } from "@/lib/gl/context";
import { spriteKey, type LabelItem } from "@/lib/gl/labelSet";

const SIZE = 2048;
const PAD = 3;
/**
 * New strings are rasterised for about this long in one frame: the names of a zoom step follow over
 * the next frames instead of holding one.
 */
const FRAME_MS = 3;
/** The height of the staging canvas, in device px: what one upload holds at most. */
const STRIP = 512;

export interface Sprite {
  /** Texture coordinates. */
  uv: [number, number, number, number];
  /** Size on screen, css px. */
  w: number;
  h: number;
  /** From the anchor (the text's start or centre, at its middle line) to the top-left, css px. */
  dx: number;
  dy: number;
}

/** The px size of a CSS font shorthand, which may start with a weight ("500 13px ..."). */
function fontPx(font: string): number {
  return Number(/([\d.]+)px/.exec(font)![1]);
}

export class Atlas {
  readonly texture: WebGLTexture;
  private readonly sprites = new Map<string, Sprite>();
  private readonly staging = document.createElement("canvas");
  /** Text widths are asked for again and again while the labels are chosen. */
  private readonly widths = new Map<string, number>();
  private readonly ruler = document.createElement("canvas").getContext("2d")!;
  private nextY = 0;
  private dpr = 1;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.texture = gl.createTexture()!;
    this.reset(1);
  }

  reset(dpr: number): void {
    const { gl } = this;
    this.dpr = dpr;
    this.sprites.clear();
    this.nextY = 0;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, SIZE, SIZE, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    clampLinear(gl);
  }

  measure(text: string, font: string): number {
    const key = `${font}|${text}`;
    let width = this.widths.get(key);
    if (width === undefined) {
      const ctx = this.ruler;
      if (ctx.font !== font) ctx.font = font;
      width = ctx.measureText(text).width;
      this.widths.set(key, width);
    }
    return width;
  }

  get(item: LabelItem): Sprite | undefined {
    return this.sprites.get(spriteKey(item));
  }

  /**
   * Rasterise the strings the atlas does not hold yet. A full atlas starts over. True when some
   * are left for the next frame.
   */
  add(items: LabelItem[], retried = false): boolean {
    const fresh = new Map<string, LabelItem>();
    for (const item of items)
      if (!this.sprites.has(spriteKey(item))) fresh.set(spriteKey(item), item);
    if (fresh.size === 0) return false;
    const start = performance.now();
    const d = this.dpr;
    const ctx = this.staging.getContext("2d")!;
    const placed: { key: string; item: LabelItem; x: number; y: number; w: number; h: number }[] =
      [];
    let x = 0;
    let y = 0;
    let row = 0;
    // Sizing the canvas clears it.
    this.staging.width = SIZE;
    this.staging.height = STRIP;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    for (const [key, item] of fresh) {
      ctx.font = item.font;
      const size = fontPx(item.font);
      const text = Math.min(ctx.measureText(item.text).width, item.maxWidth ?? Infinity);
      const w = Math.min(SIZE, Math.ceil((text + 2 * PAD) * d));
      const h = Math.ceil((size * 1.5 + 2 * PAD) * d);
      if (x + w > SIZE) {
        // The clock is read at the end of a row only: half empty rows would fill the atlas.
        if (y + row + h > STRIP || performance.now() - start >= FRAME_MS) break;
        x = 0;
        y += row;
        row = 0;
      }
      const p = { key, x, y, w, h };
      placed.push({ ...p, item });
      x += w;
      row = Math.max(row, h);
      ctx.setTransform(d, 0, 0, d, p.x, p.y);
      const tx = PAD;
      const ty = p.h / d / 2;
      if (item.pill !== undefined) {
        const wide = Math.ceil(ctx.measureText(item.text).width) + 8;
        ctx.fillStyle = item.pill.fill;
        ctx.globalAlpha = 0.92;
        ctx.fillRect(0, ty - size / 2 - 3, wide, size + 6);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = item.pill.border;
        ctx.lineWidth = 1;
        ctx.strokeRect(0.5, ty - size / 2 - 2.5, wide - 1, size + 5);
      }
      if (item.halo !== null) {
        ctx.save();
        ctx.lineWidth = 3;
        ctx.lineJoin = "round";
        ctx.strokeStyle = item.halo;
        ctx.globalAlpha = 0.85;
        ctx.strokeText(item.text, tx, ty, item.maxWidth);
        ctx.restore();
      }
      ctx.fillStyle = item.color;
      ctx.fillText(item.text, tx, ty, item.maxWidth);
    }
    const height = Math.min(STRIP, y + row);
    if (this.nextY + height > SIZE) {
      if (retried) return false;
      this.reset(d);
      return this.add(items, true);
    }
    for (const p of placed) {
      const { item } = p;
      const top = this.nextY + p.y;
      const w = p.w / d;
      const h = p.h / d;
      this.sprites.set(p.key, {
        uv: [p.x / SIZE, top / SIZE, (p.x + p.w) / SIZE, (top + p.h) / SIZE],
        w,
        h,
        dx: item.align === "center" ? -w / 2 : -PAD,
        dy: -h / 2,
      });
    }
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      this.nextY,
      SIZE,
      height,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      this.staging,
    );
    this.nextY += height;
    return placed.length < fresh.size;
  }

  free(): void {
    this.gl.deleteTexture(this.texture);
  }
}
