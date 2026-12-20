/**
 * Group names on the map: a name is drawn when its text fits the tile and only then. Checked on a
 * fake 2D context that measures text at 7 px a character and records every fillText.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Fabric } from "@/api/types";
import { DEFAULT_COLORS, drawFabric, type DrawFrame } from "@/lib/fabricDraw";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { groupTitle } from "@/lib/fabricNames";
import { layoutFabric, lodAt } from "@/lib/fabricLayout";
import { layoutInputOf } from "@/lib/fabricMapCard";
import { fitView } from "@/lib/fabricMapView";

const CHAR_PX = 7;

interface Drawn {
  text: string;
  x: number;
  y: number;
}

function fakeCtx() {
  const texts: Drawn[] = [];
  const props: Record<string, unknown> = { textAlign: "left" };
  const ctx = new Proxy(props, {
    get(target, name: string) {
      if (name in target) return target[name];
      return (...args: unknown[]) => {
        if (name === "fillText") {
          texts.push({ text: String(args[0]), x: Number(args[1]), y: Number(args[2]) });
        } else if (name === "measureText") {
          return { width: String(args[0]).length * CHAR_PX };
        }
        return undefined;
      };
    },
    set(target, name: string, value) {
      target[name] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, texts };
}

function setup(name: string) {
  const path = `./../fixtures/fabric/${name}.json`;
  const fabric = JSON.parse(readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8"))
    .fabric as Fabric;
  const index = buildFabricIndex(fabric);
  const layout = layoutFabric(layoutInputOf(fabric, index));
  return { index, layout };
}

function drawAt(s: ReturnType<typeof setup>, width: number, height: number) {
  const view = fitView(s.layout.world, width, height);
  const frame: DrawFrame = {
    layout: s.layout,
    index: s.index,
    view,
    width,
    height,
    dpr: 1,
    colors: DEFAULT_COLORS,
    states: null,
    selection: null,
    hover: null,
  };
  const { ctx, texts } = fakeCtx();
  drawFabric(ctx, frame);
  return { view, texts, lod: lodAt(s.layout, view.k) };
}

/** The tile groups of the layout, with the screen box each takes at `view`. */
function tileBoxes(s: ReturnType<typeof setup>, view: { x: number; y: number; k: number }) {
  return s.layout.tiles.map((t) => {
    const g = s.layout.groups[t];
    return {
      title: groupTitle(s.index, t),
      x: g.x * view.k + view.x,
      y: g.y * view.k + view.y,
      w: g.w * view.k,
      h: g.h * view.k,
    };
  });
}

/** The ink of a 12 px name: its caps are about 9 px tall, centred on y. */
function box(t: Drawn) {
  return { x0: t.x, x1: t.x + t.text.length * CHAR_PX, y0: t.y - 4.5, y1: t.y + 4.5 };
}

describe("cell names at the fit view of a mixed-size machine (hidden7k)", () => {
  const s = setup("hidden7k");

  it("is a cell-level view with ten cells and a lone leaf", () => {
    const { lod } = drawAt(s, 1100, 625);
    expect(lod).toBe("cell");
    expect(s.layout.tiles).toHaveLength(11);
  });

  it("names every cell, the small ones too", () => {
    const { texts } = drawAt(s, 1100, 625);
    for (let n = 1; n <= 10; n++) {
      expect(
        texts.map((t) => t.text),
        `cell ${n}`,
      ).toContain(`cell ${n}`);
    }
  });

  it("keeps each name inside its own tile", () => {
    const { view, texts } = drawAt(s, 1100, 625);
    for (const tile of tileBoxes(s, view)) {
      if (!tile.title.startsWith("cell")) continue;
      const label = texts.find((t) => t.text === tile.title)!;
      expect(label, tile.title).toBeDefined();
      const b = box(label);
      expect(b.x0, `${tile.title} left`).toBeGreaterThanOrEqual(tile.x);
      expect(b.x1, `${tile.title} right`).toBeLessThanOrEqual(tile.x + tile.w);
      expect(b.y0, `${tile.title} top`).toBeGreaterThanOrEqual(tile.y);
      expect(b.y1, `${tile.title} bottom`).toBeLessThanOrEqual(tile.y + tile.h);
    }
  });

  it("never lets two names overlap", () => {
    const { texts } = drawAt(s, 1100, 625);
    const names = texts.filter((t) => /^cell \d+$/.test(t.text));
    for (let a = 0; a < names.length; a++) {
      for (let b = a + 1; b < names.length; b++) {
        const p = box(names[a]);
        const q = box(names[b]);
        const apart = p.x1 <= q.x0 || q.x1 <= p.x0 || p.y1 <= q.y0 || q.y1 <= p.y0;
        expect(apart, `${names[a].text} and ${names[b].text}`).toBe(true);
      }
    }
  });

  it.each([
    [1100, 625],
    [690, 520],
    [350, 400],
  ])("at %i x %i a name is drawn exactly when its text fits the tile", (width, height) => {
    const { view, texts } = drawAt(s, width, height);
    for (const tile of tileBoxes(s, view)) {
      if (!tile.title.startsWith("cell")) continue;
      const fits = tile.title.length * CHAR_PX + 12 <= tile.w && tile.h >= 20;
      const drawn = texts.some((t) => t.text === tile.title);
      expect(drawn, `${tile.title} in a tile ${tile.w.toFixed(0)} px wide`).toBe(fits);
    }
  });
});
