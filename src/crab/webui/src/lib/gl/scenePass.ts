// The draw order of the map, back to front, as the 2D renderer had it: links that pass behind the
// island frames, the frames and blocks, the links of each island over its own frame, switches, tiles,
// selection, then the lit path, the job marks and the hover outline on top.

import { TILE_W } from "@/lib/fabricSceneLayout";
import { lodWeights, type InternalsMode, type LodWeights, type Stage } from "@/lib/fabricSceneLod";
import type { View } from "@/lib/fabricMapView";
import { cameraOf, type CameraUniforms } from "@/lib/gl/camera";
import type { Rgba } from "@/lib/gl/color";
import type { Batch, Program } from "@/lib/gl/context";
import { densityAlpha, type CurveName, type RectName } from "@/lib/gl/geometry";

export interface Batches {
  curves: Record<CurveName, Batch>;
  rects: Record<RectName, Batch>;
  /** The state glyph of every tile: its bucket in the colour byte. */
  glyphs: Batch;
  selection: { tiles: Batch; leaves: Batch; islands: Batch };
  marks: { tiles: Batch; leaves: Batch };
  outline: { rects: Batch; curves: Batch };
}

export interface PassInput {
  gl: WebGL2RenderingContext;
  programs: { rect: Program; curve: Program; glyph: Program };
  batches: Batches;
  view: View;
  width: number;
  height: number;
  internals: InternalsMode;
  dpr: number;
  bg: Rgba;
  /** The colour of a hovered path and of a pinned or selected one. */
  accent: Rgba;
  select: Rgba;
  /** A small cluster draws cards where other maps draw solid tiles. */
  small: boolean;
  hover: number;
  pin: number;
  /** Whether anything is lit at all (else the lit pass is skipped). */
  lit: boolean;
  /** World units between neighbouring cables and pairs, for the density of thin links. */
  spacing: { cables: number; pairs: number };
  traffic: boolean;
  /** The tallest a switch bar is drawn, in css px, or 0. */
  barCap: number;
  /** The same cap for the hover and pin outlines, when all of them are round switches. */
  outlineCap: number;
}

/** The fade of the middle of the long links to the core. */
const QUIET = 0.82;

interface CurveOptions {
  alpha: number;
  width?: number;
  clip?: boolean;
  lit?: boolean;
  litWidth?: number;
  /** How far a long link fades towards its middle, 0 to 1. */
  quiet?: number;
}

interface RectOptions {
  fill?: number;
  stroke?: number;
  strokeWidth?: number;
  min?: [number, number];
  radius?: number;
  snap?: boolean;
  gate?: number;
  /** A backdrop: its fill is not eased back. */
  solid?: boolean;
  /** The lit pass: 1 draws rings, 2 fills. */
  lit?: 1 | 2;
  /** No taller than this on screen (css px, 0 for no cap), hanging from its foot or its head. */
  cap?: number;
  foot?: boolean;
}

export class Pass {
  private readonly cam: CameraUniforms;
  private active: Program | null = null;

  constructor(private readonly p: PassInput) {
    this.cam = cameraOf(p.view);
  }

  private use(program: Program): void {
    if (this.active === program) return;
    this.active = program;
    const { gl, width, height, dpr, hover, pin, accent, select } = this.p;
    gl.useProgram(program.handle);
    gl.uniform2f(program.at("uCamHi"), this.cam.hi[0], this.cam.hi[1]);
    gl.uniform2f(program.at("uCamLo"), this.cam.lo[0], this.cam.lo[1]);
    gl.uniform1f(program.at("uK"), this.cam.k);
    gl.uniform2f(program.at("uRes"), width, height);
    gl.uniform1f(program.at("uDpr"), dpr);
    gl.uniform1f(program.at("uHover"), hover);
    gl.uniform1f(program.at("uPin"), pin);
    gl.uniform3f(program.at("uHoverColor"), accent[0] / 255, accent[1] / 255, accent[2] / 255);
    gl.uniform3f(program.at("uPinColor"), select[0] / 255, select[1] / 255, select[2] / 255);
  }

  /** The next call sets its program up again (something else drew in between). */
  forget(): void {
    this.active = null;
  }

  curves(batch: Batch, o: CurveOptions): void {
    if (batch.n === 0 || o.alpha < 0.01) return;
    const { gl, programs, view } = this.p;
    const program = programs.curve;
    this.use(program);
    const segments = view.k < 2 ? 40 : 48;
    gl.uniform1i(program.at("uSegs"), segments);
    gl.uniform1f(program.at("uQuiet"), o.lit ? 0 : (o.quiet ?? 0));
    gl.uniform1f(program.at("uAlpha"), o.alpha);
    gl.uniform1f(program.at("uWidthMul"), o.width ?? 1);
    gl.uniform1i(program.at("uClip"), o.clip ? 1 : 0);
    gl.uniform1i(program.at("uLit"), o.lit ? 1 : 0);
    gl.uniform1f(program.at("uLitWidth"), o.litWidth ?? 1.8);
    gl.bindVertexArray(batch.vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 2 * (segments + 1), batch.n);
  }

  rects(batch: Batch, o: RectOptions = {}): void {
    const fill = o.fill ?? 1;
    const stroke = o.stroke ?? fill;
    if (batch.n === 0 || (fill < 0.01 && stroke < 0.01)) return;
    const { gl, programs } = this.p;
    const program = programs.rect;
    this.use(program);
    gl.uniform1f(program.at("uFillA"), fill);
    gl.uniform1f(program.at("uStrokeA"), stroke);
    gl.uniform1f(program.at("uStrokeW"), o.strokeWidth ?? 0);
    gl.uniform2f(program.at("uMin"), o.min?.[0] ?? 0, o.min?.[1] ?? 0);
    gl.uniform1f(program.at("uRadius"), o.radius ?? 0);
    gl.uniform1i(program.at("uSnap"), o.snap ? 1 : 0);
    gl.uniform1i(program.at("uSolid"), o.solid ? 1 : 0);
    gl.uniform1f(program.at("uGatePx"), o.gate ?? 0);
    gl.uniform1i(program.at("uLit"), o.lit ?? 0);
    gl.uniform1f(program.at("uMaxH"), o.cap ?? 0);
    gl.uniform1f(program.at("uFoot"), o.foot ? 1 : 0);
    gl.bindVertexArray(batch.vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, batch.n);
  }

  glyphs(batch: Batch, alpha: number, fault: number, size: number, texture: WebGLTexture): void {
    if (batch.n === 0) return;
    const { gl, programs } = this.p;
    const program = programs.glyph;
    this.use(program);
    gl.uniform1f(program.at("uAlpha"), alpha);
    gl.uniform1f(program.at("uFaultA"), fault);
    gl.uniform1f(program.at("uSize"), size);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(program.at("uTex"), 0);
    gl.bindVertexArray(batch.vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, batch.n);
  }
}

export function weightsOf(view: View, stage: Stage): { tw: number; wt: LodWeights } {
  const tw = TILE_W * view.k;
  return { tw, wt: lodWeights(tw, stage) };
}

/** The links of the map (and its frames and switches), behind the tiles. */
function drawLinks(input: PassInput, pass: Pass, wt: LodWeights, tw: number): void {
  const { curves: c, rects: r } = input.batches;
  const k = input.view.k;
  const cables = wt.C * (input.traffic ? 1 : densityAlpha(input.spacing.cables * k));
  const pairs = wt.B * (input.traffic ? 1 : densityAlpha(input.spacing.pairs * k));
  const width = tw > 110 ? 1.5 : 1;
  const px: [number, number] = [1 / input.dpr, 1 / input.dpr];

  const upperPairs = wt.uB * (input.traffic ? 1 : densityAlpha(input.spacing.pairs * k));
  const upperCables = wt.uC * (input.traffic ? 1 : densityAlpha(input.spacing.cables * k));
  // Under traffic the middle of a link carries the load colour, so nothing is faded.
  const quiet = input.traffic ? 0 : QUIET;
  pass.curves(c.ribbons, { alpha: wt.uA, quiet });
  // Links that leave an island pass behind the frames of the others, then show again on their own.
  pass.curves(c.pairsUpper, { alpha: upperPairs, quiet });
  pass.curves(c.cablesUpper, { alpha: upperCables, width, quiet });
  pass.rects(r.frames, { snap: true, radius: 2, solid: true });
  pass.rects(r.coreBoxes, { snap: true, radius: 2, solid: true });
  pass.rects(r.hwBlocks, { snap: true, fill: wt.lane, radius: 2, solid: true });
  pass.rects(r.leafBlocks, { snap: true, fill: wt.block, min: px });
  pass.curves(c.pairsLower, { alpha: pairs });
  pass.curves(c.cablesLower, { alpha: cables, width });
  pass.curves(c.pairsUpper, { alpha: upperPairs, clip: true });
  pass.curves(c.cablesUpper, { alpha: upperCables, width, clip: true });
  pass.curves(c.lanes, { alpha: wt.lane });
  pass.curves(c.buses, { alpha: wt.lane });
  pass.curves(c.trunks, { alpha: wt.lane });
  pass.curves(c.nodeCurves, { alpha: wt.stub });
  pass.curves(c.stubs, { alpha: wt.stub });
  pass.rects(r.switches, { min: [1.5, 2], radius: 2, cap: input.barCap, foot: true });
  pass.rects(r.ports, { fill: wt.C, gate: 36, cap: input.barCap / 5 });
}

/** The lit path over everything: only the instances with a lit byte come out of the shader. */
function drawLit(input: PassInput, pass: Pass, wt: LodWeights): void {
  const { curves: c, rects: r } = input.batches;
  // The path is drawn whole, over everything.
  pass.curves(c.ribbons, { alpha: wt.uA, lit: true, litWidth: 2.6 });
  pass.curves(c.pairsUpper, { alpha: wt.uB, lit: true });
  pass.curves(c.pairsLower, { alpha: wt.B, lit: true });
  pass.curves(c.cablesUpper, { alpha: wt.uC, lit: true });
  pass.curves(c.cablesLower, { alpha: wt.C, lit: true });
  for (const b of [c.lanes, c.buses, c.trunks]) pass.curves(b, { alpha: wt.lane, lit: true });
  pass.rects(r.switches, { lit: 2, min: [1.5, 2], cap: input.barCap, foot: true });
  pass.rects(r.frames, { lit: 1, strokeWidth: 1.5, radius: 2 });
  if (wt.tile > 0.3) pass.rects(r.tiles, { lit: 1, stroke: wt.tile, strokeWidth: 1.5 });
  else pass.rects(r.leafBlocks, { lit: 1, strokeWidth: 1.5, min: [3, 3] });
}

/** One frame: `sketches` draws the node insides over the tiles, `glyphs` the state glyphs. */
export function drawMap(
  input: PassInput,
  sketches: () => void,
  glyphs: (pass: Pass) => void,
): void {
  const { gl, batches, width, height, dpr, bg } = input;
  const { tw, wt } = weightsOf(input.view, input);
  const pass = new Pass(input);
  gl.viewport(0, 0, Math.round(width * dpr), Math.round(height * dpr));
  gl.clearColor(bg[0] / 255, bg[1] / 255, bg[2] / 255, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

  drawLinks(input, pass, wt, tw);
  const solid = input.small ? 1 - wt.D : 1;
  pass.rects(batches.rects.tiles, {
    fill: wt.tile * solid,
    stroke: wt.tileEdge * solid,
    min: [1 / dpr, 1 / dpr],
  });
  sketches();
  pass.forget();

  const sel = batches.selection;
  if (wt.tile > 0.3)
    // A ring, not a slab: a big tile keeps a thin one.
    pass.rects(sel.tiles, {
      fill: 0,
      stroke: 1,
      strokeWidth: Math.min(2.5, Math.max(1.5, tw * 0.06)),
    });
  if (wt.tile < 0.7) pass.rects(sel.leaves);
  pass.rects(sel.islands);
  glyphs(pass);
  if (input.lit) drawLit(input, pass, wt);

  if (wt.tile > 0.3) pass.rects(batches.marks.tiles);
  else pass.rects(batches.marks.leaves);
  pass.curves(batches.outline.curves, { alpha: 1 });
  pass.rects(batches.outline.rects, { cap: input.outlineCap, foot: true });
  gl.bindVertexArray(null);
}
