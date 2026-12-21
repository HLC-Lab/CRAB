/**
 * Labels win over lines: the words on the map sit on an opaque plate in the colour under them, the
 * island uplink labels sit on their own island's bundle and never next to a neighbour, the top
 * switches are a band of labelled blocks, and kids of several kinds have a heading per block.
 * Checked on a recording 2D context (texts at 7 px a character) with the `physical7k` fixture.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Fabric } from "@/api/types";
import { DEFAULT_COLORS, drawFabric, type DrawFrame } from "@/lib/fabricDraw";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { layoutFabric } from "@/lib/fabricLayout";
import { layoutInputOf } from "@/lib/fabricMapCard";
import { cacheOf } from "@/lib/fabricMapHit";
import { fitRect, fitView } from "@/lib/fabricMapView";

const CHAR_PX = 7;

interface Text {
  text: string;
  x: number;
  y: number;
  align: string;
  order: number;
}
interface Plate {
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
  order: number;
}
interface Rec {
  texts: Text[];
  plates: Plate[];
  rounds: { x: number; y: number; w: number; h: number }[];
}

function fakeCtx(): { ctx: CanvasRenderingContext2D; rec: Rec } {
  const rec: Rec = { texts: [], plates: [], rounds: [] };
  const props: Record<string, unknown> = { textAlign: "left", fillStyle: "" };
  let order = 0;
  const ctx = new Proxy(props, {
    get(target, name: string) {
      if (name in target) return target[name];
      return (...args: unknown[]) => {
        order += 1;
        if (name === "fillText") {
          rec.texts.push({
            text: String(args[0]),
            x: Number(args[1]),
            y: Number(args[2]),
            align: String(target.textAlign),
            order,
          });
        } else if (name === "fillRect") {
          const [x, y, w, h] = args as number[];
          rec.plates.push({ x, y, w, h, color: String(target.fillStyle), order });
        } else if (name === "roundRect") {
          const [x, y, w, h] = args as number[];
          rec.rounds.push({ x, y, w, h });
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
  return { ctx, rec };
}

const url = new URL("./../fixtures/fabric/physical7k.json", import.meta.url);
const fabric = JSON.parse(readFileSync(fileURLToPath(url), "utf8")).fabric as Fabric;
const index = buildFabricIndex(fabric);
const layout = layoutFabric(layoutInputOf(fabric, index));

function draw(view: DrawFrame["view"], w = 1440, h = 900, hover: DrawFrame["hover"] = null): Rec {
  const { ctx, rec } = fakeCtx();
  drawFabric(ctx, {
    layout,
    index,
    view,
    width: w,
    height: h,
    dpr: 1,
    colors: DEFAULT_COLORS,
    states: null,
    selection: null,
    hover,
  });
  return rec;
}

const machine = fitView(layout.world, 1440, 900, 24, 40, 48);
const island = (() => {
  const g = layout.groups[index.groupIndexOf.get("spine04")!];
  return fitRect(g, 1440, 900, 40, 140);
})();
const leaves = (() => {
  const g = layout.groups[index.groupIndexOf.get("sw091")!];
  return { k: 9, x: 720 - (g.x + g.w / 2) * 9, y: 450 - (g.y + g.h / 2) * 9 };
})();

/** The words of the map that lines run behind. */
const WORDS = /^(leaf |sw\d|(CPU|GPU) island|other ·|core ·|\d+ × \d+ Gb\/s)/;

function plateOf(rec: Rec, t: Text): Plate | undefined {
  const w = t.text.length * CHAR_PX;
  const left = t.align === "center" ? t.x - w / 2 : t.align === "right" ? t.x - w : t.x;
  return rec.plates.find(
    (p) =>
      p.order < t.order &&
      p.x <= left + 0.5 &&
      p.x + p.w >= left + w - 0.5 &&
      p.y <= t.y - 5 &&
      p.y + p.h >= t.y + 5,
  );
}

describe.each([
  ["the machine", machine],
  ["an island", island],
  ["a leaf", leaves],
])("%s view", (_name, view) => {
  const rec = draw(view);

  it("puts every named label on a plate in the colour under it", () => {
    const words = rec.texts.filter((t) => WORDS.test(t.text));
    expect(words.length).toBeGreaterThan(0);
    for (const t of words) {
      const plate = plateOf(rec, t);
      expect(plate, t.text).toBeDefined();
      expect([DEFAULT_COLORS.bg, DEFAULT_COLORS.frame], t.text).toContain(plate!.color);
    }
  });
});

describe("the island uplink labels at machine zoom", () => {
  const k = machine.k;
  const cache = cacheOf(layout, index);
  const tilePx = layout.tiles.map((t) => {
    const g = layout.groups[t];
    return { id: g.id, x: g.x * k + machine.x, y: g.y * k + machine.y, w: g.w * k, h: g.h * k };
  });
  const UPLINK = /^\d+ × \d+ Gb\/s · /;
  const islands = layout.tiles.filter((t) => index.groups[t].level === 1);

  it("are not drawn at rest: a link has a label only when it is hovered or lit", () => {
    expect(draw(machine).texts.filter((t) => UPLINK.test(t.text))).toHaveLength(0);
  });

  it("say the hovered island's uplink, once, on a plate and clear of every island", () => {
    expect(islands.length).toBeGreaterThanOrEqual(10);
    for (const island of islands) {
      const hover = { kind: "cable", cable: cache.uplinkOf[island] } as const;
      const rec = draw(machine, 1440, 900, hover);
      const labels = rec.texts.filter((t) => UPLINK.test(t.text));
      expect(labels, index.groups[island].id).toHaveLength(1);
      const t = labels[0];
      const w = t.text.length * CHAR_PX;
      expect(plateOf(rec, t), t.text).toBeDefined();
      const box = { x: t.x - w / 2, y: t.y - 7, w, h: 14 };
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.w).toBeLessThanOrEqual(1440);
      const hits = tilePx.filter(
        (g) => box.x < g.x + g.w && g.x < box.x + box.w && box.y < g.y + g.h && g.y < box.y + box.h,
      );
      expect(
        hits.map((g) => g.id),
        `${t.text} at ${t.x}`,
      ).toEqual([]);
    }
  });
});

describe("the core band", () => {
  const rec = draw(machine);
  const texts = rec.texts.map((t) => t.text);

  it("says its facts and names each group of switches", () => {
    expect(texts.some((t) => t.startsWith("core · 45 switches in 5 groups"))).toBe(true);
    for (let i = 1; i <= 5; i += 1) expect(texts).toContain(`core group ${i} · 9 switches`);
  });

  it("draws five blocks in a row above the top bar", () => {
    const root = layout.groups[layout.roots[0]];
    const topPx = root.y * machine.k + machine.y;
    const blocks = rec.rounds.filter((r) => r.y > topPx && r.y < topPx + 60 && r.h > 20);
    expect(blocks.length).toBeGreaterThanOrEqual(5);
  });
});

describe("the block headings", () => {
  it("name the kinds the root's kids are sorted into", () => {
    const texts = draw(machine).texts.map((t) => t.text);
    expect(texts).toContain("GPU island · 7");
    expect(texts).toContain("CPU island · 3");
    expect(texts).toContain("other · 1");
  });
});
