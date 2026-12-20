/**
 * The fabric map's drawing, checked against a fake 2D context that records what was asked of it:
 * how many tiles, arcs, cables, rings and dashed lines a frame holds. Nothing here looks at
 * pixels; the render check is done by eye. Colours in the test palette are all different so a
 * stroke can be told apart by its style.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Fabric } from "@/api/types";
import { DEFAULT_COLORS, drawFabric, type DrawFrame, type FabColors } from "@/lib/fabricDraw";
import { applyStates, buildFabricIndex } from "@/lib/fabricIndex";
import { layoutFabric, lodAt } from "@/lib/fabricLayout";
import { fitRect, fitView, zoomLimits, type View } from "@/lib/fabricMapView";
import { layoutInputOf } from "@/lib/fabricMapCard";
import { NodeSelection } from "@/lib/selection";

interface Stroke {
  style: unknown;
  shapes: number;
  moves: number;
  dash: number[];
}

/** A 2D context that counts calls and remembers each stroke with the style it was made with. */
function fakeCtx() {
  const calls: Record<string, number> = {};
  const strokes: Stroke[] = [];
  const dashes: number[][] = [];
  let dash: number[] = [];
  let shapes = 0;
  let moves = 0;
  const props: Record<string, unknown> = {
    strokeStyle: "",
    fillStyle: "",
    lineWidth: 1,
    font: "",
    globalAlpha: 1,
    textAlign: "left",
    textBaseline: "alphabetic",
    lineCap: "butt",
    lineJoin: "miter",
  };
  const ctx = new Proxy(props, {
    get(target, name: string) {
      if (name in target) return target[name];
      return (...args: unknown[]) => {
        calls[name] = (calls[name] ?? 0) + 1;
        if (name === "beginPath") {
          shapes = 0;
          moves = 0;
        } else if (name === "moveTo") {
          moves += 1;
        } else if (name === "rect" || name === "roundRect" || name === "arc") {
          shapes += 1;
        } else if (name === "stroke") {
          strokes.push({ style: target.strokeStyle, shapes, moves, dash: [...dash] });
        } else if (name === "setLineDash") {
          dash = args[0] as number[];
          dashes.push(dash);
        } else if (name === "measureText") {
          return { width: String(args[0]).length * 6 };
        }
        return undefined;
      };
    },
    set(target, name: string, value) {
      target[name] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, calls, strokes, dashes };
}

/** A palette in which every colour is its own string. */
const COLORS: FabColors = {
  ...DEFAULT_COLORS,
  bg: "#000001",
  uplink: "#000002",
  cable: "#000003",
  select: "#000004",
  global: "#000005",
  local: "#000006",
  torus: "#000007",
  hover: "#000008",
};

function read(name: string): { fabric: Fabric; states: Record<string, string> } {
  const dir = "./../fixtures/fabric/";
  const parse = (file: string) =>
    JSON.parse(readFileSync(fileURLToPath(new URL(`${dir}${file}`, import.meta.url)), "utf8"));
  return { fabric: parse(`${name}.json`).fabric, states: parse(`${name}.state.json`).states };
}

function setup(name: string) {
  const { fabric, states } = read(name);
  const index = buildFabricIndex(fabric);
  const layout = layoutFabric(layoutInputOf(fabric, index));
  const applied = applyStates(index, states);
  return { index, layout, applied };
}

function frameOf(
  s: ReturnType<typeof setup>,
  view: View,
  extra: Partial<DrawFrame> = {},
): DrawFrame {
  return {
    layout: s.layout,
    index: s.index,
    view,
    width: 1200,
    height: 800,
    dpr: 1,
    colors: COLORS,
    states: s.applied,
    selection: null,
    hover: null,
    ...extra,
  };
}

/** 320 x 240 pixels fit cells23 (272 x 192 units) at one pixel per unit: machine level. */
const SMALL = { width: 320, height: 240 };

describe("machine level on cells23", () => {
  const s = setup("cells23");
  const view = fitView(s.layout.world, 320, 240);

  it("draws one tile per cell and no arcs, ports or node cables", () => {
    const { ctx, calls, strokes } = fakeCtx();
    drawFabric(ctx, frameOf(s, view, SMALL));
    expect(s.layout.tiles).toHaveLength(23);
    expect(calls.roundRect).toBe(23);
    expect(calls.arc ?? 0).toBe(0);
    expect(strokes.filter((st) => st.style === COLORS.cable)).toHaveLength(0);
  });

  it("keeps the top uplinks of the cells and draws nothing per leaf", () => {
    const { ctx, strokes } = fakeCtx();
    drawFabric(ctx, frameOf(s, view, SMALL));
    const uplinks = strokes.filter((st) => st.style === COLORS.uplink);
    expect(uplinks.length).toBeGreaterThan(0);
    const segments = uplinks.reduce((sum, st) => sum + st.moves, 0);
    // One path per cell to the top switch: 23, never the 396 leaf uplinks.
    expect(segments).toBe(23);
  });
});

describe("leaf level on cells23", () => {
  const s = setup("cells23");
  const limits = zoomLimits(s.layout, 1200, 800);
  const g = s.index.groupIndexOf.get("sw0001")!;
  const view = fitRect(s.layout.groups[g], 1200, 800, 24, limits.max);

  it("draws one cable per node of the leaf in view", () => {
    const { ctx, strokes } = fakeCtx();
    drawFabric(ctx, frameOf(s, view));
    const cables = strokes.filter((st) => st.style === COLORS.cable);
    expect(cables.reduce((sum, st) => sum + st.moves, 0)).toBe(10);
  });

  it("rings each selected node, and only those", () => {
    const selection = new NodeSelection(s.index.hosts.length);
    selection.add([0, 1, 2]);
    const { ctx, strokes } = fakeCtx();
    drawFabric(ctx, frameOf(s, view, { selection }));
    const rings = strokes.filter((st) => st.style === COLORS.select);
    expect(rings.reduce((sum, st) => sum + st.shapes, 0)).toBe(3);
  });

  it("draws nothing selected when the selection is empty", () => {
    const selection = new NodeSelection(s.index.hosts.length);
    const { ctx, strokes } = fakeCtx();
    drawFabric(ctx, frameOf(s, view, { selection }));
    expect(strokes.filter((st) => st.style === COLORS.select)).toHaveLength(0);
  });
});

describe("selection at machine level", () => {
  const s = setup("cells23");
  const view = fitView(s.layout.world, 320, 240);

  it("rings a whole cell fully and a partly selected cell on two sides only", () => {
    const selection = new NodeSelection(s.index.hosts.length);
    const first = s.index.groups[s.layout.tiles[0]];
    const second = s.index.groups[s.layout.tiles[1]];
    for (const [a, b] of first.ranges) selection.addRange(a, b);
    selection.add([second.ranges[0][0]]);
    const { ctx, strokes } = fakeCtx();
    drawFabric(ctx, frameOf(s, view, { selection, ...SMALL }));
    const rings = strokes.filter((st) => st.style === COLORS.select);
    // The full ring is one rounded rect; the half ring is a polyline of one move, two lines.
    expect(rings.reduce((sum, st) => sum + st.shapes, 0)).toBe(1);
    expect(rings.reduce((sum, st) => sum + st.moves, 0)).toBe(1);
  });
});

/** Nine groups of four leaves of eight nodes, every pair joined by a global link. */
function ringSetup() {
  const groups: Fabric["groups"] = [];
  let next = 1;
  for (let c = 1; c <= 9; c++) {
    const first = next;
    for (let l = 1; l <= 4; l++) {
      groups.push({
        id: `sw${c}-${l}`,
        level: 0,
        parent: `g${c}`,
        hosts: `n[${String(next).padStart(3, "0")}-${String(next + 7).padStart(3, "0")}]`,
        count: 8,
      });
      next += 8;
    }
    groups.push({
      id: `g${c}`,
      level: 1,
      parent: null,
      hosts: `n[${String(first).padStart(3, "0")}-${String(next - 1).padStart(3, "0")}]`,
      count: 32,
    });
  }
  const fabric = {
    fabric_version: 1,
    source: "synthetic",
    layout_hint: "dragonfly",
    levels: [
      { index: 0, name: "leaf" },
      { index: 1, name: "group" },
    ],
    groups,
    profiles: [],
    hosts: `n[001-${String(next - 1).padStart(3, "0")}]`,
    unplaced: "",
    notes: [],
    links: [] as { a: string; b: string; kind: string; mult: number; source: string }[],
    hash: "ring",
  } as Fabric;
  for (let a = 1; a <= 9; a++) {
    for (let b = a + 1; b <= 9; b++) {
      fabric.links!.push({ a: `g${a}`, b: `g${b}`, kind: "global", mult: 1, source: "test" });
    }
  }
  const index = buildFabricIndex(fabric);
  const layout = layoutFabric(layoutInputOf(fabric, index));
  return { index, layout, applied: applyStates(index, { idle: "n[001-100]" }) };
}

describe("cable load on a dragonfly", () => {
  const s = ringSetup();
  const view = fitView(s.layout.world, 1200, 800);
  const globals = s.layout.cables.filter((c) => c.kind === "global").length;

  it("has global cables to draw", () => {
    expect(s.layout.strategy).toBe("ring");
    expect(globals).toBeGreaterThan(0);
  });

  it("dashes the cables flagged dashed, with the line dash set and then cleared", () => {
    const value = new Float32Array(s.layout.cables.length).fill(0.5);
    const dashed = new Uint8Array(s.layout.cables.length);
    s.layout.cables.forEach((c, i) => {
      if (c.kind === "global") dashed[i] = 1;
    });
    const { ctx, dashes } = fakeCtx();
    drawFabric(ctx, frameOf(s, view, { cableLoad: { value, dashed } }));
    expect(dashes.some((d) => d.length > 0)).toBe(true);
    expect(dashes[dashes.length - 1]).toEqual([]);
  });

  it("sets no dash when nothing is flagged", () => {
    const value = new Float32Array(s.layout.cables.length).fill(0.5);
    const dashed = new Uint8Array(s.layout.cables.length);
    const { ctx, dashes } = fakeCtx();
    drawFabric(ctx, frameOf(s, view, { cableLoad: { value, dashed } }));
    expect(dashes.some((d) => d.length > 0)).toBe(false);
  });
});

describe("the dfly fixture at machine level", () => {
  const s = setup("dfly");
  const view = fitView(s.layout.world, 320, 240);

  it("is a ring of 16 group tiles on a circle", () => {
    expect(lodAt(s.layout, view.k)).toBe("machine");
    expect(s.layout.strategy).toBe("ring");
    const { ctx, calls } = fakeCtx();
    drawFabric(ctx, frameOf(s, view, SMALL));
    expect(calls.roundRect).toBe(16);
    expect(calls.arc ?? 0).toBe(0);
  });

  it("draws the 120 global cables, one move each, in the global colour", () => {
    const { ctx, strokes } = fakeCtx();
    drawFabric(ctx, frameOf(s, view, SMALL));
    const globals = strokes.filter((st) => st.style === COLORS.global);
    expect(globals.reduce((sum, st) => sum + st.moves, 0)).toBe(120);
  });
});

describe("a flat fabric and a torus", () => {
  it("draws lab4 at any zoom with no levels: its four nodes, four cables", () => {
    const s = setup("lab4");
    const view = fitView(s.layout.world, 1200, 800);
    const { ctx, strokes } = fakeCtx();
    expect(() => drawFabric(ctx, frameOf(s, view))).not.toThrow();
    const cables = strokes.filter((st) => st.style === COLORS.cable);
    expect(cables.reduce((sum, st) => sum + st.moves, 0)).toBe(4);
    const wide: View = { x: 0, y: 0, k: 0.05 };
    const again = fakeCtx();
    expect(() => drawFabric(again.ctx, frameOf(s, wide))).not.toThrow();
  });

  it("draws the torus neighbour cables as one batch of lines in the torus colour", () => {
    const s = setup("torus");
    const view = fitView(s.layout.world, 1200, 800);
    const { ctx, strokes } = fakeCtx();
    expect(() => drawFabric(ctx, frameOf(s, view))).not.toThrow();
    expect(strokes.some((st) => st.style === COLORS.torus && st.moves > 0)).toBe(true);
  });
});
