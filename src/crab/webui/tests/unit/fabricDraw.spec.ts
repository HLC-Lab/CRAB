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
import { groupTitle } from "@/lib/fabricNames";
import { layoutFabric, lodAt } from "@/lib/fabricLayout";
import { fitRect, fitView, zoomLimits, type View } from "@/lib/fabricMapView";
import { layoutInputOf } from "@/lib/fabricMapCard";
import { cacheOf } from "@/lib/fabricMapHit";
import { NodeSelection } from "@/lib/selection";
import { withGlobalLinks } from "./globalLinks";

interface Stroke {
  style: unknown;
  shapes: number;
  moves: number;
  dash: number[];
}

interface Fill {
  style: unknown;
  alpha: number;
}

interface Text {
  text: string;
  x: number;
  y: number;
  style: unknown;
  align: unknown;
}

/** A 2D context that counts calls and remembers each stroke with the style it was made with. */
function fakeCtx() {
  const calls: Record<string, number> = {};
  const strokes: Stroke[] = [];
  const fills: Fill[] = [];
  const fillRects: Fill[] = [];
  const texts: Text[] = [];
  const rects: number[][] = [];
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
          if (name === "rect") rects.push(args as number[]);
        } else if (name === "fill" || name === "fillRect") {
          (name === "fill" ? fills : fillRects).push({
            style: target.fillStyle,
            alpha: Number(target.globalAlpha),
          });
        } else if (name === "fillText") {
          texts.push({
            text: String(args[0]),
            x: Number(args[1]),
            y: Number(args[2]),
            style: target.fillStyle,
            align: target.textAlign,
          });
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
  return { ctx, calls, strokes, fills, fillRects, texts, rects, dashes };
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
  globalQuiet: "#000009",
  text3: "#00000a",
};

function read(name: string): { fabric: Fabric; states: Record<string, string> } {
  const dir = "./../fixtures/fabric/";
  const parse = (file: string) =>
    JSON.parse(readFileSync(fileURLToPath(new URL(`${dir}${file}`, import.meta.url)), "utf8"));
  return {
    fabric: withGlobalLinks(parse(`${name}.json`).fabric),
    states: parse(`${name}.state.json`).states,
  };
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

  it("rings each selected node, and only those: an outer ring and a 1 px inner ring", () => {
    const selection = new NodeSelection(s.index.hosts.length);
    selection.add([0, 1, 2]);
    const { ctx, strokes } = fakeCtx();
    drawFabric(ctx, frameOf(s, view, { selection }));
    // Rings are shapes; the lit links of a selection are select-coloured lines with none.
    const rings = strokes.filter((st) => st.style === COLORS.select && st.shapes > 0);
    // The leaf and its cell are partly selected: two dashed outlines first, then the node rings.
    expect(rings.map((st) => [st.shapes, st.dash])).toEqual([
      [2, [4, 3]],
      [3, []],
      [3, []],
    ]);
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

  it("outlines a whole cell solid and a partly selected one dashed, both all the way round", () => {
    const selection = new NodeSelection(s.index.hosts.length);
    const first = s.index.groups[s.layout.tiles[0]];
    const second = s.index.groups[s.layout.tiles[1]];
    for (const [a, b] of first.ranges) selection.addRange(a, b);
    selection.add([second.ranges[0][0]]);
    const { ctx, strokes } = fakeCtx();
    drawFabric(ctx, frameOf(s, view, { selection, ...SMALL }));
    const rings = strokes.filter((st) => st.style === COLORS.select && st.shapes > 0);
    // Each is one rounded rect (four sides, no open polyline); only the partial one is dashed.
    expect(rings.map((st) => [st.shapes, st.moves, st.dash])).toEqual([
      [1, 0, []],
      [1, 0, [4, 3]],
    ]);
  });

  it("at cell level a whole selected cell is one outline, not one per leaf inside it", () => {
    const cellView = fitView(s.layout.world, 1200, 800);
    expect(lodAt(s.layout, cellView.k)).toBe("cell");
    const selection = new NodeSelection(s.index.hosts.length);
    for (const [a, b] of s.index.groups[s.layout.tiles[0]].ranges) selection.addRange(a, b);
    const { ctx, strokes } = fakeCtx();
    drawFabric(ctx, frameOf(s, cellView, { selection }));
    const rings = strokes.filter((st) => st.style === COLORS.select && st.shapes > 0);
    expect(rings.map((st) => [st.shapes, st.dash])).toEqual([[1, []]]);
  });

  it("clears the dash after the partial outline, so nothing drawn later is dashed", () => {
    const selection = new NodeSelection(s.index.hosts.length);
    selection.add([s.index.groups[s.layout.tiles[1]].ranges[0][0]]);
    const { ctx, dashes } = fakeCtx();
    drawFabric(ctx, frameOf(s, view, { selection, ...SMALL }));
    expect(dashes[dashes.length - 1]).toEqual([]);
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

  it("draws the 120 global cables, one move each, all quiet at rest", () => {
    const { ctx, strokes } = fakeCtx();
    drawFabric(ctx, frameOf(s, view, SMALL));
    const quiet = strokes.filter((st) => st.style === COLORS.globalQuiet);
    expect(quiet.reduce((sum, st) => sum + st.moves, 0)).toBe(120);
    expect(strokes.filter((st) => st.style === COLORS.global)).toHaveLength(0);
  });

  /** The global cables with an end in group `g`. */
  const touching = (g: number) =>
    s.layout.cables.filter(
      (c) =>
        c.kind === "global" && (c.from === s.index.groups[g].id || c.to === s.index.groups[g].id),
    ).length;

  it("draws the links of a hovered group in full and leaves the rest quiet", () => {
    const g = s.layout.tiles[3];
    const { ctx, strokes } = fakeCtx();
    drawFabric(ctx, frameOf(s, view, { ...SMALL, hover: { kind: "group", group: g } }));
    const loud = strokes.filter((st) => st.style === COLORS.global);
    const quiet = strokes.filter((st) => st.style === COLORS.globalQuiet);
    expect(touching(g)).toBe(15);
    expect(loud.reduce((sum, st) => sum + st.moves, 0)).toBe(15);
    expect(quiet.reduce((sum, st) => sum + st.moves, 0)).toBe(105);
  });

  it("does the same for a hovered node (its group) and for a selected group", () => {
    const g = s.layout.tiles[5];
    const node = s.index.groups[g].ranges[0][0];
    const hovered = fakeCtx();
    drawFabric(hovered.ctx, frameOf(s, view, { ...SMALL, hover: { kind: "node", node } }));
    const loud = (r: ReturnType<typeof fakeCtx>) =>
      r.strokes.filter((st) => st.style === COLORS.global).reduce((n, st) => n + st.moves, 0);
    expect(loud(hovered)).toBe(15);
    const selection = new NodeSelection(s.index.hosts.length);
    selection.add([node]);
    const selected = fakeCtx();
    drawFabric(selected.ctx, frameOf(s, view, { ...SMALL, selection }));
    expect(loud(selected)).toBe(15);
  });

  it("draws every group's name on the side away from the ring centre, clear of its neighbours", () => {
    // 1200 x 800: the ring is at cell level, where the names sit above the tiles.
    const big = fitView(s.layout.world, 1200, 800);
    expect(lodAt(s.layout, big.k)).toBe("cell");
    const { ctx, texts } = fakeCtx();
    drawFabric(ctx, frameOf(s, big));
    const ring = s.layout.ring!;
    const boxes: { x0: number; y0: number; x1: number; y1: number }[] = [];
    for (const t of s.layout.tiles) {
      const g = s.layout.groups[t];
      const name = texts.find((x) => x.text === groupTitle(s.index, t, "dragonfly"));
      expect(name, s.index.groups[t].id).toBeDefined();
      const cx = (g.x + g.w / 2) * big.k + big.x;
      const cy = (g.y + g.h / 2) * big.k + big.y;
      const rx = ring.cx * big.k + big.x;
      const ry = ring.cy * big.k + big.y;
      // The name is further from the centre than the tile's own centre, and outside the tile.
      expect(Math.hypot(name!.x - rx, name!.y - ry)).toBeGreaterThan(Math.hypot(cx - rx, cy - ry));
      const half = (name!.text.length * 6) / 2;
      const inside =
        name!.x + half > g.x * big.k + big.x &&
        name!.x - half < (g.x + g.w) * big.k + big.x &&
        name!.y + 6 > g.y * big.k + big.y &&
        name!.y - 6 < (g.y + g.h) * big.k + big.y;
      expect(inside, `${name!.text} sits on its own tile`).toBe(false);
      expect(name!.align).toBe("center");
      boxes.push({ x0: name!.x - half, y0: name!.y - 6, x1: name!.x + half, y1: name!.y + 6 });
    }
    for (let a = 0; a < boxes.length; a++) {
      for (let b = a + 1; b < boxes.length; b++) {
        const A = boxes[a];
        const B = boxes[b];
        const overlap = A.x0 < B.x1 && A.x1 > B.x0 && A.y0 < B.y1 && A.y1 > B.y0;
        expect(overlap, `names ${a} and ${b} overlap`).toBe(false);
      }
    }
  });
});

describe("no bar of state anywhere in the overview", () => {
  const cases: [string, number, number][] = [
    ["cells23", 320, 240],
    ["cells23", 1200, 800],
    ["cells23", 390, 500],
    ["dfly", 320, 240],
    ["dfly", 1200, 800],
    ["torus", 1200, 800],
    ["lab4", 1200, 800],
  ];
  for (const [name, w, h] of cases) {
    it(`${name} at ${w} x ${h} fills no rectangle in a state colour`, () => {
      const s = setup(name);
      const view = fitView(s.layout.world, w, h);
      const { ctx, fillRects } = fakeCtx();
      drawFabric(ctx, frameOf(s, view, { width: w, height: h }));
      // A bar of state was a fillRect in the colour of a state.
      expect(fillRects.length).toBeGreaterThan(0);
      expect(fillRects.filter((f) => COLORS.states.includes(f.style as string))).toHaveLength(0);
    });
  }

  it("draws one small plain square per node at cell level, as wide as the scale allows", () => {
    const s = setup("cells23");
    const view = fitView(s.layout.world, 1200, 800);
    expect(lodAt(s.layout, view.k)).toBe("cell");
    const { ctx, rects, fills } = fakeCtx();
    drawFabric(ctx, frameOf(s, view));
    expect(rects).toHaveLength(s.index.hosts.length);
    for (const [, , w, h] of rects) {
      expect(w).toBeCloseTo(Math.max(1.5, view.k), 6);
      expect(h).toBeCloseTo(w, 6);
    }
    // Every state in the fixture has its colour on those squares, at full strength.
    const states = fills.filter((f) => COLORS.states.includes(f.style as string));
    expect(states.length).toBeGreaterThan(3);
    expect(states.every((f) => f.alpha === 1)).toBe(true);
  });

  it("a tile at machine level keeps its frame and one count in the quiet text colour", () => {
    const s = setup("cells23");
    const view: View = { x: 0, y: 0, k: 1.5 };
    expect(lodAt(s.layout, view.k)).toBe("machine");
    const { ctx, texts } = fakeCtx();
    drawFabric(ctx, frameOf(s, view));
    const counts = texts.filter((t) => /^[\d,]+ idle$/.test(t.text));
    expect(counts).toHaveLength(23);
    expect(counts.every((t) => t.style === COLORS.text3)).toBe(true);
    // The name is its own line, without the node count appended to it.
    expect(texts.filter((t) => /^cell \d+$/.test(t.text))).toHaveLength(23);
    expect(texts.filter((t) => /^cell \d+ \d+$/.test(t.text))).toHaveLength(0);
  });

  it("says the size of a tile when there is no state to count", () => {
    const s = setup("cells23");
    const view: View = { x: 0, y: 0, k: 1.5 };
    const { ctx, texts } = fakeCtx();
    drawFabric(ctx, frameOf(s, view, { states: null }));
    expect(texts.filter((t) => t.text === "180 nodes").length).toBeGreaterThan(10);
    expect(texts.filter((t) => /idle/.test(t.text))).toHaveLength(0);
  });
});

describe("traffic mode steps the nodes back from the cable load", () => {
  const s = setup("cells23");
  const load = {
    value: new Float32Array(s.layout.cables.length).fill(0.5),
    dashed: new Uint8Array(s.layout.cables.length),
  };
  const nodeAlphas = (view: View, extra: Partial<DrawFrame>) => {
    const { ctx, fills } = fakeCtx();
    drawFabric(ctx, frameOf(s, view, extra));
    return fills.filter((f) => COLORS.states.includes(f.style as string)).map((f) => f.alpha);
  };
  const cell = fitView(s.layout.world, 1200, 800);
  const g = s.index.groupIndexOf.get("sw0001")!;
  const leaf = fitRect(s.layout.groups[g], 1200, 800, 24, 40);

  it("draws the nodes at 0.35 while a cable load is shown, and at full strength without", () => {
    for (const view of [cell, leaf]) {
      const dim = nodeAlphas(view, { cableLoad: load });
      expect(dim.length).toBeGreaterThan(0);
      expect(dim.every((a) => a === 0.35)).toBe(true);
      expect(nodeAlphas(view, {}).every((a) => a === 1)).toBe(true);
    }
  });
});

describe("torus bundle labels", () => {
  const s = setup("torus");
  const view = fitView(s.layout.world, 1200, 800);

  it("puts the label of a cable that wraps a dimension 30% along its own line", () => {
    const { ctx, texts } = fakeCtx();
    drawFabric(ctx, frameOf(s, view));
    const wraps = cacheOf(s.layout, s.index).bundles.filter((b) => b.wrap);
    expect(wraps.length).toBeGreaterThan(0);
    for (const b of wraps) {
      const x = (b.x1 + (b.x2 - b.x1) * 0.3) * view.k + view.x;
      const y = (b.y1 + (b.y2 - b.y1) * 0.3) * view.k + view.y - 10;
      const label = texts.find((t) => t.text === `${b.n} × ↻` && Math.abs(t.x - x) < 0.01);
      expect(label, `wrap label of ${b.n}`).toBeDefined();
      expect(label!.y).toBeCloseTo(y, 6);
    }
  });

  it("keeps every label off the line of any other bundle, so a crossing is not labelled", () => {
    const { ctx, texts } = fakeCtx();
    drawFabric(ctx, frameOf(s, view));
    const bundles = cacheOf(s.layout, s.index).bundles;
    const labels = texts.filter((t) => /×/.test(t.text));
    expect(labels.length).toBeGreaterThan(2);
    const distanceTo = (x: number, y: number, b: (typeof bundles)[number]) => {
      const x1 = b.x1 * view.k + view.x;
      const y1 = b.y1 * view.k + view.y;
      const dx = (b.x2 - b.x1) * view.k;
      const dy = (b.y2 - b.y1) * view.k;
      const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy)));
      return Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy));
    };
    for (const label of labels) {
      // A label sits just above its own line, which is the nearest at its middle; no other line
      // comes within 11 px of the middle or of either end of the text.
      const half = (label.text.length * 6) / 2;
      const own = bundles
        .map((b, i) => [distanceTo(label.x, label.y, b), i] as const)
        .sort((a, b) => a[0] - b[0])[0][1];
      for (const x of [label.x - half, label.x, label.x + half]) {
        bundles.forEach((b, i) => {
          if (i === own) return;
          const d = distanceTo(x, label.y, b);
          expect(d, `${label.text}: ${d.toFixed(1)} px from another line`).toBeGreaterThanOrEqual(
            11,
          );
        });
      }
    }
  });

  it("keeps all bundle labels clear of each other", () => {
    const { ctx, texts } = fakeCtx();
    drawFabric(ctx, frameOf(s, view));
    const labels = texts.filter((t) => /×/.test(t.text));
    expect(labels.length).toBeGreaterThan(2);
    for (let a = 0; a < labels.length; a++) {
      for (let b = a + 1; b < labels.length; b++) {
        const dx = Math.abs(labels[a].x - labels[b].x);
        const dy = Math.abs(labels[a].y - labels[b].y);
        const wide = (labels[a].text.length + labels[b].text.length) * 3;
        expect(dx >= wide || dy >= 16, `${labels[a].text} and ${labels[b].text}`).toBe(true);
      }
    }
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

describe("torus bundle labels where two bundles cross in a narrow gap", () => {
  // The 2 x 2 planes at the size of the page's map: the two diagonal bundles cross in the 72 px gap.
  const s = setup("torus");
  // 72 px between the planes, as on the page at 1440 px.
  const [top, , below] = s.layout.panels;
  const k = 72 / (below.y - (top.y + top.h));
  const view: View = { k, x: 100 - top.x * k, y: 100 - top.y * k };

  it("names the line it belongs to: the own line is at least twice as near as any other", () => {
    const { ctx, texts } = fakeCtx();
    drawFabric(ctx, frameOf(s, view, { width: 1440, height: 634 }));
    const bundles = cacheOf(s.layout, s.index).bundles;
    const labels = texts.filter((t) => /×/.test(t.text));
    expect(labels).toHaveLength(bundles.length);
    const distanceTo = (x: number, y: number, b: (typeof bundles)[number]) => {
      const x1 = b.x1 * view.k + view.x;
      const y1 = b.y1 * view.k + view.y;
      const dx = (b.x2 - b.x1) * view.k;
      const dy = (b.y2 - b.y1) * view.k;
      const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy)));
      return Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy));
    };
    for (const label of labels) {
      const ds = bundles.map((b) => distanceTo(label.x, label.y, b)).sort((a, b) => a - b);
      expect(
        ds[1],
        `${label.text} at ${label.x.toFixed(0)},${label.y.toFixed(0)}: own ${ds[0].toFixed(1)}, next ${ds[1].toFixed(1)}`,
      ).toBeGreaterThanOrEqual(Math.max(2 * ds[0], 11));
    }
  });
});

describe("torus bundle labels and the plane titles", () => {
  const s = setup("torus");
  const [top, , below] = s.layout.panels;
  const gapView = (gap: number): View => {
    const k = gap / (below.y - (top.y + top.h));
    return { k, x: 100 - top.x * k, y: 100 - top.y * k };
  };
  const views: [string, View, { width: number; height: number }][] = [
    ["the fit view", fitView(s.layout.world, 1200, 800), { width: 1200, height: 800 }],
    ["a 72 px gap between the planes", gapView(72), { width: 1440, height: 634 }],
    ["a 56 px gap between the planes", gapView(56), { width: 1440, height: 634 }],
    ["a 90 px gap between the planes", gapView(90), { width: 1440, height: 634 }],
  ];

  for (const [name, view, size] of views) {
    it(`${name}: no "N ×" label touches a "z = N" title`, () => {
      const { ctx, texts } = fakeCtx();
      drawFabric(ctx, frameOf(s, view, size));
      const labels = texts.filter((t) => /×/.test(t.text));
      const titles = texts.filter((t) => /^z = \d$/.test(t.text));
      expect(labels.length).toBeGreaterThan(2);
      expect(titles).toHaveLength(s.layout.panels.length);
      for (const label of labels) {
        const w = label.text.length * 7;
        for (const title of titles) {
          // The label is centred on its point and 14 px tall; the title starts at its point, and its
          // 12 px capitals stand on the baseline.
          const apart =
            label.x + w / 2 <= title.x ||
            title.x + title.text.length * 7 <= label.x - w / 2 ||
            label.y + 7 <= title.y - 12 ||
            title.y + 3 <= label.y - 7;
          expect(
            apart,
            `${label.text} at ${label.x.toFixed(0)},${label.y.toFixed(0)} over ${title.text}`,
          ).toBe(true);
        }
      }
    });
  }
});
