// The map's one painter: its own WebGL2, redrawn whole when the controller says something changed.
// It holds the model so a lost context is built again from it. Nothing here moves by itself.

import { frameCount } from "@/lib/stage/lit";
import { LINK_VALUES } from "@/lib/stage/grid";
import { hasBoxCore, type Scene } from "@/lib/fabricSceneModel";
import { GlyphAtlas, GLYPH_FLOATS, type FontSpec } from "@/lib/stage/gl/atlas";
import {
  bundlesOf,
  dropLines,
  type DropLines,
  LINE_FLOATS,
  NO_LANE,
  lineLoads,
  lineStates,
  type Bundles,
  type Lines,
} from "@/lib/stage/gl/bundles";
import { mix, parseColor, type Rgba } from "@/lib/stage/gl/color";
import { insideWeight, ramp, spacingOf, type Spacing } from "@/lib/stage/gl/levels";
import { Batch, Program, Texels } from "@/lib/stage/gl/program";
import {
  BOX_FS,
  BOX_VS,
  CABLE_FS,
  cableVertices,
  CABLE_VS,
  GLYPH_FS,
  GLYPH_VS,
  HUES,
  KIND,
  SLOT,
  SLOTS,
  WIRE_FS,
  WIRE_VS,
} from "@/lib/stage/gl/shaders";
import {
  addParts,
  Boxes,
  coreMarks,
  mapBoxes,
  railsOf,
  Records,
  WIRE_FLOATS,
  type FaceSink,
  RAIL_NAMED,
  type PlacedText,
  type Rails,
} from "@/lib/stage/gl/shapes";
import { cutText, snapSize } from "@/lib/stage/gl/text";
import type { FaceProvider, StageFrame, StageLabel, StageTheme } from "@/lib/stage/gl/types";
import type { FaceTone, Lit, Paint, Rect, StageLayout } from "@/lib/stage/types";

export { linkWeights, insideWeight } from "@/lib/stage/gl/levels";
export type * from "@/lib/stage/gl/types";

/** The widest a trunk to the mesh bar is drawn, css px. */
const MESH_TRUNK = 6;
/** A tile narrower than this, css px, has no face. */
const FACE_FROM = 44;
/** A frame stops asking for faces of nodes not drawn yet after this long, ms. */
const FACE_MS = 4;
/** Tile widths, css px, over which the cables of a node part. */
const APART_FROM = 80;
const APART_TO = 100;
/** Text under this, css px, is not shown. */
const TEXT_FROM = 11;
/** In the change from a node's face to its inside: the face is gone, the sheet starts to show. */
const FACE_GONE = 0.55;
const SHEET_FROM = 0.35;
/** Where the lit states sit: by texture unit. */
const LIT_UNITS = ["uLitNode", "uLitSwitch", "uLitIsland", "uLitCore", "uLitCable", "uLitDrop"];
const UNIT_COLOR = 6;
const UNIT_LINE_LIT = 7;
const UNIT_LINE_LOAD = 8;
const UNIT_ATLAS = 9;

const TEXT_TONE: Partial<Record<FaceTone, "text" | "soft">> = { text: "text", soft: "soft" };

/** One level of cables with its textures. */
interface LineSet {
  lines: Lines;
  batch: Batch;
  lit: Texels;
  load: Texels;
  /** The most cables one of its lines stands for. */
  most: number;
  /** Segments of the curve and of the corner into the port. */
  curve: number;
  corner: number;
}

interface Programs {
  box: Program;
  cable: Program;
  wire: Program;
  glyph: Program;
}

interface Built {
  core: { trunk: LineSet; pair: LineSet; port: LineSet };
  local: { trunk: LineSet; pair: LineSet; port: LineSet };
  drops: LineSet;
  frames: Batch;
  bars: Batch;
  switches: Batch;
  ports: Batch;
  /** A short thick line per core trunk, over the rails of its group. */
  landings: LineSet;
  dots: Batch;
  nodes: Batch;
  /** Node, switch, island, core, cable, drop. */
  lit: Texels[];
  colors: Texels;
}

interface Palette {
  slots: Float32Array;
  hues: Float32Array;
  ramp: Float32Array;
  bg: Rgba;
  text: Rgba;
  soft: Rgba;
  accent: Rgba;
}

export class StagePainter {
  /** Called when the painter has something new to show on its own: a restored context, a font. */
  onRedraw: (() => void) | null = null;

  private readonly gl: WebGL2RenderingContext;
  private parallel: KHR_parallel_shader_compile | null = null;
  private programs!: Programs;
  private atlas!: GlyphAtlas;
  private built: Built | null = null;
  private drops: DropLines | null = null;
  private dynamic!: {
    boxes: Batch;
    wires: Batch;
    glyphs: Batch;
    outlines: Batch;
    plates: Batch;
    links: Batch;
  };

  private scene: Scene | null = null;
  private layout: StageLayout | null = null;
  private bundles: Bundles | null = null;
  /** Read by the map view too: working it out again is a pass over every cable. */
  spacing: Spacing | null = null;
  private paint: Paint | null = null;
  private lit: Lit | null = null;
  private theme: StageTheme | null = null;
  private palette: Palette | null = null;
  private faces: FaceProvider | null = null;
  private labels: readonly StageLabel[] = [];
  private lastK = 0;
  private rails: Rails = { rows: [] };
  /** World width of one cable of a core trunk. */
  private trunkWidth = 0;
  /** Nodes whose face has been made once. */
  private seen = new Uint8Array(0);
  private lost = false;

  /** Scratch of one frame. */
  private readonly sink: FaceSink = {
    boxes: new Boxes(),
    wires: new Records(WIRE_FLOATS),
    texts: [],
  };

  private readonly onLost = (e: Event) => {
    e.preventDefault();
    this.lost = true;
  };
  private readonly onRestored = () => {
    this.lost = false;
    this.built = null;
    this.init();
    this.build();
    this.onRedraw?.();
  };
  private readonly onFonts = () => {
    this.atlas.clear();
    this.onRedraw?.();
  };

  /** Throws where there is no WebGL2: the caller says so in words. */
  constructor(private readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", {
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      powerPreference: "high-performance",
    });
    if (!gl) throw new Error("WebGL2 is not available");
    this.gl = gl;
    this.init();
    canvas.addEventListener("webglcontextlost", this.onLost);
    canvas.addEventListener("webglcontextrestored", this.onRestored);
    document.fonts.addEventListener("loadingdone", this.onFonts);
  }

  private init(): void {
    const { gl } = this;
    // Extensions are lost with the context: without this one a restored map waits forever.
    this.parallel = gl.getExtension("KHR_parallel_shader_compile");
    this.programs = {
      box: new Program(gl, BOX_VS, BOX_FS),
      cable: new Program(gl, CABLE_VS, CABLE_FS),
      wire: new Program(gl, WIRE_VS, WIRE_FS),
      glyph: new Program(gl, GLYPH_VS, GLYPH_FS),
    };
    this.atlas = new GlyphAtlas(gl);
    if (this.theme) this.atlas.setFonts(this.theme.fontUi, this.theme.fontMono);
    this.dynamic = {
      boxes: new Batch(gl, [4, 4, 2]),
      wires: new Batch(gl, [4, 4, 2]),
      glyphs: new Batch(gl, [4, 4, 4]),
      outlines: new Batch(gl, [4, 4, 2]),
      links: new Batch(gl, [4, 4, 2]),
      plates: new Batch(gl, [4, 4, 2]),
    };
  }

  /** `bundles` may come ready, so that working them out and uploading are two tasks. */
  setLayout(scene: Scene, layout: StageLayout, bundles = bundlesOf(scene, layout)): void {
    this.scene = scene;
    this.layout = layout;
    this.bundles = bundles;
    this.spacing = spacingOf(this.bundles);
    this.paint = null;
    this.lit = null;
    this.seen = new Uint8Array(scene.nodes.n);
    this.build();
  }

  private lineSet(lines: Lines, shape?: readonly [number, number]): LineSet {
    const batch = new Batch(this.gl, [4, 4, 3, 3]);
    batch.fill(lines.data, lines.n);
    let most = 1;
    for (const c of lines.count) if (c > most) most = c;
    let straight = true;
    let lanes = false;
    for (let o = 0; o < lines.n * LINE_FLOATS; o += LINE_FLOATS) {
      const d = lines.data;
      if (d[o + 10] > NO_LANE) lanes = true;
      if (d[o] !== d[o + 2] || d[o + 4] !== d[o + 6]) straight = false;
    }
    const [curve, corner] = shape ?? (lanes ? [14, 8] : straight ? [1, 0] : [20, 0]);
    return {
      curve,
      corner,
      lines,
      batch,
      lit: new Texels(this.gl, "u8x2", lines.n),
      load: new Texels(this.gl, "unorm", lines.n),
      most,
    };
  }

  private boxBatch(boxes: Boxes): Batch {
    const batch = new Batch(this.gl, [4, 4, 2]);
    batch.fill(boxes.view(), boxes.n);
    return batch;
  }

  private build(): void {
    const { scene, layout, bundles, gl } = this;
    if (!scene || !layout || !bundles || this.lost) return;
    this.release();
    const boxes = mapBoxes(scene, layout);
    const marks = coreMarks(layout, bundles.core, hasBoxCore(scene));
    this.rails = railsOf(scene, layout);
    this.trunkWidth = marks.trunkWidth;
    const tiers = (t: Bundles["core"]) => ({
      trunk: this.lineSet(t.trunk),
      pair: this.lineSet(t.pair),
      port: this.lineSet(t.port),
    });
    this.built = {
      core: tiers(bundles.core),
      local: tiers(bundles.local),
      drops: this.lineSet((this.drops = dropLines(scene, layout)), [6, 5]),
      frames: this.boxBatch(boxes.frames),
      bars: this.boxBatch(boxes.bars),
      switches: this.boxBatch(boxes.switches),
      ports: this.boxBatch(boxes.ports),
      landings: this.lineSet(marks.landings, [1, 0]),
      dots: this.boxBatch(marks.dots),
      nodes: this.boxBatch(boxes.nodes),
      lit: [
        scene.nodes.n,
        scene.switches.n,
        frameCount(scene),
        scene.coreGroups,
        scene.cables.n,
        scene.nodeCables.n,
      ].map((n) => new Texels(gl, "u8", n)),
      colors: new Texels(gl, "rgba", scene.nodes.n),
    };
    this.uploadPaint();
    this.uploadLit();
  }

  private lineSets(): LineSet[] {
    const b = this.built!;
    return [
      b.core.trunk,
      b.core.pair,
      b.core.port,
      b.local.trunk,
      b.local.pair,
      b.local.port,
      b.landings,
      b.drops,
    ];
  }

  private release(): void {
    const b = this.built;
    if (!b) return;
    for (const s of this.lineSets()) {
      s.batch.free();
      s.lit.free();
      s.load.free();
    }
    const boxes = [b.frames, b.bars, b.switches, b.ports, b.dots, b.nodes, b.colors];
    for (const x of [...boxes, ...b.lit]) x.free();
    this.built = null;
  }

  setPaint(paint: Paint): void {
    this.paint = paint;
    this.uploadPaint();
  }

  private uploadPaint(): void {
    const b = this.built;
    const { paint } = this;
    if (!b || !paint) return;
    b.colors.set(paint.node);
    for (const s of this.lineSets()) {
      const load = s === b.drops ? paint.dropLoad && this.perDrop(paint.dropLoad) : paint.load;
      if (!load) continue;
      const out = new Uint8Array(s.lines.n);
      lineLoads(s.lines, load, out);
      s.load.set(out);
    }
  }

  /** A value by node cable, as one by line of the node cables. */
  private perDrop(by: Float32Array): Float32Array {
    return Float32Array.from(this.drops!.cable, (k) => by[k]);
  }

  setLit(lit: Lit): void {
    this.lit = lit;
    this.uploadLit();
  }

  private uploadLit(): void {
    const b = this.built;
    const { lit } = this;
    if (!b || !lit) return;
    [lit.node, lit.sw, lit.island, lit.core, lit.cable, lit.drop].forEach((bytes, i) =>
      b.lit[i].set(bytes),
    );
    for (const s of this.lineSets()) {
      const out = new Uint8Array(s.lines.n * 2);
      const states =
        s === b.drops ? Uint8Array.from(this.drops!.cable, (k) => lit.drop[k]) : lit.cable;
      lineStates(s.lines, states, out);
      s.lit.set(out);
    }
  }

  setTheme(theme: StageTheme): void {
    this.theme = theme;
    const slots = new Float32Array(SLOTS * 4);
    const put = (slot: number, css: string, alpha = 1) => {
      const c = parseColor(css);
      slots.set([c[0], c[1], c[2], c[3] * alpha], slot * 4);
    };
    put(SLOT.bg, theme.bg);
    put(SLOT.frame, theme.frame);
    put(SLOT.frameLine, theme.frameLine);
    put(SLOT.bar, theme.bar);
    put(SLOT.barLine, theme.barLine);
    put(SLOT.switch, theme.switch);
    put(SLOT.switchLine, theme.switchLine);
    put(SLOT.accent, theme.accent);
    put(SLOT.self, theme.self);
    put(SLOT.chosen, theme.chosen);
    put(SLOT.cable, theme.cable);
    put(SLOT.unknown, theme.unknown);
    put(SLOT.marquee, theme.accent, 0.12);
    put(SLOT.text, theme.text);
    put(SLOT.soft, theme.soft);
    for (const tone of ["panel", "well", "edge", "cpu", "memory", "gpu"] as const)
      put(SLOT[tone], theme.face[tone]);
    for (const tone of ["nvlink", "nic", "net", "pcie"] as const) put(SLOT[tone], theme.face[tone]);
    const hues = new Float32Array(HUES * 3);
    for (let i = 0; i < HUES; i++)
      hues.set(parseColor(theme.hues[i % theme.hues.length] ?? theme.accent).slice(0, 3), i * 3);
    this.palette = {
      slots,
      hues,
      ramp: new Float32Array(theme.load.flatMap((c) => parseColor(c).slice(0, 3))),
      bg: parseColor(theme.bg),
      text: parseColor(theme.text),
      soft: parseColor(theme.soft),
      accent: parseColor(theme.accent),
    };
    this.atlas.setFonts(theme.fontUi, theme.fontMono);
    // A canvas does not ask for a web font by itself.
    for (const family of [theme.fontUi, theme.fontMono])
      for (const weight of [400, 600]) void document.fonts.load(`${weight} 16px ${family}`);
  }

  setFaces(provider: FaceProvider): void {
    this.faces = provider;
    this.seen.fill(0);
  }

  setLabels(items: readonly StageLabel[]): void {
    this.labels = items;
  }

  /** Draw one frame. True when another is owed: text still being made, or shaders not ready. */
  draw(frame: StageFrame): boolean {
    const { gl, layout, palette, built, programs } = this;
    if (this.lost) return false;
    const pw = Math.max(1, Math.round(frame.width * frame.dpr));
    const ph = Math.max(1, Math.round(frame.height * frame.dpr));
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
    }
    if (!layout || !palette || !built) return false;
    // Without parallel compile, asking about a program waits for its link: one a frame.
    const unlinked = (Object.values(programs) as Program[]).find((p) => !p.linked);
    if (unlinked) {
      unlinked.ready(this.parallel);
      return true;
    }

    const { view, dpr } = frame;
    const moving = this.lastK !== 0 && Math.abs(view.k - this.lastK) > 1e-9;
    this.lastK = view.k;
    const world = [view.x * dpr, view.y * dpr, view.k * dpr] as const;

    gl.viewport(0, 0, pw, ph);
    gl.clearColor(palette.bg[0], palette.bg[1], palette.bg[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    built.lit.forEach((t, i) => t.bind(i));
    built.colors.bind(UNIT_COLOR);

    this.atlas.start();
    this.collectFaces(frame, moving);

    const tileCss = layout.tileW * view.k;
    // With words on it a tile is a dark panel of its state hue, then a panel framed in it.
    const card = [ramp(tileCss, 36, 56), ramp(tileCss, 130, 190)] as const;
    this.useBoxes(world, pw, ph, dpr, card);
    built.frames.draw(4);
    this.drawCables(frame, world, pw, ph, "local", false);
    this.useBoxes(world, pw, ph, dpr, card);
    built.bars.draw(4);
    built.switches.draw(4);
    // Core lines pass through the rails of the groups under theirs, and lit ones go over the
    // switches: a rail painted over a line would cut it into dashes.
    this.drawCables(frame, world, pw, ph, "core", false);
    this.drawCables(frame, world, pw, ph, "core", true);
    this.drawCables(frame, world, pw, ph, "local", true);
    this.useBoxes(world, pw, ph, dpr, card);
    const portWeight = Math.max(frame.weights.corePort, frame.weights.localPort);
    if (portWeight > 0.5) built.ports.draw(4);
    // Where a switch's line lands on its rail, until the ports take over.
    if (frame.weights.corePair >= 0.5 && portWeight <= 0.5) built.dots.draw(4);
    this.drawDrops(frame, world, pw, ph);
    this.useBoxes(world, pw, ph, dpr, card);
    built.nodes.draw(4);
    this.dynamic.boxes.draw(4);
    this.drawWires(world, pw, ph, dpr);
    this.addLinks(frame, world, pw, ph);
    this.drawOutlines(frame, pw, ph);
    this.drawText(frame, moving, pw, ph);
    return this.atlas.pending;
  }

  private useBoxes(
    view: readonly [number, number, number],
    pw: number,
    ph: number,
    dpr: number,
    card: readonly [number, number],
  ): void {
    const { gl } = this;
    const p = this.programs.box;
    gl.useProgram(p.handle);
    gl.uniform3f(p.at("uView"), view[0], view[1], view[2]);
    gl.uniform2f(p.at("uRes"), pw, ph);
    gl.uniform4fv(p.at("uPal"), this.palette!.slots);
    LIT_UNITS.forEach((name, i) => gl.uniform1i(p.at(name), i));
    gl.uniform1i(p.at("uNodeColor"), UNIT_COLOR);
    gl.uniform1i(p.at("uAny"), this.lit?.any ? 1 : 0);
    gl.uniform1f(p.at("uDim"), this.theme!.dim);
    gl.uniform1f(p.at("uDpr"), dpr);
    gl.uniform2f(p.at("uCard"), card[0], card[1]);
  }

  private useCables(
    frame: StageFrame,
    view: readonly [number, number, number],
    pw: number,
    ph: number,
    turn: number,
  ): Program {
    const { gl, palette } = this;
    const p = this.programs.cable;
    gl.useProgram(p.handle);
    gl.uniform3f(p.at("uView"), view[0], view[1], view[2]);
    gl.uniform2f(p.at("uRes"), pw, ph);
    gl.uniform4fv(p.at("uPal"), palette!.slots);
    gl.uniform3fv(p.at("uHue"), palette!.hues);
    gl.uniform3fv(p.at("uRamp"), palette!.ramp);
    gl.uniform1i(p.at("uLit"), UNIT_LINE_LIT);
    gl.uniform1i(p.at("uLoad"), UNIT_LINE_LOAD);
    gl.uniform1i(p.at("uAny"), this.lit?.any ? 1 : 0);
    gl.uniform1i(p.at("uHues"), frame.hues ? 1 : 0);
    gl.uniform1f(p.at("uDim"), this.theme!.dim);
    gl.uniform1f(p.at("uDpr"), frame.dpr);
    gl.uniform1f(p.at("uTurn"), turn);
    return p;
  }

  private drawSet(
    p: Program,
    set: LineSet,
    pass: boolean,
    mixAt: number,
    alpha: number,
    width: number,
    perCable: number,
    dpr: number,
    traffic: boolean,
    litAlpha = 0.92,
    ink = 1,
    maxWidth = 10,
  ): void {
    if (alpha <= 0.01 || set.batch.n === 0 || (pass && !this.lit?.any)) return;
    const { gl } = this;
    set.lit.bind(UNIT_LINE_LIT);
    set.load.bind(UNIT_LINE_LOAD);
    gl.uniform1i(p.at("uLitPass"), pass ? 1 : 0);
    gl.uniform1i(p.at("uTraffic"), traffic ? 1 : 0);
    gl.uniform1f(p.at("uMix"), mixAt);
    gl.uniform1f(p.at("uAlpha"), alpha);
    gl.uniform1f(p.at("uInk"), ink);
    gl.uniform1f(p.at("uLitAlpha"), litAlpha);
    gl.uniform1f(p.at("uWidth"), width * dpr);
    gl.uniform1f(p.at("uPerCable"), perCable * dpr);
    gl.uniform1f(p.at("uMaxWidth"), maxWidth * dpr);
    gl.uniform1i(p.at("uCurve"), set.curve);
    gl.uniform1i(p.at("uCorner"), set.corner);
    set.batch.draw(cableVertices(set.curve, set.corner));
  }

  /** The levels of one tier that show at its weights, each with how strong and how wide. */
  private drawTier(
    p: Program,
    tier: Built["core"],
    pairW: number,
    portW: number,
    strength: number,
    portWidth: number,
    pass: boolean,
    frame: StageFrame,
  ): void {
    const dpr = frame.dpr;
    const traffic = this.paint?.load != null;
    const trunk = 1 - ramp(pairW, 0, 0.5);
    const pair = ramp(pairW, 0, 0.5) * (1 - ramp(portW, 0, 0.5));
    const port = ramp(portW, 0, 0.5);
    // A lit island has thousands of local cables side by side: softer than the few core ones.
    const litAlpha = strength < 0.8 ? 0.7 : 0.92;
    const set = (
      s: LineSet,
      mixAt: number,
      alpha: number,
      ink: number,
      width: number,
      per: number,
      max?: number,
    ) => this.drawSet(p, s, pass, mixAt, alpha, width, per, dpr, traffic, litAlpha, ink, max);
    // Local lines are many and close: much less ink than the few core ones.
    const core = strength === 1;
    if (trunk > 0) {
      // A core trunk is a band as wide as its cables; a local one a slim lane.
      const per = core
        ? Math.max(this.trunkWidth * frame.view.k, 2 / tier.trunk.most)
        : 3.5 / tier.trunk.most;
      set(
        tier.trunk,
        0,
        trunk,
        core ? 1 : 0.55,
        core ? Math.max(2, per) : 1.2,
        per,
        // A trunk to the mesh bar is one of dozens side by side: a line, not a slab.
        core ? (this.scene!.mesh ? MESH_TRUNK : 22) : 10,
      );
      // The plate a whole trunk lands on: wider than the band, lit in the same hue.
      if (core) set(this.built!.landings, 0, trunk, 0.8, Math.max(4, per * 1.8), per * 1.8, 40);
    }
    // A pair is a little wider per cable.
    // A core cable runs alone up its own column: in full ink, to be followed by eye.
    if (pairW > 0) set(tier.pair, pairW, pair, core ? 1 : 0.45, 1, 0.3);
    // In a tray the cables of many leaves run side by side: thinner than their gap, never a slab.
    if (portW > 0) set(tier.port, portW, port, core ? 1 : 0.45, portWidth, 0);
  }

  private drawCables(
    frame: StageFrame,
    view: readonly [number, number, number],
    pw: number,
    ph: number,
    which: "core" | "local",
    pass: boolean,
  ): void {
    const built = this.built!;
    const w = frame.weights;
    const p = this.useCables(frame, view, pw, ph, this.layout!.tileH * 0.6);
    const gap = this.spacing!.lane * frame.view.k;
    const inTray = gap > 0 ? Math.min(1.1, Math.max(0.3, gap * 0.75)) : 1.1;
    if (which === "core") this.drawTier(p, built.core, w.corePair, w.corePort, 1, 1.2, pass, frame);
    else this.drawTier(p, built.local, w.localPair, w.localPort, 0.7, inTray, pass, frame);
  }

  private drawDrops(
    frame: StageFrame,
    view: readonly [number, number, number],
    pw: number,
    ph: number,
  ): void {
    const a = frame.weights.drops;
    if (a <= 0) return;
    const set = this.built!.drops;
    const p = this.useCables(frame, view, pw, ph, this.layout!.tileH * 0.45);
    const width = Math.min(2, Math.max(1, this.layout!.tileH * frame.view.k * 0.012));
    // A node's cables part once a tile has room for them; before that one line as wide as all.
    const apart = ramp(this.layout!.tileW * frame.view.k, APART_FROM, APART_TO);
    const each = width * (1 - apart);
    const traffic = this.paint?.dropLoad != null;
    for (const pass of [false, true])
      this.drawSet(p, set, pass, apart, a, width, each, frame.dpr, traffic, 0.92, 0.7);
  }

  /** The faces (or insides) of the tiles in sight: boxes and wires uploaded, texts left to set. */
  private collectFaces(frame: StageFrame, moving: boolean): void {
    const { sink, faces, layout, scene } = this;
    sink.boxes.n = 0;
    sink.wires.n = 0;
    sink.texts.length = 0;
    const { view, width, height } = frame;
    const tileCss = layout!.tileW * view.k;
    if (faces && tileCss >= FACE_FROM) {
      const open = insideWeight(layout!, view, width, height);
      const x0 = -view.x / view.k;
      const y0 = -view.y / view.k;
      const x1 = x0 + width / view.k;
      const y1 = y0 + height / view.k;
      const { nodes, leaves, tileW, tileH } = layout!;
      const start = performance.now();
      let late = false;
      for (const leaf of scene!.leaves) {
        const i = leaf.index;
        if (
          leaves.x[i] > x1 ||
          leaves.y[i] > y1 ||
          leaves.x[i] + leaves.w[i] < x0 ||
          leaves.y[i] + leaves.h[i] < y0
        )
          continue;
        for (let n = leaf.nodeStart; n < leaf.nodeEnd; n++) {
          const tile: Rect = { x: nodes.x[n], y: nodes.y[n], w: tileW, h: tileH };
          if (tile.x > x1 || tile.y > y1 || tile.x + tileW < x0 || tile.y + tileH < y0) continue;
          // Thousands of tiles can come into reach at once: their faces follow over some frames.
          if (!this.seen[n]) {
            if (late || (late = performance.now() - start > FACE_MS)) {
              this.atlas.pending = true;
              continue;
            }
            this.seen[n] = 1;
          }
          const inside = open > 0 ? faces.inside(n) : null;
          const face = inside && open >= 1 ? null : faces.face(n, tileCss);
          // The closed face is all but gone when the sheet shows, so no words print over words.
          const shut = inside ? Math.max(0, 1 - open / FACE_GONE) : 1;
          const shown = Math.max(0, (open - SHEET_FROM) / (1 - SHEET_FROM));
          if (face && shut > 0) addParts(sink, face, tile, n, shut, null);
          if (inside)
            addParts(sink, inside, tile, n, shown, frame.part?.node === n ? frame.part.ids : null);
        }
      }
    }
    const usage = this.gl.STREAM_DRAW;
    this.dynamic.boxes.fill(sink.boxes.view(), sink.boxes.n, usage);
    this.dynamic.wires.fill(sink.wires.view(), sink.wires.n, usage);
    if (moving) this.atlas.pending = true;
  }

  /** The grid's links from the node pointed at, on top of the tiles, in the colour of the thing. */
  private addLinks(
    frame: StageFrame,
    view: readonly [number, number, number],
    pw: number,
    ph: number,
  ): void {
    const links = frame.links;
    if (!links || links.length === 0) return;
    const width = this.layout!.tileH * 0.035;
    const wires = new Records(WIRE_FLOATS);
    for (let i = 0; i + 5 < links.length; i += LINK_VALUES) {
      const at = wires.next();
      const d = wires.data;
      d.set([links[i], links[i + 1], links[i + 2], links[i + 3]], at);
      // Never thinner than 2 device px, whatever the zoom.
      d[at + 4] = Math.max(width, (2 * frame.dpr) / frame.view.k);
      d[at + 5] = SLOT.self;
      d[at + 6] = links[i + 5];
      d[at + 7] = 1;
      d[at + 8] = links[i + 4];
      d[at + 9] = 0;
    }
    this.dynamic.links.fill(wires.view(), wires.n, this.gl.STREAM_DRAW);
    this.wireBatch(this.dynamic.links, [view[0], view[1], view[2]], pw, ph, frame.dpr);
  }

  private drawWires(
    view: readonly [number, number, number],
    pw: number,
    ph: number,
    dpr: number,
  ): void {
    if (this.dynamic.wires.n === 0) return;
    this.wireBatch(this.dynamic.wires, view, pw, ph, dpr);
  }

  private wireBatch(
    batch: Batch,
    view: readonly [number, number, number],
    pw: number,
    ph: number,
    dpr: number,
  ): void {
    const { gl } = this;
    const p = this.programs.wire;
    gl.useProgram(p.handle);
    gl.uniform3f(p.at("uView"), view[0], view[1], view[2]);
    gl.uniform2f(p.at("uRes"), pw, ph);
    gl.uniform4fv(p.at("uPal"), this.palette!.slots);
    gl.uniform1i(p.at("uLitNode"), 0);
    gl.uniform1i(p.at("uNodeColor"), UNIT_COLOR);
    gl.uniform1i(p.at("uAny"), this.lit?.any ? 1 : 0);
    gl.uniform1f(p.at("uDim"), this.theme!.dim);
    gl.uniform1f(p.at("uDpr"), dpr);
    batch.draw(4);
  }

  private drawOutlines(frame: StageFrame, pw: number, ph: number): void {
    if (frame.outlines.length === 0) return;
    const boxes = new Boxes(frame.outlines.length);
    for (const o of frame.outlines) {
      const [fill, line] =
        o.kind === "hover"
          ? [SLOT.none, SLOT.self]
          : o.kind === "selected"
            ? [SLOT.none, SLOT.chosen]
            : [SLOT.marquee, SLOT.accent];
      boxes.add(o.x, o.y, o.w, o.h, 3, fill, line, KIND.plain, 0);
    }
    this.dynamic.outlines.fill(boxes.view(), boxes.n, this.gl.STREAM_DRAW);
    this.useBoxes([0, 0, frame.dpr], pw, ph, frame.dpr, [0, 0]);
    this.dynamic.outlines.draw(4);
  }

  private tone(tone: FaceTone): Rgba {
    const p = this.palette!;
    const named = TEXT_TONE[tone];
    if (named) return p[named];
    if (tone === "state") return p.text;
    const at = SLOT[tone as keyof typeof SLOT] * 4;
    return [p.slots[at], p.slots[at + 1], p.slots[at + 2], 1];
  }

  /** The labels, then the text of the faces: names before detail lines, so names are never late. */
  private drawText(frame: StageFrame, moving: boolean, pw: number, ph: number): void {
    const { atlas, gl, palette } = this;
    const plates = new Boxes();
    const { view, dpr } = frame;
    for (const detail of [false, true]) {
      for (const l of this.labels) {
        if (!!l.detail !== detail) continue;
        const px = snapSize(l.size) * dpr;
        const ax = (l.screen ? l.x : l.x * view.k + view.x) + (l.dx ?? 0);
        const ay = (l.screen ? l.y : l.y * view.k + view.y) + (l.dy ?? 0);
        let x = ax * dpr;
        let y = ay * dpr;
        if (y < -px || y > ph + px || x > pw + 2 * px * 12 || x < -2 * px * 12) continue;
        const font: FontSpec = { family: l.font, strong: l.strong };
        let text = l.text;
        if (l.max !== undefined) text = cutText(text, l.max * dpr, (s) => atlas.width(s, font, px));
        if (!text) continue;
        const w = atlas.width(text, font, px);
        if (l.align === "center") x -= w / 2;
        else if (l.align === "right") x -= w;
        // The text box: cap height sits in its middle, as in the interface's own type.
        y += l.baseline === "top" ? px * 0.86 : l.baseline === "middle" ? px * 0.36 : -px * 0.22;
        if (l.plate) {
          const pad = 4 * dpr;
          plates.add(
            x - pad,
            y - px * 0.92 - pad / 2,
            w + 2 * pad,
            px * 1.2 + pad,
            4 * dpr,
            SLOT.bg,
            SLOT.none,
            KIND.plain,
            0,
            0.86,
          );
        }
        const color = l.tone === "accent" ? palette!.accent : palette![l.tone];
        atlas.add(text, font, px, x, y, color, 1, false, detail);
      }
    }
    this.railText(frame, pw, ph, plates);
    this.faceText(frame, moving);
    if (plates.n > 0) {
      this.dynamic.plates.fill(plates.view(), plates.n, gl.STREAM_DRAW);
      this.useBoxes([0, 0, 1], pw, ph, dpr, [0, 0]);
      this.dynamic.plates.draw(4);
    }
    if (atlas.n === 0) return;
    const p = this.programs.glyph;
    gl.useProgram(p.handle);
    gl.uniform2f(p.at("uRes"), pw, ph);
    gl.uniform1i(p.at("uAtlas"), UNIT_ATLAS);
    // Light letters on a dark ground look thin blended as they are; dark ones on light look heavy.
    const dark = palette!.bg[0] + palette!.bg[1] + palette!.bg[2] < 1.5;
    gl.uniform1f(p.at("uGamma"), dark ? 0.85 : 1.1);
    gl.activeTexture(gl.TEXTURE0 + UNIT_ATLAS);
    gl.bindTexture(gl.TEXTURE_2D, atlas.texture);
    this.dynamic.glyphs.fill(
      atlas.data.subarray(0, atlas.n * GLYPH_FLOATS),
      atlas.n,
      gl.STREAM_DRAW,
    );
    this.dynamic.glyphs.draw(4);
  }

  /** A name at the left of every core rail in sight, again every so often so one is always there. */
  private railText(frame: StageFrame, pw: number, ph: number, plates: Boxes): void {
    const { view, dpr } = frame;
    const { rows } = this.rails;
    // Named once a rail has the room for it; before that the core group's plate says which is which.
    if (rows.length === 0 || rows[0].h * view.k < RAIL_NAMED) return;
    const px = Math.round(Math.min(16, rows[0].h * view.k * 0.6)) * dpr;
    const font: FontSpec = { family: "mono", strong: true };
    for (const r of rows) {
      const y = Math.round((r.y * view.k + view.y) * dpr + px * 0.36);
      if (y < 0 || y > ph + px) continue;
      const right = Math.min(pw, ((r.x + r.w) * view.k + view.x) * dpr);
      const w = this.atlas.width(r.text, font, px);
      const left = Math.max(0, (r.x * view.k + view.x) * dpr) + 6 * dpr;
      for (let x = Math.round(left); x + w < right; x += 700 * dpr) {
        const pad = 3 * dpr;
        const top = y - px * 0.86;
        plates.add(x - pad, top, w + 2 * pad, px, pad, SLOT.bg, SLOT.none, KIND.plain, 0, 0.9);
        this.atlas.add(r.text, font, px, x, y, this.palette!.text, 1, false, false);
      }
    }
  }

  private faceText(frame: StageFrame, moving: boolean): void {
    const { atlas, palette, lit } = this;
    const { view, dpr, width, height } = frame;
    const place = (t: PlacedText) => {
      const css = t.size * view.k;
      if (css < TEXT_FROM - 0.05 && !t.keep) return;
      const x = t.x * view.k + view.x;
      const y = t.y * view.k + view.y;
      const max = t.max * view.k;
      if (y < -css || y > height + css || x > width + max || x < -max) return;
      const font: FontSpec = { family: t.font, strong: t.strong };
      const px = css * dpr;
      const text = cutText(t.text, max * dpr, (s) => atlas.width(s, font, px));
      if (!text) return;
      let left = x * dpr;
      if (t.align !== "left") left -= atlas.width(text, font, px) / (t.align === "center" ? 2 : 1);
      let color = this.tone(t.tone);
      if (lit?.any && lit.node[t.node] === 0) color = mix(color, palette!.bg, this.theme!.dim);
      atlas.add(text, font, px, left, y * dpr + px * 0.36, color, t.alpha, moving, !t.strong);
    };
    // Names (the strong lines) first: the budget for new letters runs out on the details.
    for (const t of this.sink.texts) if (t.strong) place(t);
    for (const t of this.sink.texts) if (!t.strong) place(t);
  }

  dispose(): void {
    this.canvas.removeEventListener("webglcontextlost", this.onLost);
    this.canvas.removeEventListener("webglcontextrestored", this.onRestored);
    document.fonts.removeEventListener("loadingdone", this.onFonts);
    this.release();
    for (const b of Object.values(this.dynamic) as Batch[]) b.free();
    for (const p of Object.values(this.programs) as Program[]) this.gl.deleteProgram(p.handle);
    this.atlas.free();
  }
}
