/**
 * The links on the canvas of a documented machine (`physical7k`), checked on a recording 2D context:
 * a link is judged by its own line against the view, the islands are wired to every core group,
 * a selection lights the links up to the core and dims the rest, a hover previews them, and no link
 * carries a label unless it is hovered or lit.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Fabric } from "@/api/types";
import { DEFAULT_COLORS, drawFabric, type DrawFrame } from "@/lib/fabricDraw";
import { coreLinkText, coreWiring } from "@/lib/fabricCoreWiring";
import { DIM_ALPHA } from "@/lib/fabricDrawCore";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { layoutFabric } from "@/lib/fabricLayout";
import { layoutInputOf } from "@/lib/fabricMapCard";
import { cacheOf, type HoverTarget } from "@/lib/fabricMapHit";
import { fitView } from "@/lib/fabricMapView";
import { kindOfGroup, nodeLinksText, switchRow, upLinksText } from "@/lib/fabricPhysical";
import { NodeSelection } from "@/lib/selection";
import { recordingCtx } from "./frameHelpers";

const url = new URL("./../fixtures/fabric/physical7k.json", import.meta.url);
const fabric = JSON.parse(readFileSync(fileURLToPath(url), "utf8")).fabric as Fabric;
const index = buildFabricIndex(fabric);
const layout = layoutFabric(layoutInputOf(fabric, index));
const cache = cacheOf(layout, index);
const group = (id: string) => index.groupIndexOf.get(id) as number;
const colors = DEFAULT_COLORS;

type View = DrawFrame["view"];

function draw(view: View, extra: Partial<DrawFrame> = {}, width = 1440, height = 900) {
  const { ctx, rec } = recordingCtx();
  drawFabric(ctx, {
    layout,
    index,
    view,
    width,
    height,
    dpr: 1,
    colors,
    states: null,
    selection: null,
    hover: null,
    ...extra,
  });
  return rec;
}

const fit = fitView(layout.world, 1440, 900, 24, 40, 48);
/** A view of `k` pixels per unit with the world point (wx, wy) at the pixel (px, py). */
const viewOn = (k: number, wx: number, wy: number, px: number, py: number): View => ({
  k,
  x: px - wx * k,
  y: py - wy * k,
});

const WIRING_ALPHA = 0.42;
const wiringSegments = (rec: ReturnType<typeof draw>) =>
  rec.segments.filter((s) => s.style === colors.uplink && s.alpha === WIRING_ALPHA);

function selectionOf(...ranges: [number, number][]): NodeSelection {
  const selection = new NodeSelection(index.hosts.length);
  for (const [a, b] of ranges) selection.addRange(a, b);
  return selection;
}

describe("a link is judged by its line, not by its ends", () => {
  it("draws a leaf's bundle whose leaf is below the screen", () => {
    const island = group("spine04");
    const row = switchRow(layout, index, island)!;
    const leaf = layout.groups[index.groups[island].children[0]];
    const k = 8;
    // A strip of 40 px: the row of spines at its top, the leaves below the bottom edge.
    const view = viewOn(k, row.x + row.w / 2, row.y, 300, 12);
    expect(leaf.y * k + view.y).toBeGreaterThan(40);
    const rec = draw(view, {}, 600, 40);
    // Each leaf's bundle ends at the bottom of the row of spines, which is in the strip.
    const rowBottom = (row.y + row.h) * k + view.y;
    const bundles = rec.segments.filter(
      (s) => s.style === colors.uplink && s.alpha === 1 && Math.abs(s.y2 - rowBottom) < 0.01,
    );
    expect(bundles.length).toBeGreaterThanOrEqual(index.groups[island].children.length);
    // The leaf is below the strip, so the line's far end is out of view.
    expect(bundles.every((b) => b.y1 > 40)).toBe(true);
  });

  it("draws an island's link to a core group with both of its ends off screen", () => {
    const l = coreWiring(layout, index)[2];
    const k = 3;
    const view = viewOn(k, (l.x1 + l.x2) / 2, (l.y1 + l.y2) / 2, 20, 20);
    // The window is 40 px square around the middle of the line: neither end is in it.
    const ends = [l.x1, l.x2].map((x, i) => [x * k + view.x, [l.y1, l.y2][i] * k + view.y]);
    for (const [x, y] of ends) expect(x < 0 || x > 40 || y < 0 || y > 40).toBe(true);
    const crossing = wiringSegments(draw(view, {}, 40, 40)).filter(
      (s) =>
        Math.abs(s.x1 - ends[0][0]) < 0.01 &&
        Math.abs(s.y1 - ends[0][1]) < 0.01 &&
        Math.abs(s.x2 - ends[1][0]) < 0.01 &&
        Math.abs(s.y2 - ends[1][1]) < 0.01,
    );
    expect(crossing).toHaveLength(1);
  });
});

describe("the wiring from the islands to the core", () => {
  const links = coreWiring(layout, index);

  it("draws one line per island per core group", () => {
    const rec = draw(fit);
    expect(wiringSegments(rec)).toHaveLength(links.length);
    expect(links).toHaveLength(50);
  });

  it("draws each line from the island to its core group", () => {
    const rec = draw(fit);
    const segments = wiringSegments(rec);
    for (const l of links) {
      const x1 = l.x1 * fit.k + fit.x;
      const y1 = l.y1 * fit.k + fit.y;
      const x2 = l.x2 * fit.k + fit.x;
      const y2 = l.y2 * fit.k + fit.y;
      const hit = segments.some(
        (s) =>
          Math.abs(s.x1 - x1) < 0.01 &&
          Math.abs(s.y1 - y1) < 0.01 &&
          Math.abs(s.x2 - x2) < 0.01 &&
          Math.abs(s.y2 - y2) < 0.01,
      );
      expect(hit, `${l.island}/${l.block}`).toBe(true);
    }
  });

  it("does not draw wiring for a fabric that documents no network", () => {
    const plain = JSON.parse(
      readFileSync(
        fileURLToPath(new URL("./../fixtures/fabric/cells23.json", import.meta.url)),
        "utf8",
      ),
    ).fabric as Fabric;
    const plainIndex = buildFabricIndex(plain);
    const plainLayout = layoutFabric(layoutInputOf(plain, plainIndex));
    const { ctx, rec } = recordingCtx();
    drawFabric(ctx, {
      layout: plainLayout,
      index: plainIndex,
      view: fitView(plainLayout.world, 1440, 900),
      width: 1440,
      height: 900,
      dpr: 1,
      colors,
      states: null,
      selection: null,
      hover: null,
    });
    expect(wiringSegments(rec)).toHaveLength(0);
  });
});

describe("a selection lights the links up to the core", () => {
  const island = group("spine04");
  const [a, b] = index.groups[island].ranges[0];
  const lit = (rec: ReturnType<typeof draw>) =>
    rec.segments.filter((s) => s.style === colors.select && s.alpha === 1);

  it("lights an island's wiring and its leaves' fans, in the selection colour", () => {
    const rec = draw(fit, { selection: selectionOf([a, b]) });
    const wiring = coreWiring(layout, index).filter((l) => l.island === island);
    expect(wiring).toHaveLength(5);
    for (const l of wiring) {
      const x1 = l.x1 * fit.k + fit.x;
      const y2 = l.y2 * fit.k + fit.y;
      expect(
        lit(rec).some((s) => Math.abs(s.x1 - x1) < 0.01 && Math.abs(s.y2 - y2) < 0.01),
        `core group ${l.block}`,
      ).toBe(true);
    }
    // 5 core links and one bundle per leaf (at least: the fan lines come on top). The island's own
    // cable is not lit: its straight bundles are its way up (see the next test).
    expect(lit(rec).length).toBeGreaterThanOrEqual(5 + index.groups[island].children.length);
  });

  it("dims the links it does not light, and lights none of them", () => {
    const rec = draw(fit, { selection: selectionOf([a, b]) });
    const dimmed = rec.segments.filter((s) => s.alpha > 0 && s.alpha <= DIM_ALPHA);
    expect(dimmed.length).toBeGreaterThan(100);
    // At rest the wiring is faint; with a selection only the lit island's links keep colour.
    expect(wiringSegments(rec)).toHaveLength(0);
  });

  it("draws every link as before when nothing is selected", () => {
    const rec = draw(fit, { selection: selectionOf() });
    expect(rec.segments.some((s) => s.alpha === DIM_ALPHA)).toBe(false);
    expect(lit(rec)).toHaveLength(0);
  });

  it("lights the island's straight bundles to each core group, not the L its cable takes round the CPU islands", () => {
    const rec = draw(fit, { selection: selectionOf([a, b]) });
    const rail = layout.cables[cache.uplinkOf[island]];
    // The cable of a GPU island runs up the left margin of the map: a vertical line at its far left.
    const left = rail.via!.reduce((m, v, i) => (i % 2 === 0 ? Math.min(m, v) : m), Infinity);
    const px = left * fit.k + fit.x;
    const onRail = (s: { x1: number; x2: number }) =>
      Math.abs(s.x1 - px) < 1.5 && Math.abs(s.x2 - px) < 1.5;
    expect(rec.segments.some((s) => onRail(s) && s.style === colors.select)).toBe(false);
    // The old line stays where it was, dimmed with the other links the selection does not light.
    expect(rec.segments.some((s) => onRail(s) && s.alpha <= DIM_ALPHA)).toBe(true);
    // The straight bundles to each core group are lit.
    const wiring = coreWiring(layout, index).filter((l) => l.island === island);
    for (const l of wiring) {
      expect(
        lit(rec).some(
          (s) =>
            Math.abs(s.x1 - (l.x1 * fit.k + fit.x)) < 0.01 &&
            Math.abs(s.x2 - (l.x2 * fit.k + fit.x)) < 0.01 &&
            Math.abs(s.y2 - (l.y2 * fit.k + fit.y)) < 0.01,
        ),
        `core group ${l.block}`,
      ).toBe(true);
    }
  });

  it("does the same close to the island, where its cable is on screen too", () => {
    const g = layout.groups[island];
    const view = viewOn(4, g.x + g.w / 2, g.y + g.h / 2, 720, 450);
    const rec = draw(view, { selection: selectionOf([a, b]) });
    const rail = layout.cables[cache.uplinkOf[island]];
    const left = rail.via!.reduce((m, v, i) => (i % 2 === 0 ? Math.min(m, v) : m), Infinity);
    const px = left * view.k + view.x;
    const onRail = (s: { x1: number; x2: number }) =>
      Math.abs(s.x1 - px) < 1.5 && Math.abs(s.x2 - px) < 1.5;
    expect(lit(rec).some(onRail)).toBe(false);
    expect(lit(rec).length).toBeGreaterThan(0);
  });

  it("lights one node's cable and its leaf's bundle", () => {
    const node = index.indexOf.get("node6481") as number;
    const leaf = layout.groups[index.leafOf[node]];
    const k = 14;
    const view = viewOn(k, leaf.x + leaf.w / 2, leaf.y + leaf.h / 2, 720, 450);
    const rec = draw(view, { selection: selectionOf([node, node + 1]) });
    const port = layout.portX[node] * k + view.x;
    const cable = lit(rec).filter((s) => Math.abs(s.x1 - port) < 4 && s.x1 === s.x2);
    expect(cable.length).toBeGreaterThanOrEqual(1);
  });
});

describe("a hover previews the links", () => {
  it("lights a hovered leaf's way up lightly and dims nothing", () => {
    const leaf = group("sw091");
    const rec = draw(fit, { hover: { kind: "leaf", group: leaf } });
    const preview = rec.segments.filter((s) => s.style === colors.hover && s.alpha < 1);
    expect(preview.length).toBeGreaterThan(0);
    expect(rec.segments.some((s) => s.alpha === DIM_ALPHA)).toBe(false);
  });
});

describe("words on the links", () => {
  const islandUp = cache.uplinkOf[group("spine01")];
  const islandText = (() => {
    const kind = kindOfGroup(index, group("spine01"))!;
    return `${upLinksText(kind.up_links!)} · 3:2`;
  })();
  const leaf = group("sw091");
  const leafView = viewOn(10, layout.groups[leaf].x + 7, layout.groups[leaf].y + 4, 720, 450);
  const nodeText = nodeLinksText(kindOfGroup(index, leaf)!.node_links!);
  const views: [string, View][] = [
    ["the machine", fitView(layout.world, 500, 320, 24, 40, 48)],
    ["the cell level", fit],
    ["a leaf", leafView],
  ];

  it.each(views)("says nothing on any link at rest: %s", (_name, view) => {
    const w = view === views[0][1] ? 500 : 1440;
    const h = view === views[0][1] ? 320 : 900;
    const texts = draw(view, {}, w, h).texts.map((t) => t.text);
    expect(texts).not.toContain(islandText);
    expect(texts).not.toContain(nodeText);
    expect(texts.filter((t) => / to core group \d$/.test(t))).toHaveLength(0);
  });

  it("names the hovered island uplink, and only that one", () => {
    const hover: HoverTarget = { kind: "cable", cable: islandUp };
    const texts = draw(fit, { hover }).texts.map((t) => t.text);
    expect(texts.filter((t) => t === islandText)).toHaveLength(1);
    expect(texts.filter((t) => /^\d+ × \d+ Gb\/s · \d:\d$/.test(t))).toHaveLength(1);
  });

  it("names the hovered island uplink on the part of it that is in view, zoomed on a leaf", () => {
    // The long rail of this cable runs along the top of the machine, far above the leaf: the
    // label goes on the stretch that is on screen, not on the longest one.
    const island = group("spine04");
    const first = layout.groups[index.groups[island].children[0]];
    const view = viewOn(18, first.x + first.w / 2, first.y + first.h / 2, 700, 400);
    const hover: HoverTarget = { kind: "cable", cable: cache.uplinkOf[island] };
    const texts = draw(view, { hover }, 1100, 625).texts.map((t) => t.text);
    expect(texts.filter((t) => /^\d+ × \d+ Gb\/s · \d:\d$/.test(t))).toHaveLength(1);
  });

  it("names the hovered link to a core group", () => {
    const links = coreWiring(layout, index);
    const at = links.findIndex((l) => l.island === group("spine05") && l.block === 2);
    const texts = draw(fit, { hover: { kind: "bundle", link: at } }).texts.map((t) => t.text);
    expect(texts).toContain(coreLinkText(links[at]));
    expect(texts.filter((t) => / to core group \d$/.test(t))).toHaveLength(1);
  });

  it("names the hovered node's links", () => {
    const node = index.indexOf.get("node6481") as number;
    const texts = draw(leafView, { hover: { kind: "node", node } }).texts.map((t) => t.text);
    expect(texts.filter((t) => t === nodeText)).toHaveLength(1);
  });

  it("names the uplinks a selection lights", () => {
    const [a, b] = index.groups[group("spine01")].ranges[0];
    const texts = draw(fit, { selection: selectionOf([a, b]) }).texts.map((t) => t.text);
    expect(texts).toContain(islandText);
  });

  it("keeps the island and leaf headings", () => {
    const texts = draw(fit).texts.map((t) => t.text);
    expect(texts).toContain("CPU island 1 · 18 spines · 3:2 to core");
  });
});
