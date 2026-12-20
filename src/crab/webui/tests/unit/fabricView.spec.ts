/**
 * The fabric map's view maths and the text it shows: zoom around a point, fit, levels of detail,
 * the hover card contents, the group list's keys and the one-line summary. Expected values are
 * literals (counts of the real cells23 fixture, hand-worked arithmetic), not recomputed by the
 * code under test.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Fabric } from "@/api/types";
import { UNKNOWN_BUCKET, applyStates, buildFabricIndex } from "@/lib/fabricIndex";
import { layoutFabric, lodAt } from "@/lib/fabricLayout";
import {
  describeTarget,
  groupListKey,
  groupRows,
  layoutInputOf,
  mapSummary,
  stateName,
} from "@/lib/fabricMapCard";
import {
  easeInOut,
  fitRect,
  fitView,
  lerpView,
  toWorld,
  zoomAt,
  zoomLimits,
  type View,
} from "@/lib/fabricMapView";
import { hitCable } from "@/lib/fabricMapHit";
import { expandHostlist } from "@/lib/hostlist";
import { NodeSelection } from "@/lib/selection";

function read(name: string): { fabric: Fabric; states: Record<string, string> } {
  const dir = "./../fixtures/fabric/";
  const fabric = JSON.parse(
    readFileSync(fileURLToPath(new URL(`${dir}${name}.json`, import.meta.url)), "utf8"),
  ).fabric as Fabric;
  const states = JSON.parse(
    readFileSync(fileURLToPath(new URL(`${dir}${name}.state.json`, import.meta.url)), "utf8"),
  ).states as Record<string, string>;
  return { fabric, states };
}

const cells = read("cells23");
const index = buildFabricIndex(cells.fabric);
const layout = layoutFabric(layoutInputOf(cells.fabric, index));
const applied = applyStates(index, cells.states);

describe("zoomAt and fitView", () => {
  const limits = zoomLimits(layout, 1200, 800);

  it("keeps the world point under the pointer where it was", () => {
    const view: View = { x: 37, y: -12, k: 2 };
    const before = toWorld(view, 400, 300);
    const after = zoomAt(view, 400, 300, 1.7, limits);
    expect(after.k).toBeCloseTo(3.4, 9);
    const again = toWorld(after, 400, 300);
    expect(again.x).toBeCloseTo(before.x, 6);
    expect(again.y).toBeCloseTo(before.y, 6);
  });

  it("stops at the zoom limits, and still keeps the pointer's point", () => {
    const view = fitView(layout.world, 1200, 800);
    const out = zoomAt(view, 100, 100, 1e-9, limits);
    expect(out.k).toBeCloseTo(limits.min, 9);
    const into = zoomAt(view, 100, 100, 1e9, limits);
    expect(into.k).toBeCloseTo(limits.max, 9);
    const w0 = toWorld(view, 100, 100);
    const w1 = toWorld(into, 100, 100);
    expect(w1.x).toBeCloseTo(w0.x, 6);
    expect(w1.y).toBeCloseTo(w0.y, 6);
  });

  it("fit puts a 100 x 50 world inside 1000 x 800 with a 20 px margin, centred", () => {
    const view = fitView({ w: 100, h: 50 }, 1000, 800, 20);
    // The width limits: (1000 - 40) / 100 = 9.6 pixels per unit.
    expect(view.k).toBeCloseTo(9.6, 9);
    expect(view.x).toBeCloseTo(20, 9);
    expect(view.y).toBeCloseTo((800 - 50 * 9.6) / 2, 9);
    expect(view.x + 100 * view.k).toBeLessThanOrEqual(980 + 1e-9);
    expect(view.y).toBeGreaterThanOrEqual(20);
    expect(view.y + 50 * view.k).toBeLessThanOrEqual(780);
  });

  it("fit can keep more room above the world than at the sides, for a control in the corner", () => {
    // Width limits: (1000 - 40) / 100 = 9.6; the 60 px at the top shift the world down.
    const wide = fitView({ w: 100, h: 50 }, 1000, 800, 20, Infinity, 60);
    expect(wide.k).toBeCloseTo(9.6, 9);
    expect(wide.y).toBeCloseTo(60 + (720 - 50 * 9.6) / 2, 9);
    // Height limits: 400 - 20 - 60 = 320 pixels for 100 units, exactly.
    const tall = fitView({ w: 100, h: 100 }, 1000, 400, 20, Infinity, 60);
    expect(tall.k).toBeCloseTo(3.2, 9);
    expect(tall.y).toBeCloseTo(60, 9);
    expect(tall.y + 100 * tall.k).toBeCloseTo(400 - 20, 9);
    // With no top given it is the margin, as before.
    expect(fitView({ w: 100, h: 50 }, 1000, 800, 20)).toEqual(
      fitView({ w: 100, h: 50 }, 1000, 800, 20, Infinity, 20),
    );
  });

  it("fit never goes beyond a maximum scale for a rect", () => {
    const view = fitRect({ x: 5, y: 5, w: 2, h: 1 }, 1000, 800, 20, 40);
    expect(view.k).toBe(40);
    // The rect's centre is the viewport's centre.
    expect(view.x + 6 * view.k).toBeCloseTo(500, 9);
    expect(view.y + 5.5 * view.k).toBeCloseTo(400, 9);
  });

  it("picks the level from the scale: a small viewport shows tiles, a large one cells, a leaf fills the screen with nodes", () => {
    // The world is 272 x 192 units: 320 x 240 pixels fit it at 1 pixel per unit.
    const whole = fitView(layout.world, 320, 240);
    expect(whole.k).toBeCloseTo(1, 2);
    expect(lodAt(layout, whole.k)).toBe("machine");
    const leaf = layout.groups.find((g) => g.leaf)!;
    const near = fitRect(leaf, 1200, 800, 24, limits.max);
    expect(lodAt(layout, near.k)).toBe("leaf");
    const mid = fitView(layout.world, 1200, 800);
    expect(lodAt(layout, mid.k)).toBe("cell");
  });

  it("interpolates between views: the scale geometrically, the centre in a straight line", () => {
    const a: View = { x: 0, y: 0, k: 1 };
    const b: View = { x: -300, y: -200, k: 16 };
    const start = lerpView(a, b, 0, 1000, 800);
    const end = lerpView(a, b, 1, 1000, 800);
    const mid = lerpView(a, b, 0.5, 1000, 800);
    expect(start.k).toBeCloseTo(1, 9);
    expect(start.x).toBeCloseTo(0, 9);
    expect(start.y).toBeCloseTo(0, 9);
    expect(end.k).toBeCloseTo(16, 9);
    expect(end.x).toBeCloseTo(-300, 6);
    expect(end.y).toBeCloseTo(-200, 6);
    expect(mid.k).toBeCloseTo(4, 9);
    expect(easeInOut(0)).toBe(0);
    expect(easeInOut(1)).toBe(1);
    expect(easeInOut(0.5)).toBeCloseTo(0.5, 9);
  });
});

describe("what the map says in words", () => {
  it("summarises the real cells23 fabric, with its idle count", () => {
    // Counted from the hostlist itself, not from the index under test.
    const idleTotal = expandHostlist(cells.states.idle).length;
    expect(idleTotal).toBeGreaterThan(0);
    expect(mapSummary(index, layout, applied)).toBe(
      `23 cells, 396 leaves, 4248 nodes, ${idleTotal} idle`,
    );
    expect(mapSummary(index, layout, null)).toBe("23 cells, 396 leaves, 4248 nodes");
  });

  it("describes a leaf: ports to nodes, uplink, state counts and the hostlist", () => {
    const g = index.groupIndexOf.get("sw0001")!;
    const card = describeTarget(index, layout, applied, null, { kind: "leaf", group: g });
    expect(card.title).toBe("leaf 1.1");
    expect(card.titleId).toBe("sw0001");
    expect(card.subtitle).toBe("leaf switch");
    const ports = card.rows.find((r) => r.label === "ports to nodes")!;
    expect(ports.value).toBe("10");
    const uplink = card.rows.find((r) => r.label === "uplink")!;
    expect(uplink.value).toBe("1 → cell 1");
    const counted = card.rows.filter((r) => r.swatch !== undefined);
    expect(counted.reduce((sum, r) => sum + Number(r.value), 0)).toBe(10);
    expect(card.hosts).toBe("node[0001-0010]");
  });

  it("describes a node with its profile and where it sits", () => {
    const node = index.indexOf.get("node0001")!;
    const selection = new NodeSelection(index.hosts.length);
    selection.add([node]);
    const card = describeTarget(index, layout, applied, selection, { kind: "node", node });
    expect(card.title).toBe("node0001");
    expect(card.rows.find((r) => r.label === "profile")!.value).toBe("4 × a100, 32 cpu, 500 GB");
    const leafRow = card.rows.find((r) => r.label === "leaf")!;
    expect(leafRow.value).toBe("leaf 1.1");
    expect(leafRow.muted).toBe("sw0001");
    expect(card.rows.find((r) => r.label === "in")!.value).toBe("cell 1, top");
    expect(card.rows.find((r) => r.label === "selected")!.value).toBe("yes");
  });

  it("describes a cell: leaves, nodes and state counts that add up to its size", () => {
    const g = index.groupIndexOf.get("cell001")!;
    const card = describeTarget(index, layout, applied, null, { kind: "group", group: g });
    expect(card.rows.find((r) => r.label === "leaves")!.value).toBe("18");
    expect(card.rows.find((r) => r.label === "nodes")!.value).toBe("180");
    const counted = card.rows.filter((r) => r.swatch !== undefined);
    expect(counted.reduce((sum, r) => sum + Number(r.value), 0)).toBe(180);
  });

  it("finds a cable near a point and describes it", () => {
    const g = index.groupIndexOf.get("sw0001")!;
    const cable = layout.cables.findIndex((c) => c.kind === "uplink" && c.from === "sw0001");
    expect(cable).toBeGreaterThanOrEqual(0);
    const c = layout.cables[cable];
    const found = hitCable(layout, index, c.x1, c.y1 - 0.2, 0.5, "cell");
    expect(found).toBe(cable);
    const card = describeTarget(index, layout, applied, null, { kind: "cable", cable });
    expect(card.title).toBe("uplink");
    // Named as the list names them; the raw switch ids stay in the cable.
    expect(card.rows.find((r) => r.label === "from")!.value).toBe("leaf 1.1");
    expect(card.rows.find((r) => r.label === "to")!.value).toBe("cell 1");
    expect(g).toBeGreaterThanOrEqual(0);
    // Far from every cable: none. At machine level the leaf uplinks are not drawn, so not found.
    expect(hitCable(layout, index, c.x1, c.y1 - 0.2, 0.5, "machine")).toBe(-1);
  });
});

describe("the group list", () => {
  it("starts with the roots and one level below, and opens or closes on the arrow keys", () => {
    const expanded = new Set<number>([index.roots[0]]);
    const rows = groupRows(index, expanded);
    // The top group, then its 23 cells.
    expect(rows).toHaveLength(24);
    expect(rows[0]).toMatchObject({ group: index.roots[0], depth: 0, expandable: true });
    expect(rows[1]).toMatchObject({ depth: 1, expandable: true, expanded: false });
    const cell = rows[1].group;
    const right = groupListKey(rows, 1, "ArrowRight");
    expect(right).toEqual({ expand: cell });
    expanded.add(cell);
    const withLeaves = groupRows(index, expanded);
    expect(withLeaves).toHaveLength(24 + 18);
    expect(groupListKey(withLeaves, 1, "ArrowRight")).toEqual({ focus: 2 });
    expect(groupListKey(withLeaves, 2, "ArrowLeft")).toEqual({ focus: 1 });
    expect(groupListKey(withLeaves, 1, "ArrowLeft")).toEqual({ collapse: cell });
    expect(groupListKey(withLeaves, 1, "ArrowDown")).toEqual({ focus: 2 });
    expect(groupListKey(withLeaves, 0, "ArrowUp")).toEqual({ focus: 0 });
    expect(groupListKey(withLeaves, 1, " ")).toEqual({ toggle: cell });
    expect(groupListKey(withLeaves, 1, "Enter")).toEqual({ zoom: cell });
    expect(groupListKey(withLeaves, 1, "End")).toEqual({ focus: withLeaves.length - 1 });
    expect(groupListKey(withLeaves, 1, "x")).toEqual({});
  });
});

describe("what the map says in words when node states are partial", () => {
  const hidden = read("hidden7k");
  const hiddenIndex = buildFabricIndex(hidden.fabric);
  const hiddenLayout = layoutFabric(layoutInputOf(hidden.fabric, hiddenIndex));
  const hiddenStates = applyStates(hiddenIndex, hidden.states);

  it("names the unknown nodes and claims no idle count", () => {
    expect(stateName(UNKNOWN_BUCKET)).toBe("unknown");
    const text = mapSummary(hiddenIndex, hiddenLayout, hiddenStates, true);
    expect(text).toContain("7612 nodes");
    expect(text).toContain("7610 unknown");
    expect(text).not.toContain("idle");
  });

  it("a complete answer keeps the idle count", () => {
    expect(mapSummary(index, layout, applied)).toContain(" idle");
    expect(mapSummary(index, layout, applied)).not.toContain("unknown");
  });
});

describe("the hover card's names", () => {
  it("a cell says cell 7, the raw id beside it and no level1", () => {
    const g = index.groupIndexOf.get("cell007")!;
    const card = describeTarget(index, layout, applied, null, { kind: "group", group: g });
    expect(card.title).toBe("cell 7");
    expect(card.titleId).toBe("cell007");
    expect(card.subtitle).toBe("cell, 180 nodes");
    expect(card.rows.find((r) => r.label === "in")!.value).toBe("top");
  });

  it("the root has no label: its own id is the title and nothing repeats it", () => {
    const g = index.roots[0];
    const card = describeTarget(index, layout, applied, null, { kind: "group", group: g });
    expect(card.title).toBe(index.groups[g].id);
    expect(card.titleId).toBe("");
  });
});
