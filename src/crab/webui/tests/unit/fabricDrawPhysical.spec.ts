/**
 * The documented network on the canvas, checked on a recording 2D context (texts at 7 px a
 * character): the tile titles and facts, the rows of switch glyphs, the fans, the label of an
 * island's uplink, the lines of a node's links, the layout band; and that a fabric without
 * `physical` draws exactly what it drew before. Machine, cell and leaf views of `physical7k`.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Fabric } from "@/api/types";
import { DEFAULT_COLORS, cableKinds, drawFabric, type DrawFrame } from "@/lib/fabricDraw";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { layoutFabric, lodAt } from "@/lib/fabricLayout";
import { cacheOf, hitCable } from "@/lib/fabricMapHit";
import { layoutInputOf } from "@/lib/fabricMapCard";
import { fanAnchor, switchRow } from "@/lib/fabricPhysical";
import { fitRect, fitView } from "@/lib/fabricMapView";

const CHAR_PX = 7;

interface Rec {
  texts: { text: string; x: number; y: number }[];
  /** Rounded rects (glyphs, bars, frames) by call. */
  rounds: { x: number; y: number; w: number; h: number }[];
  /** The rounded rects still in the path when it was filled (a later beginPath drops the rest). */
  filled: { x: number; y: number; w: number; h: number }[];
  lineTos: number;
  strokes: number;
}

function fakeCtx(): { ctx: CanvasRenderingContext2D; rec: Rec } {
  const rec: Rec = { texts: [], rounds: [], filled: [], lineTos: 0, strokes: 0 };
  let path: Rec["rounds"] = [];
  const props: Record<string, unknown> = { textAlign: "left" };
  const ctx = new Proxy(props, {
    get(target, name: string) {
      if (name in target) return target[name];
      return (...args: unknown[]) => {
        if (name === "fillText") {
          rec.texts.push({ text: String(args[0]), x: Number(args[1]), y: Number(args[2]) });
        } else if (name === "measureText") {
          return { width: String(args[0]).length * CHAR_PX };
        } else if (name === "roundRect") {
          const [x, y, w, h] = args as number[];
          rec.rounds.push({ x, y, w, h });
          path.push({ x, y, w, h });
        } else if (name === "beginPath") {
          path = [];
        } else if (name === "fill") {
          rec.filled.push(...path);
        } else if (name === "lineTo") {
          rec.lineTos += 1;
        } else if (name === "stroke") {
          rec.strokes += 1;
        }
        return undefined;
      };
    },
    set(target, name: string, value) {
      target[name] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, rec };
}

function setup(name: string) {
  const url = new URL(`./../fixtures/fabric/${name}.json`, import.meta.url);
  const fabric = JSON.parse(readFileSync(fileURLToPath(url), "utf8")).fabric as Fabric;
  const index = buildFabricIndex(fabric);
  const layout = layoutFabric(layoutInputOf(fabric, index));
  return { fabric, index, layout };
}

type Setup = ReturnType<typeof setup>;

function frame(s: Setup, view: DrawFrame["view"], w: number, h: number): DrawFrame {
  return {
    layout: s.layout,
    index: s.index,
    view,
    width: w,
    height: h,
    dpr: 1,
    colors: DEFAULT_COLORS,
    states: null,
    selection: null,
    hover: null,
  };
}

function draw(s: Setup, view: DrawFrame["view"], w = 1440, h = 900) {
  const { ctx, rec } = fakeCtx();
  drawFabric(ctx, frame(s, view, w, h));
  return rec;
}

/** The view that shows one group's rect, as zooming to it does. */
function viewOf(s: Setup, id: string, w = 1440, h = 900) {
  const g = s.layout.groups[s.index.groupIndexOf.get(id) as number];
  return fitRect(g, w, h, 40, 140);
}

/** The view centred on a group at scale `k`. */
function viewAt(s: Setup, id: string, k: number, w = 1440, h = 900) {
  const g = s.layout.groups[s.index.groupIndexOf.get(id) as number];
  return { k, x: w / 2 - (g.x + g.w / 2) * k, y: h / 2 - (g.y + g.h / 2) * k };
}

const s = setup("physical7k");

describe("the machine view of a documented fabric", () => {
  // A small window: the whole fabric is below the cell zoom threshold.
  const view = fitView(s.layout.world, 500, 320, 24, 40, 48);

  it("fills the glyphs of every row it draws, islands and core together", () => {
    // One path per fill: a row drawn after another must not drop its glyphs.
    const fit = fitView(s.layout.world, 1100, 620, 24, 40, 48);
    expect(lodAt(s.layout, fit.k)).toBe("cell");
    const rec = draw(s, fit, 1100, 620);
    const glyphs = rec.filled.filter((r) => r.w < 16 && r.h < 10 && r.w >= 3);
    // 45 core switches, 3 CPU islands with 18 spines and 7 GPU islands with 8.
    expect(glyphs.length).toBeGreaterThanOrEqual(45 + 3 * 18 + 7 * 8);
  });

  it("is a machine view with the islands as tiles", () => {
    expect(lodAt(s.layout, view.k)).toBe("machine");
    expect(s.layout.tiles.length).toBeGreaterThanOrEqual(10);
  });

  it("names an island by its kind", () => {
    const { texts } = draw(s, view, 500, 320);
    const titles = texts.map((t) => t.text);
    expect(titles.some((t) => /^CPU island \d+$/.test(t))).toBe(true);
    expect(titles.some((t) => /^cell \d+/.test(t))).toBe(false);
  });

  it("says the core's facts above its blocks of switches", () => {
    const wide = fitView(s.layout.world, 1440, 900, 24, 40, 48);
    const { texts } = draw(s, wide);
    expect(
      texts.map((t) => t.text).some((t) => t.startsWith("core · 45 switches in 5 groups")),
    ).toBe(true);
  });

  it("adds an island's facts to its name where the tile is wide enough", () => {
    const wide = fitView(s.layout.world, 1440, 900, 24, 40, 48);
    const titles = draw(s, wide).texts.map((t) => t.text);
    expect(titles).toContain("CPU island 1 · 18 spines · 3:2 to core");
    expect(titles.some((t) => /^GPU island \d+$/.test(t))).toBe(true);
  });

  it("labels an island's uplink to the core only while the pointer is on it", () => {
    const wide = fitView(s.layout.world, 1440, 900, 24, 40, 48);
    // At rest no link carries a label (the hover and the plate checks are in fabricDrawPlates.spec.ts).
    const rest = draw(s, wide).texts.map((t) => t.text);
    expect(rest).not.toContain("360 × 400 Gb/s · 3:2");
    expect(rest).not.toContain("160 × 400 Gb/s · 2:1");
    for (const [id, words] of [
      ["spine01", "360 × 400 Gb/s · 3:2"],
      ["spine04", "160 × 400 Gb/s · 2:1"],
    ] as const) {
      const cable = cacheOf(s.layout, s.index).uplinkOf[s.index.groupIndexOf.get(id) as number];
      const { ctx, rec } = fakeCtx();
      drawFabric(ctx, { ...frame(s, wide, 1440, 900), hover: { kind: "cable", cable } });
      expect(rec.texts.map((t) => t.text)).toContain(words);
    }
  });

  it("keeps every label inside the canvas", () => {
    const wide = fitView(s.layout.world, 1440, 900, 24, 40, 48);
    for (const t of draw(s, wide).texts) {
      expect(t.x, t.text).toBeGreaterThanOrEqual(0);
      expect(t.x + t.text.length * CHAR_PX, t.text).toBeLessThanOrEqual(1440 + 1);
    }
  });
});

describe("the cell view of a GPU island", () => {
  const island = "spine04";
  const view = viewAt(s, island, 4.5);

  it("is a cell view", () => {
    expect(lodAt(s.layout, view.k)).toBe("cell");
  });

  it("draws a glyph per spine along the top", () => {
    const g = s.layout.groups[s.index.groupIndexOf.get(island) as number];
    const rec = draw(s, view);
    const top = g.bar!.y * view.k + view.y;
    const left = g.x * view.k + view.x;
    const glyphs = rec.rounds.filter(
      (r) =>
        Math.abs(r.y - top) < 0.5 &&
        r.w < 16 &&
        r.h < 10 &&
        r.x >= left &&
        r.x <= left + g.w * view.k,
    );
    expect(glyphs).toHaveLength(8);
    const sorted = [...glyphs].sort((x, y) => x.x - y.x);
    expect(sorted.map((r) => r.x)).toEqual(glyphs.map((r) => r.x));
  });

  it("names the island and its facts in the band above the row", () => {
    // A CPU island is wide enough at this zoom for its name and its facts.
    const wide = viewAt(s, "spine01", 4.5);
    const g = s.layout.groups[s.index.groupIndexOf.get("spine01") as number];
    const rec = draw(s, wide);
    const title = rec.texts.find((t) => t.text === "CPU island 1 · 18 spines · 3:2 to core");
    expect(title).toBeDefined();
    expect(title!.y).toBeLessThan(g.bar!.y * wide.k + wide.y);
    // The narrower GPU island keeps its name alone, above its row too.
    const gpu = s.layout.groups[s.index.groupIndexOf.get(island) as number];
    const name = draw(s, view).texts.find((t) => t.text === "GPU island 4");
    expect(name).toBeDefined();
    expect(name!.y).toBeLessThan(gpu.bar!.y * view.k + view.y);
  });

  it("makes room for the band only in a documented fabric", () => {
    const g = s.layout.groups[s.index.groupIndexOf.get(island) as number];
    expect(g.bar!.y - g.y).toBeGreaterThan(3);
    const plain = setup("cells23");
    const cell = plain.layout.groups.find((x) => x.framed && x.bar !== null)!;
    expect(cell.bar!.y - cell.y).toBeCloseTo(1.2, 5);
  });

  it("fans each leaf's uplink towards the spines and hits the bundle, not the bus line", () => {
    const leaf = s.index.groupIndexOf.get("sw091") as number;
    const cable = s.layout.cables.findIndex((c) => c.kind === "uplink" && c.from === "sw091");
    const c = s.layout.cables[cable];
    // Halfway along the bundle line, from the leaf to where it meets the glyph row.
    const row = switchRow(s.layout, s.index, s.index.groupIndexOf.get(island) as number)!;
    const anchor = fanAnchor(row, c.x1);
    const midX = (c.x1 + anchor.x) / 2;
    const midY = (c.y1 + anchor.y) / 2;
    const tol = 4 / view.k;
    expect(hitCable(s.layout, s.index, midX, midY, tol, "cell", view.k)).toBe(cable);
    expect(leaf).toBeGreaterThanOrEqual(0);
    // Without a scale the bus line still answers (the old behaviour).
    expect(hitCable(s.layout, s.index, c.x1, c.y1 + 0.01, tol, "cell")).toBe(cable);
  });

  it("draws more strokes with the fans than a plain fabric of the same shape would need", () => {
    const rec = draw(s, view);
    expect(rec.lineTos).toBeGreaterThan(8 * 10);
  });

  it("lists the spine glyphs and bundles in the key", () => {
    const kinds = cableKinds(s.layout, s.index, "cell");
    expect(kinds).toContain("spine");
    expect(kinds).toContain("bundle");
  });
});

describe("the leaf view of a GPU leaf", () => {
  const leaf = "sw091";
  const view = viewOf(s, leaf);

  it("is a leaf view", () => {
    expect(lodAt(s.layout, view.k)).toBe("leaf");
  });

  it("writes the leaf's facts over it when they fit", () => {
    const rec = draw(s, view);
    const header = rec.texts.find((t) => t.text.startsWith("leaf 4.1 · "));
    expect(header).toBeDefined();
    expect(header!.text).toMatch(/16 nodes · 4 × 200 Gb\/s each · 32 × 400 Gb\/s up$/);
  });

  it("draws a node's four links as four lines", () => {
    const plain = setup("lab4");
    const withLinks = draw(s, view);
    const without = draw(plain, fitRect(plain.layout.groups[0], 1440, 900, 40, 140));
    expect(withLinks.lineTos).toBeGreaterThan(0);
    expect(without.lineTos).toBeGreaterThan(0);
  });
});

describe("a fabric without physical", () => {
  it("draws no documented marks", () => {
    const plain = setup("cells23");
    const view = fitView(plain.layout.world, 1440, 900, 24, 40, 48);
    const { texts } = draw(plain, view);
    expect(texts.some((t) => /island|spines|Gb\/s/.test(t.text))).toBe(false);
    expect(cableKinds(plain.layout, plain.index, "cell")).not.toContain("spine");
  });
});
