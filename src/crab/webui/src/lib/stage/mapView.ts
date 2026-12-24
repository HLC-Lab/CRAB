// The map behind the component: one canvas, the layout for its shape, the controller that moves it
// and the painter that draws it. A frame is drawn only when something changed, and the set-up after
// the data arrives is cut into tasks so the page never stands still.

import type { AppliedStates, FabricIndex } from "@/lib/fabricIndex";
import { STATE_ORDER, UNKNOWN_BUCKET } from "@/lib/fabricIndex";
import type { CableLoad, FabColors, Overlay } from "@/lib/fabricDrawColors";
import { CONTAINER, switchState } from "@/lib/fabricJoins";
import type { FabricMode } from "@/lib/fabricFacets";
import type { FabricLayout } from "@/lib/fabricLayout";
import { FORM_BUS, FORM_MESH, type Scene } from "@/lib/fabricSceneModel";
import { acrossKey, type EstimatedLoad } from "@/lib/trafficEstimate";
import type { NodeSelection } from "@/lib/selection";
import { bundlesOf } from "@/lib/stage/gl/bundles";
import { linkWeights, type Spacing } from "@/lib/stage/gl/levels";
import { StagePainter } from "@/lib/stage/gl/painter";
import type { StageOutline, StageTheme } from "@/lib/stage/gl/types";
import { StageController, type Listener, type StageTarget } from "@/lib/stage/controller";
import { faceOf, hardwareOf, linksOf, type FaceFacts, type FaceJob } from "@/lib/stage/face";
import { insideOf, linesOf, partAt, type PartLines } from "@/lib/stage/faceInside";
import { layoutStage } from "@/lib/stage/layout";
import { createLit, litOf, markChosen } from "@/lib/stage/lit";
import { gridLinks } from "@/lib/stage/grid";
import { edgeLabels, mapLabels, type EdgeLabel } from "@/lib/stage/mapLabels";
import { cablesOfNode } from "@/lib/nodeCables";
import { litSwitches, mergeLit, paintOf, sceneLoad, type SceneLoad } from "@/lib/stage/mapPaint";
import { NodeModels } from "@/lib/stage/nodeModels";
import { lookupOf } from "@/lib/stage/lookup";
import { targetRect } from "@/lib/stage/pick";
import type { FacePart, Lit, Rect, StageLayout } from "@/lib/stage/types";
import type { NodeDetailAnswer } from "@/api/types";

/**
 * The load of the mesh strands: what the two cells' own links carry, not what a cell sends in all.
 * A strand whose share is not known (no count, or measured data) has none.
 */
export function meshLoad(scene: Scene, load: SceneLoad, source: EstimatedLoad): SceneLoad {
  if (scene.mesh === null) return load;
  const { b, island, partner } = scene.cables;
  const idOf = (i: number) => scene.index.groups[scene.islands[i].group].id;
  for (let c = 0; c < scene.cables.n; c++) {
    const form = scene.switches.form[b[c]];
    // A bar over a group that is only a container is not a thing that carries load.
    if (
      form === FORM_BUS &&
      switchState(scene.index, scene.islands[island[c]]?.group) === CONTAINER
    )
      load.cable[c] = NaN;
    if (form !== FORM_MESH) continue;
    load.cable[c] =
      source.across && partner[c] >= 0
        ? (source.across.value.get(acrossKey(idOf(island[c]), idOf(partner[c]))) ?? 0)
        : NaN;
  }
  return load;
}

/** What the page gives the map. */
export interface MapData {
  mode: FabricMode;
  states: AppliedStates | null;
  overlay: Overlay | null;
  match: Uint8Array | null;
  /** The hovered job's nodes (hosts). */
  lit: ArrayLike<number> | null;
  load: CableLoad | null;
  oldLayout: FabricLayout | null;
  jobFacts: ((host: number) => FaceJob | null) | null;
}

export interface PartHover {
  host: number;
  lines: PartLines;
}

export interface MapEvents extends Omit<Listener, "redraw" | "hover"> {
  /** What is under the pointer changed: a target, and maybe a part of an open node. */
  hover(target: StageTarget | null, part: PartHover | null): void;
  /** A frame was drawn. */
  drawn(): void;
  loader(host: string): Promise<NodeDetailAnswer | null>;
}

/** Tiles narrower than this, css px, need no node details yet. */
const WANT_FROM = 28;
const nextTask = () => new Promise<void>((done) => setTimeout(done, 0));

export class StageMap {
  controller: StageController | null = null;
  layout: StageLayout | null = null;
  lit: Lit;
  edges: EdgeLabel[] = [];
  part: PartHover | null = null;
  /** What floats over the stage, css px. */
  avoid: readonly Rect[] = [];

  private readonly models: NodeModels;
  private spacing: Spacing | null = null;
  private load: SceneLoad | null = null;
  private readonly second: Lit;
  private readonly facts = new Map<number, FaceFacts>();
  private partIds: { node: number; ids: ReadonlySet<string> } | null = null;
  private mask = new Uint8Array(0);
  private frameId = 0;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private pointer: { x: number; y: number } | null = null;
  private generation = 0;

  constructor(
    readonly scene: Scene,
    readonly index: FabricIndex,
    private readonly painter: StagePainter,
    private data: MapData,
    public selection: NodeSelection | null,
    private theme: StageTheme,
    private readonly colors: () => FabColors,
    private readonly events: MapEvents,
    private readonly reducedMotion: () => boolean,
  ) {
    this.lit = createLit(scene);
    this.second = createLit(scene);
    this.models = new NodeModels({
      scene,
      loader: (host) => events.loader(host),
      onChange: () => this.refreshFaces(),
    });
    painter.onRedraw = () => this.request();
  }

  get ready(): boolean {
    return this.controller !== null;
  }

  /** Lay the map out for a stage, or again when its shape moved a lot. One step a task. */
  async setup(width: number, height: number, dpr: number, aspect: number): Promise<void> {
    const run = ++this.generation;
    this.width = width;
    this.height = height;
    this.dpr = dpr;
    const layout = layoutStage(this.scene, aspect);
    const rig = { scene: this.scene, layout };
    // The camera answers from the first moment: a wheel turned while the painter gets ready counts.
    if (this.controller === null) {
      this.controller = new StageController(
        rig,
        this.index,
        this.selection,
        {
          redraw: () => this.request(),
          hover: () => this.hoverChanged(),
          select: (change) => this.events.select(change),
          openNode: (host) => this.events.openNode(host),
        },
        this.reducedMotion,
      );
      this.controller.setSize(width, height);
    }
    await nextTask();
    if (run !== this.generation) return;
    const bundles = bundlesOf(this.scene, layout);
    await nextTask();
    if (run !== this.generation) return;
    this.painter.setTheme(this.theme);
    this.painter.setLayout(this.scene, layout, bundles);
    this.layout = layout;
    await nextTask();
    if (run !== this.generation) return;
    this.spacing = this.painter.spacing;
    const ctl = this.controller!;
    if (ctl.rig !== rig) ctl.setRig(rig);
    ctl.setSize(this.width, this.height);
    this.setData(this.data);
    this.refreshFaces();
  }

  resize(width: number, height: number, dpr: number): void {
    this.width = width;
    this.height = height;
    this.dpr = dpr;
    this.controller?.setSize(width, height);
    this.request();
  }

  setTheme(theme: StageTheme): void {
    this.theme = theme;
    this.painter.setTheme(theme);
    this.setData(this.data);
  }

  setData(data: MapData): void {
    const before = this.data;
    this.data = data;
    if (this.layout === null) return;
    if (data.load !== before.load || data.oldLayout !== before.oldLayout || this.load === null) {
      this.load =
        data.load && data.oldLayout
          ? meshLoad(this.scene, sceneLoad(this.scene, data.oldLayout, data.load), data.load)
          : null;
    }
    this.painter.setPaint(paintOf(this.scene, { ...data, colors: this.colors(), load: this.load }));
    this.facts.clear();
    this.painter.setFaces(this.faces);
    this.relight();
  }

  /** Traffic of the cables of a leaf, island or switch: the busiest one, of how many are known. */
  busiest(target: StageTarget): { load: number; known: number } | null {
    const load = this.load;
    if (load === null) return null;
    const lit = litOf(this.scene, this.layout!, target, this.second);
    let top = 0;
    let known = 0;
    for (let c = 0; c < this.scene.cables.n; c++) {
      if (lit.cable[c] === 0 || Number.isNaN(load.cable[c])) continue;
      known += 1;
      top = Math.max(top, load.cable[c]);
    }
    return { load: top, known };
  }

  private readonly faces = {
    face: (node: number, width: number): FacePart[] => faceOf(this.factsOf(node), width),
    inside: (node: number): FacePart[] | null => {
      const found = this.models.insideOf(node);
      return found && insideOf(found.model, this.factsOf(node));
    },
  };

  private factsOf(n: number): FaceFacts {
    let facts = this.facts.get(n);
    if (facts !== undefined) return facts;
    const host = this.scene.nodes.host[n];
    const found = this.models.modelOf(n);
    const states = this.data.states;
    const code = states === null ? UNKNOWN_BUCKET : states.codes[host];
    const leaf = this.scene.leaves[this.scene.nodes.leaf[n]];
    const cables = cablesOfNode(this.index, host, leaf.kind);
    const known = cables.source === null ? null : { rates: cables.gbps };
    facts = {
      name: this.index.hosts[host] ?? "",
      state: code === UNKNOWN_BUCKET ? null : STATE_ORDER[code],
      job: this.data.jobFacts?.(host) ?? null,
      hardware: found ? hardwareOf(found.model) : null,
      // What was measured is the map's own count; else the node's cards, else the preset's.
      links: cables.source === "measured" ? known : found ? (linksOf(found.model) ?? known) : null,
      sharedBy: found?.sharedBy ?? null,
      aspect: this.layout === null ? undefined : this.layout.tileW / this.layout.tileH,
    };
    this.facts.set(n, facts);
    return facts;
  }

  private refreshFaces(): void {
    this.facts.clear();
    this.painter.setFaces(this.faces);
    this.request();
  }

  /** What is lit: the hover, what is pinned or framed for a job, and the selection over both. */
  relight(): void {
    const { controller: ctl, layout, selection, data } = this;
    if (ctl === null || layout === null) return;
    const held: StageTarget | ArrayLike<number> | null = ctl.pin ?? ctl.framed ?? data.lit;
    const chosen = selection !== null && selection.count() > 0 ? selection.indices() : null;
    // Traffic load is the loudest thing on the map: no path is lit over it.
    const hover = data.mode === "traffic" ? null : ctl.hover;
    const paths = data.mode === "traffic" ? null : (held ?? chosen);
    litOf(this.scene, layout, hover ?? paths, this.lit);
    if (hover !== null && held !== null) {
      mergeLit(this.lit, litOf(this.scene, layout, held, this.second));
    }
    if (chosen !== null) {
      if (this.mask.length !== this.index.hosts.length) {
        this.mask = new Uint8Array(this.index.hosts.length);
      }
      this.mask.fill(0);
      for (const host of chosen) this.mask[host] = 1;
      markChosen(this.scene, this.lit, this.mask);
    }
    this.painter.setLit(this.lit);
    this.request();
  }

  get litKind(): string {
    const ctl = this.controller;
    if (ctl === null) return "";
    if (ctl.hover !== null && this.data.mode !== "traffic") return "hover";
    if (ctl.pin !== null) return "pinned";
    if (ctl.framed !== null || this.data.lit !== null) return "job";
    return this.selection !== null && this.selection.count() > 0 ? "selection" : "";
  }

  get litSwitches(): number {
    return litSwitches(this.lit);
  }

  private hoverChanged(): void {
    this.findPart();
    this.relight();
    this.events.hover(this.controller?.hover ?? null, this.part);
  }

  /** The pointer's place, for the parts of an open node. */
  movePointer(at: { x: number; y: number } | null): void {
    this.pointer = at;
    if (this.findPart()) {
      this.events.hover(this.controller?.hover ?? null, this.part);
      this.request();
    }
  }

  /** The part of an open node under the pointer. True when it changed. */
  private findPart(): boolean {
    const ctl = this.controller;
    const layout = this.layout;
    const target = ctl?.hover ?? null;
    let next: PartHover | null = null;
    let ids: { node: number; ids: ReadonlySet<string> } | null = null;
    if (ctl && layout && this.pointer && target?.kind === "node" && ctl.tier === "part") {
      const n = lookupOf(this.scene).nodeOfHost[target.node];
      const found = n >= 0 ? this.models.insideOf(n) : null;
      if (found !== null) {
        const parts = insideOf(found.model, this.factsOf(n));
        const { view } = ctl;
        const u = ((this.pointer.x - view.x) / view.k - layout.nodes.x[n]) / layout.tileW;
        const v = ((this.pointer.y - view.y) / view.k - layout.nodes.y[n]) / layout.tileH;
        const id = partAt(parts, u, v);
        const lines = id === null ? null : linesOf(parts, id);
        if (lines !== null) {
          next = { host: target.node, lines };
          ids = { node: n, ids: lines.ids };
        }
      }
    }
    const changed = next?.host !== this.part?.host || next?.lines.title !== this.part?.lines.title;
    this.part = next;
    this.partIds = ids;
    return changed;
  }

  /** Where the hovered thing is, css px: the card keeps off it. */
  hoverBox(): Rect | null {
    const ctl = this.controller;
    if (!ctl?.hover || !this.layout) return null;
    const r = targetRect(this.layout, this.scene, ctl.view, ctl.hover);
    // A ring's group stands among other groups: its card goes to the free middle, while that shows.
    const { ring } = this.layout;
    if (ring && ctl.hover.kind === "group") {
      const x = ring.x * ctl.view.k + ctl.view.x;
      const y = ring.y * ctl.view.k + ctl.view.y;
      // Only the box's corner is used: the card starts right of and level with it.
      if (x > 0 && y > 0 && x < ctl.view.k * this.layout.bounds.w + ctl.view.x) {
        return { x: x - 150, y: y - 80, w: 0, h: 0 };
      }
    }
    // A grid's node lights the tiles round it too: the card keeps off those.
    if (r === null || !this.scene.grid || ctl.hover.kind !== "node") return r;
    return { x: r.x - r.w, y: r.y - r.h, w: 3 * r.w, h: 3 * r.h };
  }

  /** A grid draws its links only for the node pointed at. */
  private links(): number[] {
    const hover = this.controller!.hover;
    if (!this.scene.grid || hover?.kind !== "node") return [];
    const n = lookupOf(this.scene).nodeOfHost[hover.node];
    return n < 0 ? [] : gridLinks(this.scene, this.layout!, n);
  }

  private outlines(): StageOutline[] {
    const ctl = this.controller!;
    const out: StageOutline[] = [];
    const hover = this.part ? null : ctl.hover;
    const open = hover?.kind === "node" && ctl.tier === "part";
    const add = (target: StageTarget | null, kind: StageOutline["kind"]) => {
      const r = target && targetRect(this.layout!, this.scene, ctl.view, target);
      if (r) out.push({ ...r, kind });
    };
    add(ctl.pin, "selected");
    if (!open) add(hover, "hover");
    if (ctl.marquee) out.push({ ...ctl.marquee, kind: "marquee" });
    return out;
  }

  request(): void {
    if (this.frameId !== 0 || typeof requestAnimationFrame !== "function") return;
    this.frameId = requestAnimationFrame((now) => this.frame(now));
  }

  /** One frame: the camera's step, then everything that depends on where it is. */
  frame(now: number): void {
    this.frameId = 0;
    const { controller: ctl, layout, spacing } = this;
    if (ctl === null || layout === null || spacing === null) return;
    const moving = ctl.step(now);
    const stage = { view: ctl.view, width: this.width, height: this.height, avoid: this.avoid };
    this.painter.setLabels(mapLabels(this.scene, layout, stage));
    this.edges = edgeLabels(this.scene, layout, this.lit, stage);
    if (ctl.tileWidth >= WANT_FROM) this.wantVisible();
    const hover = ctl.hover;
    const more = this.painter.draw({
      view: ctl.view,
      width: this.width,
      height: this.height,
      dpr: this.dpr,
      weights: linkWeights(spacing, layout, ctl.view.k),
      outlines: this.outlines(),
      links: this.links(),
      // One hue per core group: the mesh bar has none, its trunks light in the accent.
      hues: this.scene.mesh === null && (hover?.kind === "group" || hover?.kind === "cores"),
      part: this.partIds,
    });
    this.events.drawn();
    if (moving || more) this.request();
  }

  /** Ask once per kind for the node details of the leaves in view. */
  private wantVisible(): void {
    const { view } = this.controller!;
    const { leaves } = this.layout!;
    for (const leaf of this.scene.leaves) {
      const i = leaf.index;
      const x = leaves.x[i] * view.k + view.x;
      const y = leaves.y[i] * view.k + view.y;
      if (x > this.width || y > this.height) continue;
      if (x + leaves.w[i] * view.k < 0 || y + leaves.h[i] * view.k < 0) continue;
      if (leaf.nodeStart < leaf.nodeEnd) this.models.want(leaf.nodeStart);
    }
  }

  dispose(): void {
    this.generation += 1;
    if (this.frameId !== 0 && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this.frameId);
    }
    this.frameId = 0;
    this.painter.dispose();
    this.controller = null;
  }
}
