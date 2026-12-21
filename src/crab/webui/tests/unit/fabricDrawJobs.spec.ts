/**
 * Jobs on the map's drawing, checked against a fake 2D context that records every fill with the
 * colour and the alpha it was made with: a leaf painted by its dominant job on the whole machine,
 * node slices on a cell, one chip per node on a leaf, the lit job against the rest, and the curves
 * between the parts of a job. Nothing here looks at pixels; the render check is done by eye.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Fabric, QueueAnswer } from "@/api/types";
import {
  DEFAULT_COLORS,
  drawFabric,
  type DrawFrame,
  type FabColors,
  type Overlay,
} from "@/lib/fabricDraw";
import { applyStates, buildFabricIndex } from "@/lib/fabricIndex";
import { layoutFabric, lodAt } from "@/lib/fabricLayout";
import { layoutInputOf } from "@/lib/fabricMapCard";
import { fitRect, fitView, type View } from "@/lib/fabricMapView";
import { buildHighlight, buildJobModel, leafDominance } from "@/lib/jobOverlay";

interface Fill {
  style: string;
  alpha: number;
  op: "fill" | "fillRect";
}

function fakeCtx() {
  const calls: Record<string, number> = {};
  const fills: Fill[] = [];
  const strokes: { style: string; alpha: number }[] = [];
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
        if (name === "fill" || name === "fillRect") {
          fills.push({
            style: String(target.fillStyle),
            alpha: Number(target.globalAlpha),
            op: name,
          });
        } else if (name === "stroke") {
          strokes.push({ style: String(target.strokeStyle), alpha: Number(target.globalAlpha) });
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
  return { ctx, calls, fills, strokes };
}

// Every job colour is its own string, so a fill can be told apart by its style.
const JOBS = ["", ...Array.from({ length: 12 }, (_, i) => `#job${i + 1}`), "#jobother"];
const COLORS: FabColors = { ...DEFAULT_COLORS, bg: "#000001", hover: "#000008", jobs: JOBS };

function fixture<T>(name: string): T {
  const url = new URL(`./../fixtures/fabric/${name}`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), "utf8")) as T;
}

const fabric = fixture<{ fabric: Fabric }>("cells23.json").fabric;
const index = buildFabricIndex(fabric);
const layout = layoutFabric(layoutInputOf(fabric, index));
const applied = applyStates(
  index,
  fixture<{ states: Record<string, string> }>("cells23.state.json").states,
);
const model = buildJobModel(index, fixture<QueueAnswer>("cells23.queue.json"));
const dom = leafDominance(index, model);

function overlay(extra: Partial<Overlay> = {}): Overlay {
  return {
    colors: model.colors,
    outline: model.outline,
    expected: model.expected,
    leafColor: dom.color,
    leafShare: dom.share,
    leafMine: dom.mine,
    leafExpected: dom.expected,
    ...extra,
  };
}

function frame(view: View, extra: Partial<DrawFrame> = {}): DrawFrame {
  return {
    layout,
    index,
    view,
    width: 1200,
    height: 800,
    dpr: 1,
    colors: COLORS,
    states: applied,
    selection: null,
    hover: null,
    ...extra,
  };
}

const isJob = (f: Fill) => f.style.startsWith("#job");
const MACHINE = { width: 320, height: 240 };

/** The cell (tile) a leaf is in. */
function cellOf(leaf: number): number {
  let g = leaf;
  while (!layout.tiles.includes(g)) g = index.groups[g].parent;
  return g;
}

/** The first cell that has a leaf flagged in `flags`. */
function cellWith(flags: Uint8Array): number {
  const leaf = flags.findIndex((v, g) => v === 1 && index.groups[g].level === 0);
  return cellOf(leaf);
}

/** A cell on a 300 x 220 canvas: the cell level, a node about 4 px wide. */
const CELL_CANVAS = { width: 300, height: 220 };
const cellViewOf = (cell: number) => fitRect(layout.groups[cell], 300, 220, 8, 140);
const cell = layout.tiles[6];
const cellView = cellViewOf(cell);

describe("jobs on the whole machine", () => {
  const view = fitView(layout.world, 320, 240);

  it("paints each leaf by the job that holds most of it, one mark per leaf", () => {
    expect(lodAt(layout, view.k)).toBe("machine");
    const { ctx, fills } = fakeCtx();
    drawFabric(ctx, frame(view, { ...MACHINE, overlay: overlay() }));
    const marks = fills.filter((f) => isJob(f) && f.op === "fillRect");
    const withJob = [...dom.color].filter((c) => c !== 0).length;
    expect(withJob).toBeGreaterThan(100);
    expect(marks).toHaveLength(withJob);
    // The colour of each mark is its leaf's dominant job.
    const want = new Map<string, number>();
    for (const c of dom.color) if (c !== 0) want.set(JOBS[c], (want.get(JOBS[c]) ?? 0) + 1);
    const got = new Map<string, number>();
    for (const m of marks) got.set(m.style, (got.get(m.style) ?? 0) + 1);
    expect(got).toEqual(want);
  });

  it("draws no bar of state on a tile, with or without jobs", () => {
    const stateFills = (o: Overlay | null) => {
      const { ctx, fills } = fakeCtx();
      drawFabric(ctx, frame(view, { ...MACHINE, overlay: o }));
      return fills.filter((f) => COLORS.states.includes(f.style) && f.op === "fillRect").length;
    };
    expect(stateFills(null)).toBe(0);
    expect(stateFills(overlay())).toBe(0);
  });

  it("draws nothing of the jobs without an overlay", () => {
    const { ctx, fills } = fakeCtx();
    drawFabric(ctx, frame(view, MACHINE));
    expect(fills.filter(isJob)).toHaveLength(0);
  });
});

describe("jobs on a cell", () => {
  it("is the cell level, with each node's state as its own pale square beside the jobs, never a bar", () => {
    expect(lodAt(layout, cellView.k)).toBe("cell");
    const { ctx, fills } = fakeCtx();
    drawFabric(ctx, frame(cellView, { ...CELL_CANVAS, overlay: overlay() }));
    const isState = (f: Fill) => COLORS.states.includes(f.style);
    const squares = fills.filter((f) => isState(f) && f.op === "fill" && f.alpha === 0.5);
    expect(squares.length).toBeGreaterThan(0);
    expect(fills.filter((f) => isState(f) && f.op === "fillRect")).toHaveLength(0);
    expect(fills.filter(isJob).length).toBeGreaterThan(0);
  });

  it("gives each node its own slice where a node is at least two pixels wide, else one mark per leaf", () => {
    // k = 5.6: a node is about 4.5 px wide, so every busy node is a slice.
    const wide = fakeCtx();
    drawFabric(wide.ctx, frame(cellView, { ...CELL_CANVAS, overlay: overlay() }));
    const slices = wide.fills.filter((f) => isJob(f) && f.op === "fillRect");
    let busyNodes = 0;
    for (const [start, end] of index.groups[cell].ranges) {
      for (let n = start; n < end; n++) if (model.colors[n] !== 0) busyNodes += 1;
    }
    expect(slices.length).toBeGreaterThanOrEqual(busyNodes);
    // k = 2.1 is still the cell level, but a node is 1.7 px wide: one mark per leaf.
    const g = layout.groups[cell];
    const far: View = { k: 2.1, x: 10 - g.x * 2.1, y: 10 - g.y * 2.1 };
    expect(lodAt(layout, far.k)).toBe("cell");
    const narrow = fakeCtx();
    drawFabric(narrow.ctx, frame(far, { ...CELL_CANVAS, overlay: overlay() }));
    const marks = narrow.fills.filter((f) => isJob(f) && f.op === "fillRect");
    // One mark for each leaf with a job on the screen, whatever the number of its nodes.
    const onScreen = (pad: number) =>
      index.groups.filter((grp, leaf) => {
        if (grp.level !== 0 || dom.color[leaf] === 0) return false;
        const r = layout.groups[leaf];
        const x0 = -far.x / far.k - pad;
        const y0 = -far.y / far.k - pad;
        const x1 = (CELL_CANVAS.width - far.x) / far.k + pad;
        const y1 = (CELL_CANVAS.height - far.y) / far.k + pad;
        return r.x <= x1 && r.x + r.w >= x0 && r.y <= y1 && r.y + r.h >= y0;
      }).length;
    expect(marks.length).toBeGreaterThanOrEqual(onScreen(0));
    expect(marks.length).toBeLessThanOrEqual(onScreen(4 / far.k));
    expect(marks.length).toBeGreaterThan(0);
  });
});

describe("jobs on a leaf", () => {
  const busy = index.groups.findIndex(
    (g, i) => g.level === 0 && dom.color[i] !== 0 && dom.share[i] === 1,
  );
  const leafView = fitRect(layout.groups[busy], 1200, 800, 60, 140);

  it("draws one chip per node of a job, in the job's colour", () => {
    expect(busy).toBeGreaterThanOrEqual(0);
    expect(lodAt(layout, leafView.k)).toBe("leaf");
    const { ctx, fills } = fakeCtx();
    drawFabric(ctx, frame(leafView, { overlay: overlay() }));
    const chips = fills.filter((f) => isJob(f) && f.op === "fill");
    const nodes = index.groups[busy].count;
    expect(chips.length).toBeGreaterThanOrEqual(nodes);
    expect(chips.some((f) => f.style === JOBS[dom.color[busy]])).toBe(true);
    // Nodes of no job stay in their state colour, stepped back.
    const state = fills.filter((f) => COLORS.states.includes(f.style) && f.op === "fill");
    expect(state.every((f) => f.alpha <= 0.5)).toBe(true);
  });

  it("lights one job at full strength and fades the rest", () => {
    // A cell with two jobs in it, on a 700 x 500 canvas: still the leaf level, so both show.
    const shared = layout.tiles.find((t) => {
      const owners = new Set<number>();
      for (const [start, end] of index.groups[t].ranges) {
        for (let n = start; n < end; n++) if (model.owner[n] >= 0) owners.add(model.owner[n]);
      }
      return owners.size >= 2;
    })!;
    const job =
      model.owner[
        index.groups[shared].ranges[0][0] +
          model.owner.slice(index.groups[shared].ranges[0][0]).findIndex((j) => j >= 0)
      ];
    const light = buildHighlight(index, layout, model.running[job].nodes);
    const wholeCell = fitRect(layout.groups[shared], 700, 500, 8, 140);
    expect(lodAt(layout, wholeCell.k)).toBe("leaf");
    const { ctx, fills, strokes } = fakeCtx();
    drawFabric(
      ctx,
      frame(wholeCell, { width: 700, height: 500, overlay: overlay({ highlight: light }) }),
    );
    const chips = fills.filter((f) => isJob(f) && f.op === "fill");
    expect(chips.some((f) => f.alpha === 1)).toBe(true);
    expect(chips.some((f) => f.alpha === 0.3)).toBe(true);
    // A ring in the hover colour round the lit nodes.
    expect(strokes.some((s) => s.style === COLORS.hover)).toBe(true);
  });
});

describe("the curves between the parts of a job", () => {
  const view = fitView(layout.world, 320, 240);

  it("draws one soft curve from the biggest part to each other cell the job spans", () => {
    const light = buildHighlight(index, layout, model.running[0].nodes);
    expect(light.curves.length).toBeGreaterThan(0);
    const { ctx, calls, strokes } = fakeCtx();
    drawFabric(ctx, frame(view, { ...MACHINE, overlay: overlay({ highlight: light }) }));
    expect(calls.quadraticCurveTo).toBe(light.curves.length);
    expect(strokes.some((s) => s.style === COLORS.hover && s.alpha === 0.8)).toBe(true);
  });

  it("draws none for a job inside one cell, and none when nothing is lit", () => {
    const { ctx, calls } = fakeCtx();
    drawFabric(ctx, frame(view, { ...MACHINE, overlay: overlay() }));
    expect(calls.quadraticCurveTo ?? 0).toBe(0);
  });
});

describe("planned and own marks", () => {
  it("dashes the leaves with planned nodes of a pending job", () => {
    const planned = cellViewOf(cellWith(dom.expected));
    const { ctx, calls } = fakeCtx();
    drawFabric(ctx, frame(planned, { ...CELL_CANVAS, overlay: overlay() }));
    expect(calls.setLineDash).toBeGreaterThan(0);
    const none = fakeCtx();
    drawFabric(
      none.ctx,
      frame(planned, {
        ...CELL_CANVAS,
        overlay: overlay({ leafExpected: undefined, expected: undefined }),
      }),
    );
    expect(none.calls.setLineDash ?? 0).toBe(0);
  });

  it("outlines the leaves with your jobs in the 'mine' colour", () => {
    const own = cellViewOf(cellWith(dom.mine));
    const { ctx, strokes } = fakeCtx();
    drawFabric(ctx, frame(own, { ...CELL_CANVAS, overlay: overlay() }));
    expect(strokes.some((s) => s.style === COLORS.mine)).toBe(true);
  });
});

describe("the forecast marks", () => {
  // A colour no other stroke has, so the forecast's dashes can be told from the planned ones.
  const FORECAST_COLORS: FabColors = { ...COLORS, text: "#000007" };
  const leaf = index.groups.findIndex((g) => g.level === 0 && g.count > 0);
  const nodes = new Uint8Array(index.hosts.length);
  const leaves = new Uint8Array(index.groups.length);
  const first = index.groups[leaf].ranges[0][0];
  nodes[first] = 1;
  leaves[leaf] = 1;
  const leafView = fitRect(layout.groups[leaf], 600, 300, 8, 140);
  const strokedForecast = (view: View, canvas: object, extra: Partial<Overlay>) => {
    const { ctx, calls, strokes } = fakeCtx();
    drawFabric(ctx, frame(view, { ...canvas, colors: FORECAST_COLORS, overlay: overlay(extra) }));
    return {
      dashed: calls.setLineDash ?? 0,
      strokes: strokes.filter((s) => s.style === "#000007"),
    };
  };

  it("dashes each forecast node in the text colour at node level", () => {
    expect(lodAt(layout, leafView.k)).toBe("leaf");
    const on = strokedForecast(leafView, { width: 600, height: 300 }, { forecast: nodes });
    expect(on.strokes.length).toBeGreaterThan(0);
    expect(on.dashed).toBeGreaterThan(0);
    const off = strokedForecast(leafView, { width: 600, height: 300 }, {});
    expect(off.strokes).toHaveLength(0);
  });

  it("dashes the leaf of a forecast node where a node is too small to show by itself", () => {
    const cellView = cellViewOf(cellOf(leaf));
    const on = strokedForecast(cellView, CELL_CANVAS, { leafForecast: leaves });
    expect(on.strokes.length).toBeGreaterThan(0);
    const off = strokedForecast(cellView, CELL_CANVAS, {});
    expect(off.strokes).toHaveLength(0);
  });
});
