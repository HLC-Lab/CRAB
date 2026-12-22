// The WebGL2 picture of the scene map. It owns the GPU objects, uploads the dynamic bytes only when
// their inputs change and draws one frame from a `Frame`: the camera is a uniform, so a gesture
// moves no data.

import { linkMiddle } from "@/lib/fabricSceneLink";
import type { FabColors, Overlay } from "@/lib/fabricDrawColors";
import { UNKNOWN_BUCKET, type AppliedStates } from "@/lib/fabricIndex";
import type { View } from "@/lib/fabricMapView";
import type { SceneLit } from "@/lib/fabricSceneFocus";
import { targetKey, type SceneTarget } from "@/lib/fabricSceneHit";
import type { NodeInteriors } from "@/lib/fabricSceneNodeKinds";
import type { SceneTraffic } from "@/lib/fabricSceneOverlays";
import type { SceneDrawInput } from "@/lib/fabricSceneRender";
import type { SceneBundle } from "@/lib/fabricSceneUse";
import type { NodeSelection } from "@/lib/selection";
import { cameraOf } from "@/lib/gl/camera";
import { LitChannels } from "@/lib/gl/channels";
import { mixColor, parseColor } from "@/lib/gl/color";
import { fill, freeBatch, makeBatch, Program, type Batch } from "@/lib/gl/context";
import { buildGeometry, linkSpacing, type Geometry, type Layer } from "@/lib/gl/geometry";
import { drawGlyphStrip } from "@/lib/gl/glyphs";
import { HL_BYTES } from "@/lib/gl/highlight";
import { LabelLayer } from "@/lib/gl/labelLayer";
import type { LabelItem } from "@/lib/gl/labelSet";
import { outlineRects } from "@/lib/gl/outline";
import { markRects, paint, selectionRects, setRect, RECT_BYTES, type Extra } from "@/lib/gl/paint";
import type { InternalsMode } from "@/lib/fabricSceneLod";
import { drawMap, weightsOf, type Batches, type Pass } from "@/lib/gl/scenePass";
import * as glsl from "@/lib/gl/shaders";
import { cardWeight, drawSketches } from "@/lib/gl/sketches";
import { SpriteCache, SPRITE_PAD } from "@/lib/gl/sprites";
import { Stale } from "@/lib/gl/uploads";

/** What one frame shows. The arrays of `states` are not reactive: `stamp` says they changed. */
export interface Frame {
  view: View;
  width: number;
  height: number;
  dpr: number;
  now: number;
  gesturing: boolean;
  /** No fades (reduced motion). */
  still: boolean;
  colors: FabColors;
  /** The theme's accent, for the hovered path. */
  accent: string;
  states: AppliedStates | null;
  stamp: number;
  overlay: Overlay | null;
  jobLit: Uint8Array | null;
  traffic: SceneTraffic | null;
  selection: NodeSelection | null;
  /** The hovered thing (outlined) and the pinned one. */
  hover: SceneTarget | null;
  pinned: SceneTarget | null;
  /** The path the hover previews, and the one a pin or the selection holds. */
  hoverLit: SceneLit | null;
  pinLit: SceneLit | null;
  hoverPart: { node: number; id: string } | null;
  interiors: NodeInteriors | null;
  /** The "Internals" switch. */
  internals: InternalsMode;
}

const SOURCES = {
  rect: [glsl.RECT_VS, glsl.RECT_FS],
  curve: [glsl.CURVE_VS, glsl.CURVE_FS],
  glyph: [glsl.GLYPH_VS, glsl.TEXTURE_FS],
  sprite: [glsl.SPRITE_VS, glsl.TEXTURE_FS],
  label: [glsl.LABEL_VS, glsl.TEXTURE_FS],
} as const;

type Programs = Record<keyof typeof SOURCES, Program>;

export class GlPainter {
  private readonly gl: WebGL2RenderingContext;
  private programs: Partial<Programs> = {};
  private sprites!: SpriteCache;
  private labels: LabelLayer | null = null;
  private batches: Batches | null = null;
  private geometry: Geometry | null = null;
  private bundle: SceneBundle | null = null;
  private readonly stale = new Stale();
  private readonly channels = new LitChannels<Batch>();
  private readonly names = new WeakMap<object, number>();
  private nameCount = 0;
  private lastNow = 0;
  private warm = false;
  private dprSeen = 1;
  private themeSeen: FabColors | null = null;
  private spacing = { cables: 0, pairs: 0 };

  constructor(private readonly canvas: HTMLCanvasElement) {
    // A software WebGL redraws the whole map each frame: the cached 2D path is faster there.
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      failIfMajorPerformanceCaveat: true,
    });
    if (gl === null) throw new Error("no WebGL2");
    this.gl = gl;
  }

  /**
   * One step of the set-up, true once the painter can draw. Compiling a shader program holds the
   * page, so a caller that has time spreads the programs over several tasks.
   */
  prepare(): boolean {
    if (this.labels !== null) return true;
    const { gl, programs } = this;
    const name = (Object.keys(SOURCES) as (keyof Programs)[]).find((n) => !(n in programs));
    if (name !== undefined) {
      const [vertex, fragment] = SOURCES[name];
      programs[name] = new Program(gl, vertex, fragment);
      return false;
    }
    this.sprites = new SpriteCache(gl);
    this.labels = new LabelLayer(gl);
    this.labels!.reset(this.dprSeen);
    return true;
  }

  /** Build the static instances of a bundle; everything dynamic is written by the next frame. */
  setBundle(bundle: SceneBundle): void {
    while (!this.prepare());
    this.freeBatches();
    this.bundle = bundle;
    const { scene, layout, geo } = bundle;
    const geometry = buildGeometry(scene, layout, geo);
    this.geometry = geometry;
    const { gl } = this;
    const build = <K extends string>(layers: Record<K, Layer>, shape: "rect" | "curve") => {
      const out = {} as Record<K, Batch>;
      for (const name of Object.keys(layers) as K[]) out[name] = makeBatch(gl, layers[name], shape);
      return out;
    };
    const empty = (shape: "rect" | "curve") => {
      const none: Layer = { n: 0, data: new Float32Array(), ids: new Int32Array(), entity: "none" };
      return makeBatch(gl, none, shape);
    };
    this.batches = {
      curves: build(geometry.curves, "curve"),
      rects: build(geometry.rects, "rect"),
      glyphs: makeBatch(gl, geometry.rects.tiles, "rect"),
      selection: { tiles: empty("rect"), leaves: empty("rect"), islands: empty("rect") },
      marks: { tiles: empty("rect"), leaves: empty("rect") },
      outline: { rects: empty("rect"), curves: empty("curve") },
    };
    this.spacing = {
      cables: linkSpacing(scene, geo, scene.cables.n),
      pairs: linkSpacing(scene, geo, scene.pairs.n),
    };
    this.stale.clear();
    this.labels!.forget();
  }

  /** After `webglcontextrestored`: every GPU object is made again. */
  restore(): void {
    this.warm = false;
    // The old handles died with the context: forget them instead of deleting them.
    this.batches = null;
    this.channels.reset();
    this.themeSeen = null;
    this.programs = {};
    this.labels = null;
    while (!this.prepare());
    if (this.bundle) this.setBundle(this.bundle);
  }

  resize(width: number, height: number, dpr: number): void {
    const w = Math.max(1, Math.round(width * dpr));
    const h = Math.max(1, Math.round(height * dpr));
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
    if (dpr !== this.dprSeen) {
      this.dprSeen = dpr;
      this.labels?.reset(dpr);
      this.sprites?.clear();
    }
  }

  /** The node details changed: the sketches are drawn again. */
  forgetSketches(): void {
    this.sprites?.clear();
  }

  private freeBatches(): void {
    this.channels.reset();
    if (this.batches === null) return;
    const { curves, rects, glyphs, selection, marks, outline } = this.batches;
    for (const set of [curves, rects, selection, marks, outline])
      for (const batch of Object.values(set)) freeBatch(this.gl, batch);
    freeBatch(this.gl, glyphs);
    this.batches = null;
  }

  destroy(): void {
    this.freeBatches();
    this.sprites?.clear();
    this.labels?.free();
    for (const p of Object.values(this.programs)) this.gl.deleteProgram(p.handle);
  }

  /** Replace a batch whose instances changed; they stay bright while the rest eases back. */
  private replace(old: Batch, extra: Extra, shape: "rect" | "curve" = "rect"): Batch {
    freeBatch(this.gl, old);
    const batch = makeBatch(this.gl, extra.layer, shape);
    fill(this.gl, batch.dynamic, extra.bytes);
    const bright = new Uint8Array(batch.n * HL_BYTES);
    for (let i = 3; i < bright.length; i += HL_BYTES) bright[i] = 255;
    fill(this.gl, batch.lit, bright);
    return batch;
  }

  /** Upload what went stale since the last frame. */
  private update(f: Frame, batches: Batches): void {
    const { scene, layout, geo } = this.bundle!;
    const { gl, stale } = this;
    if (this.themeSeen !== f.colors) {
      this.themeSeen = f.colors;
      this.labels!.reset(f.dpr);
      this.sprites.clear();
    }
    const input = {
      scene,
      layout,
      geo,
      colors: f.colors,
      states: f.states,
      overlay: f.overlay,
      jobLit: f.jobLit,
      traffic: f.traffic,
    };
    if (stale.changed("paint", [f.states, f.stamp, f.overlay, f.traffic, f.colors])) {
      const painted = paint(this.geometry!, input);
      for (const name of Object.keys(painted.curves) as (keyof typeof painted.curves)[])
        fill(gl, batches.curves[name].dynamic, painted.curves[name]);
      for (const name of Object.keys(painted.rects) as (keyof typeof painted.rects)[])
        fill(gl, batches.rects[name].dynamic, painted.rects[name]);
      const buckets = new Uint8Array(scene.nodes.n * RECT_BYTES);
      for (let n = 0; n < scene.nodes.n; n++) {
        const code = f.states === null ? UNKNOWN_BUCKET : f.states.codes[scene.nodes.host[n]];
        setRect(buckets, n, [code, 0, 0, 0]);
      }
      fill(gl, batches.glyphs.dynamic, buckets);
    }
    if (stale.changed("marks", [f.overlay, f.jobLit, f.colors])) {
      const marks = markRects(input);
      batches.marks.tiles = this.replace(batches.marks.tiles, marks.tiles);
      batches.marks.leaves = this.replace(batches.marks.leaves, marks.leaves);
    }
    if (stale.changed("text", [f.states, f.stamp, f.colors, f.internals])) this.labels!.forget();
    if (stale.changed("selection", [f.selection, f.selection?.version, f.colors])) {
      const rects = selectionRects(scene, layout, geo, f.colors, f.selection);
      const s = batches.selection;
      s.tiles = this.replace(s.tiles, rects.tiles);
      s.leaves = this.replace(s.leaves, rects.leaves);
      s.islands = this.replace(s.islands, rects.islands);
    }
    const hover = f.hover ? targetKey(f.hover) : "";
    const pinned = f.pinned ? targetKey(f.pinned) : "";
    if (stale.changed("outline", [hover, pinned, f.colors])) {
      const made = outlineRects(layout, geo, f.colors, f.hover, f.pinned);
      batches.outline.rects = this.replace(batches.outline.rects, made.rects);
      batches.outline.curves = this.replace(batches.outline.curves, made.curves, "curve");
    }
    this.channels.update(
      [...Object.values(batches.curves), ...Object.values(batches.rects), batches.glyphs],
      scene,
      layout,
      f,
      (batch, bytes) => fill(gl, batch.lit, bytes),
    );
  }

  /** The scene nodes in view (`pad` px round it). */
  private nodesIn(view: View, width: number, height: number, pad = 8): number[] {
    const ids: number[] = [];
    const k = view.k;
    this.bundle!.geo.grids.tiles.query(
      (-view.x - pad) / k,
      (-view.y - pad) / k,
      (width - view.x + pad) / k,
      (height - view.y + pad) / k,
      ids,
    );
    return ids;
  }

  private drawInput(f: Frame): SceneDrawInput {
    const { scene, layout, geo } = this.bundle!;
    return {
      scene,
      layout,
      geo,
      colors: f.colors,
      states: f.states,
      selection: f.selection,
      lit: null,
      litColor: f.colors.select,
      overlay: f.overlay,
      interiors: f.interiors,
      internals: f.internals,
    };
  }

  private linkLabels(f: Frame): LabelItem[] {
    const { scene, geo } = this.bundle!;
    const out: LabelItem[] = [];
    for (const target of [f.pinned, f.hover]) {
      if (target === null || target.kind !== "pair") continue;
      const i = target.pair;
      const n = scene.pairs.count[i];
      const p = geo.pair;
      const [x, y] = linkMiddle(p.x1[i], p.y1[i], p.x2[i], p.y2[i], p.route[i]);
      out.push({
        text: `${n} ${n === 1 ? "link" : "links"}`,
        font: `10.5px ${f.colors.mono}`,
        color: f.colors.text,
        halo: null,
        align: "left",
        wx: x + 9 / f.view.k,
        wy: y,
        alpha: 1,
        pill: { fill: f.colors.frame, border: f.colors.frameBorder },
      });
    }
    return out;
  }

  /** The camera uniforms of the textured programs. */
  private aim(program: Program, f: Frame): void {
    const { gl } = this;
    const cam = cameraOf(f.view);
    gl.useProgram(program.handle);
    gl.uniform2f(program.at("uCamHi"), cam.hi[0], cam.hi[1]);
    gl.uniform2f(program.at("uCamLo"), cam.lo[0], cam.lo[1]);
    gl.uniform1f(program.at("uK"), cam.k);
    gl.uniform2f(program.at("uRes"), f.width, f.height);
    gl.uniform1f(program.at("uDpr"), f.dpr);
    gl.uniform1i(program.at("uTex"), 0);
  }

  private sketches(f: Frame, pin: number): void {
    const { wt } = weightsOf(f.view, f);
    if (cardWeight(this.bundle!.scene.small, wt) <= 0.01 && wt.E1 <= 0.01) return;
    this.aim(this.programs.sprite!, f);
    drawSketches({
      gl: this.gl,
      program: this.programs.sprite!,
      cache: this.sprites,
      input: this.drawInput(f),
      view: f.view,
      dpr: f.dpr,
      wt,
      gesturing: f.gesturing,
      states: f.states,
      overlay: f.overlay,
      colors: f.colors,
      interiors: f.interiors,
      hoverPart: f.hoverPart,
      ids: this.nodesIn(f.view, f.width, f.height),
      alphaOf: (n) => {
        const bright = f.pinLit?.node[n] === 1;
        return (f.traffic !== null ? 0.45 : 1) * (bright ? 1 : 1 - 0.4 * pin);
      },
      nameOf: (interior) => {
        let name = this.names.get(interior);
        if (name === undefined) this.names.set(interior, (name = ++this.nameCount));
        return name;
      },
    });
  }

  private glyphs(f: Frame, pass: Pass): void {
    const { tw, wt } = weightsOf(f.view, f);
    const faded = f.traffic !== null ? 0.45 : 1;
    const alpha = wt.stateGlyph * faded;
    const fault = wt.faultGlyph * faded;
    if (this.bundle!.scene.small || fault < 0.02) return;
    const r = Math.round(Math.min(8, Math.max(2, tw * 0.13)) * 2) / 2;
    const stroke = Math.round(Math.max(1, tw * 0.05) * 2) / 2;
    const size = Math.ceil(2 * r + stroke + 2);
    // The strip is exactly 9 slots of `size`: the sprite's padding is taken back out of it.
    const strip = this.sprites.get(
      `g|${r}|${stroke}`,
      9 * size - 2 * SPRITE_PAD,
      size - 2 * SPRITE_PAD,
      f.dpr,
      false,
      (ctx) => {
        ctx.translate(-SPRITE_PAD, -SPRITE_PAD);
        drawGlyphStrip(ctx, f.colors, size, r, stroke);
      },
    );
    if (strip !== null) pass.glyphs(this.batches!.glyphs, alpha, fault, size, strip.texture);
  }

  /**
   * Draw nothing once with the programs the first view does not use, so the driver compiles them
   * now and not in the middle of the first zoom.
   */
  private prewarm(f: Frame): void {
    const { gl } = this;
    this.warm = true;
    const blank = this.sprites.get("warm", 8, 8, 1, false, () => undefined);
    if (blank === null) return;
    this.aim(this.programs.sprite!, f);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, blank.texture);
    gl.uniform4f(this.programs.sprite!.at("uRect"), 0, 0, 1, 1);
    gl.uniform1f(this.programs.sprite!.at("uAlpha"), 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private caps(f: Frame): { barCap: number; outlineCap: number } {
    const barCap = this.bundle!.layout.metrics.barCapPx;
    const targets = [f.hover, f.pinned].filter((t) => t !== null);
    const bars = targets.every((t) => t.kind === "switch" || t.kind === "pair");
    // The outline of a bar stands 2.5 px outside it.
    return { barCap, outlineCap: bars && barCap > 0 ? barCap + 5 : 0 };
  }

  /** Draw one frame. True while something still fades. */
  draw(f: Frame): boolean {
    const batches = this.batches;
    if (batches === null || this.gl.isContextLost()) return false;
    const dt = Math.min(64, Math.max(0, f.now - this.lastNow));
    this.lastNow = f.now;
    this.update(f, batches);
    this.sprites.begin();
    if (!this.warm) this.prewarm(f);
    const pin = this.channels.pinMix(f.now);
    drawMap(
      {
        gl: this.gl,
        programs: this.programs as Programs,
        batches,
        view: f.view,
        width: f.width,
        height: f.height,
        internals: f.internals,
        dpr: f.dpr,
        bg: parseColor(f.colors.bg),
        // Soft: the theme's accent, moved towards the text colour.
        accent: mixColor(parseColor(f.accent), parseColor(f.colors.text), 0.45),
        select: parseColor(f.colors.select),
        small: this.bundle!.scene.small,
        hover: this.channels.hoverMix(f.now),
        pin,
        lit: this.channels.lit(f.now),
        spacing: this.spacing,
        traffic: f.traffic !== null,
        ...this.caps(f),
      },
      () => this.sketches(f, pin),
      (pass) => this.glyphs(f, pass),
    );
    this.aim(this.programs.label!, f);
    const labelling = this.labels!.draw(
      {
        input: this.drawInput(f),
        view: f.view,
        width: f.width,
        height: f.height,
        gesturing: f.gesturing,
        still: f.still,
        dt,
        links: this.linkLabels(f),
        nodesIn: (view, width, height) => this.nodesIn(view, width, height),
      },
      this.programs.label!,
    );
    return labelling || this.sprites.pending || this.channels.fading(f.now);
  }
}
