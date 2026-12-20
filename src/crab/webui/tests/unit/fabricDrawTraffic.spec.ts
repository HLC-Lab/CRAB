/**
 * Traffic on the map, checked against a fake 2D context that records every stroke and fill with the
 * style and width it was made with: cables thicker and brighter with load, dashed where there is
 * no data, uplink stubs with an arrow where the parent is off screen, and node cables by NIC load.
 * Nothing here looks at pixels; the render check is done by eye.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Fabric } from "@/api/types";
import { DEFAULT_COLORS, drawFabric, type CableLoad, type DrawFrame } from "@/lib/fabricDraw";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { layoutFabric } from "@/lib/fabricLayout";
import { layoutInputOf } from "@/lib/fabricMapCard";
import type { View } from "@/lib/fabricMapView";

interface Mark {
  op: "stroke" | "fill";
  style: string;
  width: number;
  dash: number[];
  moves: number;
}

function fakeCtx() {
  const marks: Mark[] = [];
  let dash: number[] = [];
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
        if (name === "beginPath") moves = 0;
        else if (name === "moveTo") moves += 1;
        else if (name === "stroke" || name === "fill") {
          marks.push({
            op: name,
            style: String(name === "stroke" ? target.strokeStyle : target.fillStyle),
            width: Number(target.lineWidth),
            dash: [...dash],
            moves,
          });
        } else if (name === "setLineDash") dash = args[0] as number[];
        else if (name === "measureText") return { width: String(args[0]).length * 6 };
        return undefined;
      };
    },
    set(target, name: string, value) {
      target[name] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, marks };
}

const fabric = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("./../fixtures/fabric/cells23.json", import.meta.url)),
    "utf8",
  ),
).fabric as Fabric;
const index = buildFabricIndex(fabric);
const layout = layoutFabric(layoutInputOf(fabric, index));
const RAMP = DEFAULT_COLORS.ramp;
const uplinks = layout.cables.map((c, i) => (c.kind === "uplink" ? i : -1)).filter((i) => i >= 0);

function frame(view: View, cableLoad: CableLoad | null): DrawFrame {
  return {
    layout,
    index,
    view,
    width: 700,
    height: 450,
    dpr: 1,
    colors: DEFAULT_COLORS,
    states: null,
    selection: null,
    hover: null,
    cableLoad,
  };
}

/** A view of 700 x 450 px at scale k, centred on a group. */
function viewOn(id: string, k: number): View {
  const g = layout.groups[index.groupIndexOf.get(id) as number];
  return { k, x: 350 - (g.x + g.w / 2) * k, y: 225 - (g.y + g.h / 2) * k };
}

function load(value: number, dashed = 0): CableLoad {
  return {
    value: new Float32Array(layout.cables.length).fill(value),
    dashed: new Uint8Array(layout.cables.length).fill(dashed),
  };
}

describe("cable load at the whole-map level", () => {
  const view = { k: 2.4, x: 24, y: 24 };

  it("draws a busier cable in a brighter colour and a thicker line", () => {
    const l = load(0);
    l.value[uplinks[0]] = 0.1;
    l.value[uplinks[1]] = 0.99;
    const { ctx, marks } = fakeCtx();
    drawFabric(ctx, frame(view, l));
    const low = marks.find((m) => m.op === "stroke" && m.style === RAMP[0] && m.width > 0)!;
    const high = marks.find((m) => m.op === "stroke" && m.style === RAMP[RAMP.length - 1])!;
    expect(low).toBeDefined();
    expect(high).toBeDefined();
    expect(high.width).toBeGreaterThan(low.width * 2);
  });

  it("keeps a cable with data at zero visible: thin and solid, never hidden", () => {
    const { ctx, marks } = fakeCtx();
    drawFabric(ctx, frame(view, load(0)));
    const idle = marks.filter((m) => m.op === "stroke" && m.style === RAMP[0]);
    expect(idle.length).toBeGreaterThan(0);
    expect(idle.every((m) => m.dash.length === 0)).toBe(true);
  });

  it("dashes the cables with no data, in the plain cable colour", () => {
    const { ctx, marks } = fakeCtx();
    drawFabric(ctx, frame(view, load(0, 1)));
    const dashed = marks.filter((m) => m.op === "stroke" && m.dash.length > 0);
    expect(dashed.length).toBeGreaterThan(0);
    expect(marks.some((m) => m.op === "stroke" && RAMP.includes(m.style))).toBe(false);
  });

  it("draws plainly, with no ramp and no dash, when no load is given", () => {
    const { ctx, marks } = fakeCtx();
    drawFabric(ctx, frame(view, null));
    expect(marks.some((m) => RAMP.includes(m.style))).toBe(false);
    expect(marks.some((m) => m.dash.length > 0)).toBe(false);
  });
});

describe("uplink stubs at cell zoom", () => {
  it("cuts the far uplinks short and ends each in an arrow in the cable's colour", () => {
    const { ctx, marks } = fakeCtx();
    drawFabric(ctx, frame(viewOn("cell007", 5), load(1)));
    const top = RAMP[RAMP.length - 1];
    const arrows = marks.filter((m) => m.op === "fill" && m.style === top);
    expect(arrows.length).toBeGreaterThan(0);
    // Every arrow is a small triangle: one move each, three corners.
    expect(arrows.reduce((n, m) => n + m.moves, 0)).toBeGreaterThan(5);
  });

  it("draws no arrows when the whole map is on screen: nothing is far off", () => {
    const { ctx, marks } = fakeCtx();
    drawFabric(ctx, frame({ k: 2.4, x: 24, y: 24 }, load(1)));
    expect(marks.filter((m) => m.op === "fill" && RAMP.includes(m.style))).toHaveLength(0);
  });

  it("does not cut uplinks when there is no load: the plain map keeps its full rails", () => {
    const { ctx, marks } = fakeCtx();
    drawFabric(ctx, frame(viewOn("cell007", 5), null));
    expect(marks.some((m) => m.op === "fill" && m.style === RAMP[RAMP.length - 1])).toBe(false);
  });
});

describe("node cables at leaf zoom", () => {
  const leaf = layout.groups[index.groupIndexOf.get("sw0001") as number];
  const view: View = {
    k: 14,
    x: 350 - (leaf.x + leaf.w / 2) * 14,
    y: 225 - (leaf.y + leaf.h / 2) * 14,
  };

  function nodeLoad(known: number): CableLoad {
    const n = layout.nodeCount;
    return {
      ...load(0),
      node: new Float32Array(n).fill(1),
      nodeKnown: new Uint8Array(n).fill(known),
    };
  }

  it("draws a measured node's cable in the busy colour and an unmeasured one dashed", () => {
    const busy = fakeCtx();
    drawFabric(busy.ctx, frame(view, nodeLoad(1)));
    expect(
      busy.marks.some(
        (m) => m.op === "stroke" && m.style === RAMP[RAMP.length - 1] && m.moves >= 10,
      ),
    ).toBe(true);
    const none = fakeCtx();
    drawFabric(none.ctx, frame(view, nodeLoad(0)));
    // Ten nodes under the leaf, each one dashed cable.
    expect(none.marks.some((m) => m.op === "stroke" && m.dash.length > 0 && m.moves >= 10)).toBe(
      true,
    );
  });

  it("leaves node cables plain when the load has no node data (an estimate)", () => {
    const { ctx, marks } = fakeCtx();
    drawFabric(ctx, frame(view, load(0)));
    expect(marks.some((m) => m.op === "stroke" && m.style === DEFAULT_COLORS.cable)).toBe(true);
  });
});
