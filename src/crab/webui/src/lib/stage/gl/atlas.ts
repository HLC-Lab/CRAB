// Glyphs made by the browser's own font engine at the device size they are shown at, kept in one
// single channel texture and drawn on whole pixels. A frame spends about 3 ms on new ones.

import { MEASURE_PX, makeMetrics, movingSize, type Pen } from "@/lib/stage/gl/text";

const SIDE = 2048;
const PAD = 2;
const BUDGET_MS = 3;
/** Floats of one glyph quad: box (device px), atlas box, colour. */
export const GLYPH_FLOATS = 12;

export interface FontSpec {
  family: "ui" | "mono";
  strong: boolean;
}

interface Glyph {
  u: number;
  v: number;
  w: number;
  h: number;
  /** From the pen and the baseline to the quad's top left. */
  dx: number;
  dy: number;
}

interface Face {
  key: string;
  css: (px: number) => string;
  metrics: ReturnType<typeof makeMetrics>;
}

interface Shelf {
  x: number;
  y: number;
  h: number;
}

export class GlyphAtlas {
  readonly texture: WebGLTexture;
  private readonly ctx: CanvasRenderingContext2D;
  /** By face and size, then by letter and quarter pixel. */
  private readonly glyphs = new Map<string, Map<number, Glyph>>();
  private readonly faces = new Map<string, Face>();
  private shelves: Shelf[] = [];
  private bottom = 1;
  private families = { ui: "sans-serif", mono: "monospace" };
  private spent = 0;
  /** Set when a glyph was put off: the frame is not final. */
  pending = false;
  /** Quads of this frame. */
  data = new Float32Array(GLYPH_FLOATS * 8192);
  n = 0;

  constructor(private readonly gl: WebGL2RenderingContext) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 256;
    this.ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    this.texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8, SIDE, SIDE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  setFonts(ui: string, mono: string): void {
    if (ui === this.families.ui && mono === this.families.mono) return;
    this.families = { ui, mono };
    this.clear();
  }

  /** Everything is made again: new fonts, or a full texture. */
  clear(): void {
    this.glyphs.clear();
    this.faces.clear();
    this.shelves = [];
    this.bottom = 1;
  }

  start(): void {
    this.n = 0;
    this.spent = 0;
    this.pending = false;
  }

  private face(font: FontSpec): Face {
    const key = `${font.family}${font.strong ? "b" : ""}`;
    let f = this.faces.get(key);
    if (!f) {
      const weight = font.strong ? 600 : 400;
      const family = this.families[font.family];
      const css = (px: number) => `${weight} ${px}px ${family}`;
      const metrics = makeMetrics((s) => {
        this.ctx.font = css(MEASURE_PX);
        return this.ctx.measureText(s).width;
      });
      this.faces.set(key, (f = { key, css, metrics }));
    }
    return f;
  }

  /** Width of a string at `px` device px. */
  width(text: string, font: FontSpec, px: number): number {
    return (this.face(font).metrics.pen(text).width * px) / MEASURE_PX;
  }

  private cell(w: number, h: number): { x: number; y: number } | null {
    for (const s of this.shelves)
      if (s.h === h && s.x + w <= SIDE) {
        const x = s.x;
        s.x += w;
        return { x, y: s.y };
      }
    if (this.bottom + h > SIDE) return null;
    const shelf = { x: w, y: this.bottom, h };
    this.bottom += h;
    this.shelves.push(shelf);
    return { x: 0, y: shelf.y };
  }

  private make(face: Face, ch: string, px: number, phase: number): Glyph {
    const t0 = performance.now();
    const { ctx, gl } = this;
    const adv = (face.metrics.advance(ch) * px) / MEASURE_PX;
    const w = Math.min(256, Math.ceil(adv) + 2 * PAD + 1);
    const h = Math.min(256, Math.ceil(px * 1.36) + 2 * PAD);
    const base = Math.ceil(px * 1.03) + PAD;
    let spot = this.cell(w, h);
    if (!spot) {
      this.clear();
      this.pending = true;
      spot = this.cell(w, h)!;
    }
    ctx.clearRect(0, 0, w, h);
    ctx.font = face.css(px);
    ctx.fillStyle = "#fff";
    ctx.textBaseline = "alphabetic";
    // A digit narrower than the figure width sits in its middle.
    const lead = (adv - ctx.measureText(ch).width) / 2;
    ctx.fillText(ch, PAD + phase + Math.max(0, lead), base);
    const rgba = ctx.getImageData(0, 0, w, h).data;
    const alpha = new Uint8Array(w * h);
    for (let i = 0; i < alpha.length; i++) alpha[i] = rgba[i * 4 + 3];
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, spot.x, spot.y, w, h, gl.RED, gl.UNSIGNED_BYTE, alpha);
    const glyph = { u: spot.x, v: spot.y, w, h, dx: -PAD, dy: -base };
    this.spent += performance.now() - t0;
    return glyph;
  }

  /**
   * Queue a string at (x, baseline) in device px. `px` is its device size; while the zoom `moving`s
   * glyphs of a near size are scaled. A detail line that would run over the frame's budget is left for
   * the next frame; a name is never left out.
   */
  add(
    text: string,
    font: FontSpec,
    px: number,
    x: number,
    baseline: number,
    color: readonly [number, number, number, number],
    alpha: number,
    moving: boolean,
    detail: boolean,
  ): void {
    const face = this.face(font);
    const exact = Math.max(6, Math.round(px));
    const at = moving ? movingSize(exact) : exact;
    if (this.queue(face, text, at, px / at, x, baseline, color, alpha, detail && at === exact))
      return;
    // Over budget: the nearest ready size stands in for this frame.
    this.pending = true;
    const near = movingSize(exact);
    this.queue(face, text, near, px / near, x, baseline, color, alpha, detail);
  }

  private queue(
    face: Face,
    text: string,
    at: number,
    scale: number,
    x: number,
    baseline: number,
    color: readonly [number, number, number, number],
    alpha: number,
    mayWait: boolean,
  ): boolean {
    const pen = face.metrics.pen(text);
    const unit = at / MEASURE_PX;
    const exact = Math.abs(scale - 1) < 0.001;
    const x0 = exact ? Math.round(x) : x;
    const y0 = Math.round(baseline);
    const from = this.n;
    this.room(pen);
    // Small text is placed to a quarter of a pixel, so its letters are spaced as native text is.
    const phases = at <= 30 ? 4 : 1;
    const size = `${face.key}|${at}`;
    let glyphs = this.glyphs.get(size);
    if (!glyphs) this.glyphs.set(size, (glyphs = new Map()));
    for (let i = 0; i < pen.chars.length; i++) {
      const ch = pen.chars[i];
      if (ch === " ") continue;
      const left = pen.x[i] * unit;
      let whole = Math.floor(left);
      let phase = Math.round((left - whole) * phases);
      if (phase === phases) {
        phase = 0;
        whole++;
      }
      const key = ch.codePointAt(0)! * 4 + phase;
      let glyph = glyphs.get(key);
      if (!glyph) {
        if (mayWait && this.spent >= BUDGET_MS) {
          this.n = from;
          return false;
        }
        glyph = this.make(face, ch, at, phase / phases);
        // A full texture started over: the map for this size is a new one.
        glyphs = this.glyphs.get(size) ?? new Map();
        this.glyphs.set(size, glyphs);
        glyphs.set(key, glyph);
      }
      const o = this.n++ * GLYPH_FLOATS;
      const d = this.data;
      d[o] = x0 + (whole + glyph.dx) * scale;
      d[o + 1] = y0 + glyph.dy * scale;
      d[o + 2] = glyph.w * scale;
      d[o + 3] = glyph.h * scale;
      d[o + 4] = glyph.u;
      d[o + 5] = glyph.v;
      d[o + 6] = glyph.w;
      d[o + 7] = glyph.h;
      d[o + 8] = color[0];
      d[o + 9] = color[1];
      d[o + 10] = color[2];
      d[o + 11] = color[3] * alpha;
    }
    return true;
  }

  private room(pen: Pen): void {
    const need = (this.n + pen.chars.length) * GLYPH_FLOATS;
    if (need <= this.data.length) return;
    const grown = new Float32Array(need * 2);
    grown.set(this.data);
    this.data = grown;
  }

  free(): void {
    this.gl.deleteTexture(this.texture);
  }
}
