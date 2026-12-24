/**
 * The painter's boxes, wires and letters: face parts land on their tile, wires turn round, numbers
 * keep their width, and a long string is cut.
 */
import { describe, expect, it } from "vitest";
import { layoutStage } from "@/lib/stage/layout";
import { dropLines } from "@/lib/stage/gl/bundles";
import { parseColor } from "@/lib/stage/gl/color";
import { KIND, SLOT, WIRE } from "@/lib/stage/gl/shaders";
import {
  addParts,
  BOX_FLOATS,
  Boxes,
  mapBoxes,
  Records,
  addWire,
  WIRE_FLOATS,
  type FaceSink,
} from "@/lib/stage/gl/shapes";
import { cutText, makeMetrics, movingSize, snapSize } from "@/lib/stage/gl/text";
import type { FacePart } from "@/lib/stage/types";
import { fixtureFabric, sceneOf } from "./sceneHelpers";

const sink = (): FaceSink => ({ boxes: new Boxes(), wires: new Records(WIRE_FLOATS), texts: [] });
const tile = { x: 100, y: 50, w: 20, h: 10 };
const parts: FacePart[] = [
  { type: "box", id: "a", x: 0.1, y: 0.2, w: 0.5, h: 0.5, fill: "state", line: null, r: 0.1 },
  { type: "wire", id: "b", points: [0, 0, 1, 0], tone: "pcie", w: 0.05, dashed: true },
  {
    type: "text",
    id: "c",
    text: "node0001",
    x: 0.5,
    y: 0.5,
    size: 0.2,
    align: "center",
    tone: "text",
    font: "mono",
    strong: true,
    max: 0.9,
  },
];

describe("boxes of the map", () => {
  it("make one box a node and a switch, and grow past their first room", () => {
    const scene = sceneOf(fixtureFabric("physical7k"));
    const boxes = mapBoxes(scene, layoutStage(scene, 2.4));
    expect(boxes.nodes.n).toBe(scene.nodes.n);
    expect(boxes.switches.n).toBe(scene.switches.n);
    expect(boxes.nodes.view().length).toBe(scene.nodes.n * BOX_FLOATS);
    const { local, core, drops } = boxes.ports;
    expect(local.n + core.n).toBe(scene.cables.n * 2);
    // One mark a cable: a node with several has them side by side.
    const marked = dropLines(scene, layoutStage(scene, 2.4)).port.filter((w) => w > 0);
    expect(drops.n).toBe(marked.length);
    expect(drops.n).toBeGreaterThanOrEqual(scene.nodeCables.n);
  });
});

describe("parts of a face", () => {
  it("land on their tile in world units", () => {
    const to = sink();
    addParts(to, parts, tile, 7, 1, null);
    const [x, y, w, h, r, fill, line, alpha, kind, index] = to.boxes.view();
    expect([x, y, w, h, r]).toEqual([102, 52, 10, 5, 1]);
    expect([fill, line, alpha, kind, index]).toEqual([SLOT.node, SLOT.none, 1, KIND.part, 7]);
    expect(to.wires.n).toBe(1);
    expect(Array.from(to.wires.view().slice(0, 4))).toEqual([100, 50, 120, 50]);
    expect(to.texts[0]).toMatchObject({ x: 110, y: 55, size: 2, max: 18, node: 7 });
  });

  it("step back when another part is pointed at", () => {
    const to = sink();
    addParts(to, parts, tile, 7, 1, new Set(["a"]));
    expect(to.boxes.data[7]).toBe(1);
    expect(to.wires.data[7]).toBeCloseTo(0.3);
    expect(to.texts[0].alpha).toBeCloseTo(0.3);
  });

  it("turn a wire's corners into quarter circles the straight pieces stop at", () => {
    const wires = new Records(WIRE_FLOATS);
    const style = { width: 1, tone: SLOT.net, flags: 0, alpha: 1, node: 3 };
    addWire(wires, [0, 0, 10, 0, 10, 10], 2, style);
    const record = (i: number) =>
      Array.from(wires.data.slice(i * WIRE_FLOATS, i * WIRE_FLOATS + 14));
    expect(wires.n).toBe(3);
    // The first straight piece: its own end on a box, cut by the radius at the corner.
    expect(record(0).slice(0, 4)).toEqual([0, 0, 10, 0]);
    expect([record(0)[6], record(0)[10], record(0)[11]]).toEqual([WIRE.end0, 0, 2]);
    // The arc: the corner, the point before it, the point after; it starts 8 along the wire.
    expect([record(1)[6], record(1)[9]]).toEqual([WIRE.arc, 8]);
    expect([...record(1).slice(0, 4), ...record(1).slice(12)]).toEqual([10, 0, 0, 0, 10, 10]);
    expect([record(2)[6], record(2)[10]]).toEqual([WIRE.end1, 2]);
    expect(record(2)[9]).toBeCloseTo(8 + Math.PI);
  });

  it("round every corner of a closed wire, and join a corner it cannot round with caps", () => {
    const wires = new Records(WIRE_FLOATS);
    const style = { width: 1, tone: SLOT.pcie, flags: WIRE.dashed, alpha: 1, node: 0 };
    addWire(wires, [0, 0, 10, 0, 10, 10, 0, 10, 0, 0], 2, style);
    const flags = () => Array.from({ length: wires.n }, (_, i) => wires.data[i * WIRE_FLOATS + 6]);
    expect(wires.n).toBe(8);
    expect(flags().filter((f) => f & WIRE.arc)).toHaveLength(4);
    expect(flags().filter((f) => f & (WIRE.end0 | WIRE.end1))).toHaveLength(0);
    wires.n = 0;
    addWire(wires, [0, 0, 10, 0, 20, 5], 2, style);
    expect(flags()).toEqual([
      WIRE.dashed | WIRE.end0 | WIRE.round1,
      WIRE.dashed | WIRE.round0 | WIRE.end1,
    ]);
  });

  it("draw a wire that leaves by the left edge as the node's cable line there", () => {
    const to = sink();
    const exit: FacePart = {
      type: "wire",
      id: "w",
      points: [0.5, 0.2, 0.5, 0.6, 0, 0.6],
      tone: "net",
      w: 0.1,
      dashed: false,
    };
    const asked: number[] = [];
    addParts(to, [exit], tile, 7, 1, null, (v) => (asked.push(v), { line: 41, v: 0.5 }));
    expect(asked).toEqual([0.6]);
    const d = to.wires.data;
    expect([d[5], d[6] & WIRE.cable]).toEqual([41, WIRE.cable]);
    // Its last run sits on the line's height, down to the tile's edge.
    const run = (to.wires.n - 1) * WIRE_FLOATS;
    expect(Array.from(d.slice(run, run + 4))).toEqual([110, 55, 100, 55]);
    to.wires.n = 0;
    addParts(to, [exit], tile, 7, 1, null, () => null);
    expect([to.wires.data[5], to.wires.data[6] & WIRE.cable]).toEqual([SLOT.net, 0]);
  });
});

describe("letters", () => {
  // Ten units a letter, a "1" narrower, "AV" drawn closer together.
  const metrics = makeMetrics((s) =>
    s === "AV" ? 18 : s === "1" ? 6 : [...s].reduce((w, c) => w + (c === "1" ? 6 : 10), 0),
  );

  it("give every digit one width, and kern pairs of letters", () => {
    expect(metrics.pen("11").width).toBe(metrics.pen("20").width);
    expect(metrics.pen("AV").width).toBe(18);
    expect(metrics.pen("AV").x).toEqual([0, 8]);
  });

  it("cut a long string with an ellipsis, and drop it under two letters", () => {
    const width = (s: string) => [...s].length * 10;
    expect(cutText("node0001", 80, width)).toBe("node0001");
    expect(cutText("node0001", 55, width)).toBe("node…");
    expect(cutText("node0001", 25, width)).toBe("");
  });

  it("take label sizes from the ladder, and a near size while the zoom moves", () => {
    expect([8, 12, 19, 60].map(snapSize)).toEqual([11, 11, 16, 34]);
    expect(movingSize(47)).toBe(44);
  });

  it("read theme colours", () => {
    expect(parseColor("#fff")).toEqual([1, 1, 1, 1]);
    expect(parseColor("rgba(255, 0, 0, 0.5)")).toEqual([1, 0, 0, 0.5]);
    expect(parseColor("nonsense")).toEqual([0.5, 0.5, 0.5, 1]);
  });
});
