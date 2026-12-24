import { describe, expect, it } from "vitest";
import documented from "../fixtures/fabric/node-documented.json";
import documentedCpu from "../fixtures/fabric/node-documented-cpu.json";
import nvswitch from "../fixtures/fabric/node-nvswitch.json";
import live from "../fixtures/fabric/node-live.json";
import cpu from "../fixtures/fabric/node-cpu.json";
import split from "../fixtures/fabric/node-split.json";
import hidden from "../fixtures/fabric/node-hidden.json";
import type { NodeDetailAnswer } from "@/api/types";
import { buildNodeModel, type NodeModel } from "@/lib/nodeLayout";
import { nodeWiring } from "@/lib/nodeWiring";
import { hardwareOf, linksOf, type FaceFacts } from "@/lib/stage/face";
import { insideOf, INSIDE_WIDTH, linesOf, partAt } from "@/lib/stage/faceInside";
import { originLine } from "@/lib/nodeText";
import { insideWeight } from "@/lib/stage/gl/levels";
import {
  addParts,
  BOX_FLOATS,
  Boxes,
  Records,
  WIRE_FLOATS,
  type FaceSink,
} from "@/lib/stage/gl/shapes";
import type { StageLayout } from "@/lib/stage/types";
import { textWidth } from "@/lib/stage/faceText";
import { flightTarget } from "@/lib/stage/flight";
import type { FacePart } from "@/lib/stage/types";

const FIXTURES = { documented, documentedCpu, nvswitch, live, cpu, hidden, split };
const NAMES = Object.keys(FIXTURES) as (keyof typeof FIXTURES)[];
const ASPECTS = [1.5, 1.6];

const models = new Map<string, NodeModel>();
function modelOf(name: keyof typeof FIXTURES): NodeModel {
  let model = models.get(name);
  if (model === undefined) {
    const answer = FIXTURES[name] as unknown as NodeDetailAnswer;
    models.set(name, (model = buildNodeModel(answer)));
  }
  return model;
}

function factsFor(model: NodeModel, over: Partial<FaceFacts> = {}): FaceFacts {
  return {
    name: model.host,
    state: "allocated",
    job: {
      id: "1000128",
      name: "train_resnet_scaling",
      user: "alice",
      nodes: 65,
      elapsed: "4:18:35",
      limit: "1-00:00:00",
    },
    hardware: hardwareOf(model),
    links: linksOf(model),
    sharedBy: null,
    ...over,
  };
}

type Of<T extends FacePart["type"]> = Extract<FacePart, { type: T }>;
const only = <T extends FacePart["type"]>(parts: FacePart[], type: T) =>
  parts.filter((p): p is Of<T> => p.type === type);
const words = (parts: FacePart[]) => only(parts, "text").map((t) => t.text);

describe("insideOf", () => {
  it.each(NAMES)("%s: one wire per fact of the wiring, and no other", (name) => {
    const model = modelOf(name);
    const parts = insideOf(model, factsFor(model));
    // A port off this fabric has a card and no wire: a stub under it read as a fault.
    const expected = nodeWiring(model)
      .facts.filter((f) => f.kind !== "stub")
      .map((f) => `wire:${f.from}:${f.to}${f.port === undefined ? "" : `:${f.port}`}`);
    // A wire broken into the NVSwitch bar or a frame of dashes is no fact.
    const drawn = only(parts, "wire").filter((w) => w.id.startsWith("wire:"));
    const ids = drawn.map((w) => w.id).filter((id) => !id.startsWith("wire:nicx:"));
    expect([...ids].sort()).toEqual([...expected].sort());
  });

  it.each(NAMES)("%s: stays inside its tile, with no text under 11 px once open", (name) => {
    const model = modelOf(name);
    for (const aspect of ASPECTS) {
      const parts = insideOf(model, factsFor(model, { aspect }));
      const h = INSIDE_WIDTH / aspect;
      for (const p of parts) {
        if (p.type === "text") {
          expect(p.size * h, p.id).toBeGreaterThanOrEqual(10.95);
          expect(p.y - p.size / 2, p.id).toBeGreaterThanOrEqual(-0.001);
          expect(p.y + p.size / 2, p.id).toBeLessThanOrEqual(1.001);
          // Nothing is cut: every wording fits the room it was given.
          const wide = textWidth(p.text, p.size * h, p.font, p.strong);
          expect(wide, `${p.id}: ${p.text}`).toBeLessThanOrEqual(p.max * INSIDE_WIDTH + 0.5);
        } else if (p.type === "box") {
          expect(p.x, p.id).toBeGreaterThanOrEqual(-0.001);
          expect(p.y, p.id).toBeGreaterThanOrEqual(-0.001);
          expect(p.x + p.w, p.id).toBeLessThanOrEqual(1.001);
          expect(p.y + p.h, p.id).toBeLessThanOrEqual(1.001);
          expect(p.w, p.id).toBeGreaterThan(0);
          expect(p.h, p.id).toBeGreaterThan(0);
        } else {
          for (const v of p.points) {
            expect(v, p.id).toBeGreaterThanOrEqual(-0.001);
            expect(v, p.id).toBeLessThanOrEqual(1.001);
          }
        }
      }
    }
  });

  it.each(NAMES)("%s: no two lines of text over each other", (name) => {
    const model = modelOf(name);
    for (const aspect of ASPECTS) {
      const h = INSIDE_WIDTH / aspect;
      const lines = only(insideOf(model, factsFor(model, { aspect })), "text").map((t) => {
        const size = t.size * h;
        const wide = Math.min(t.max * INSIDE_WIDTH, t.text.length * size * 0.5);
        const x = t.x * INSIDE_WIDTH;
        const left = x - (t.align === "center" ? wide / 2 : t.align === "right" ? wide : 0);
        return {
          id: t.id,
          left,
          right: left + wide,
          top: t.y * h - size / 2,
          bottom: t.y * h + size / 2,
        };
      });
      lines.forEach((a, i) =>
        lines.slice(i + 1).forEach((b) => {
          const over =
            a.left < b.right - 1 &&
            b.left < a.right - 1 &&
            a.top < b.bottom - 1 &&
            b.top < a.bottom - 1;
          expect(over, `${a.id} / ${b.id} at ${aspect}`).toBe(false);
        }),
      );
    }
  });

  it.each(NAMES)("%s: every part's words stay inside its box", (name) => {
    const model = modelOf(name);
    const parts = insideOf(model, factsFor(model));
    const boxes = new Map(only(parts, "box").map((b) => [b.id, b]));
    const h = INSIDE_WIDTH / 1.6;
    for (const t of only(parts, "text")) {
      const box = boxes.get(t.id.split(":")[0]);
      if (box === undefined) continue;
      expect((t.y - t.size / 2) * h, t.id).toBeGreaterThanOrEqual(box.y * h - 1);
      expect((t.y + t.size / 2) * h, t.id).toBeLessThanOrEqual((box.y + box.h) * h + 1);
    }
  });

  it("says each part of the node once", () => {
    for (const name of NAMES) {
      const model = modelOf(name);
      const parts = insideOf(model, factsFor(model));
      const said = words(parts);
      const times = (text: string) => said.filter((w) => w === text).length;
      for (const g of model.gpus) expect(times(`GPU ${g.index}`)).toBe(1);
      for (const c of model.nics) {
        expect(said.filter((w) => w === c.name || w.startsWith(`${c.name} ·`))).toHaveLength(1);
      }
      for (const k of model.disks) {
        expect(said.filter((w) => w === k.name || w.startsWith(`${k.name} ·`))).toHaveLength(1);
      }
      for (const d of model.domainsKnown ? model.domains : []) {
        // Its devices say their domain too; the domain itself is titled once.
        const titled = only(parts, "text").filter((t) => t.id === `numa${d.id}:title`);
        expect(titled.map((t) => t.text)).toEqual([`NUMA ${d.id}`]);
      }
    }
  });

  it("frames what is not known in dashes and says so", () => {
    const model = modelOf("cpu");
    const parts = insideOf(model, factsFor(model, { job: null }));
    const dashed = only(parts, "wire").filter((w) => w.dashed);
    expect(dashed.map((w) => w.id)).toEqual(expect.arrayContaining(["numa0:frame", "nicx:frame"]));
    expect(words(parts)).toContain("NUMA layout unknown");
    expect(words(parts)).toContain("not known");
  });

  it("marks a card the two nodes of a tray share", () => {
    const model = modelOf("documentedCpu");
    const alone = words(insideOf(model, factsFor(model))).join("|");
    const shared = words(insideOf(model, factsFor(model, { sharedBy: 2 }))).join("|");
    expect(alone).not.toContain("shared");
    expect(shared).toContain("shared by 2 nodes");
  });

  it("ends one cable per fabric port on the left edge, side by side about the middle", () => {
    for (const name of NAMES) {
      const model = modelOf(name);
      const parts = insideOf(model, factsFor(model));
      const ends = only(parts, "wire")
        .filter((w) => w.id.includes(":leaf"))
        .map((w) => w.points.slice(-2));
      const ports = model.nics.flatMap((c) => c.ports).filter((p) => p.layer === "InfiniBand");
      if (model.nics.length > 0) expect(ends).toHaveLength(ports.length);
      for (const [x] of ends) expect(x).toBe(0);
      if (ends.length > 0) {
        const mean = ends.reduce((sum, [, y]) => sum + y, 0) / ends.length;
        expect(mean).toBeCloseTo(0.5, 5);
      }
    }
  });

  it("keeps the NVLink lines of a node apart from each other", () => {
    for (const name of ["documented", "live", "hidden", "split"] as const) {
      const model = modelOf(name);
      const links = only(insideOf(model, factsFor(model)), "wire").filter(
        (w) => w.tone === "nvlink",
      );
      expect(links.length).toBeGreaterThan(1);
      const lanes = [...new Set(links.map((w) => w.points[3]))].sort((a, b) => a - b);
      const gaps = lanes.slice(1).map((y, i) => y - lanes[i]);
      const widest = Math.max(...links.map((w) => w.w));
      for (const gap of gaps) expect(gap).toBeGreaterThan(widest * 1.4);
    }
  });

  it("lays out a node in a few milliseconds", () => {
    const model = modelOf("nvswitch");
    const spent = Array.from({ length: 30 }, (_, i) => {
      const facts = factsFor(model, { name: `node${i}` });
      const from = performance.now();
      insideOf(model, facts);
      return performance.now() - from;
    }).sort((a, b) => a - b);
    expect(spent[15]).toBeLessThan(8);
  });

  it("lays a node out once, whatever the zoom", () => {
    const model = modelOf("documented");
    const facts = factsFor(model);
    expect(insideOf(model, { ...facts })).toBe(insideOf(model, facts));
  });

  // The sheet at six zooms, from fully open to the largest: only the scale changes.
  it.each(NAMES)("%s: the same parts and words at every zoom, only larger", (name) => {
    const model = modelOf(name);
    const facts = factsFor(model);
    const placed = (width: number) => {
      const sink: FaceSink = { boxes: new Boxes(), wires: new Records(WIRE_FLOATS), texts: [] };
      const tile = { x: 0, y: 0, w: width, h: width / 1.6 };
      addParts(sink, insideOf(model, facts), tile, 0, 1, null);
      return {
        words: sink.texts.map((t) => t.text),
        keep: sink.texts.every((t) => t.keep === true),
        at: [
          ...sink.texts.flatMap((t) => [t.x, t.y, t.size, t.max]),
          ...sink.boxes.view().filter((_, i) => i % BOX_FLOATS < 4),
          // Points, width, length so far, corner radii and the next point; the rest are slots and flags.
          ...sink.wires.view().filter((_, i) => i % WIRE_FLOATS < 5 || i % WIRE_FLOATS > 8),
        ],
      };
    };
    const base = placed(INSIDE_WIDTH);
    expect(base.keep).toBe(true);
    for (const width of [900, 1200, 1800, 2600, 4200]) {
      const larger = placed(width);
      expect(larger.words).toEqual(base.words);
      expect(larger.at).toHaveLength(base.at.length);
      const k = width / INSIDE_WIDTH;
      const off = larger.at.reduce((max, v, i) => Math.max(max, Math.abs(v - base.at[i] * k)), 0);
      expect(off, `at ${width}`).toBeLessThanOrEqual(0.5);
    }
  });
});

describe("opening a node", () => {
  const layout = { tileW: 16, tileH: 10 } as StageLayout;
  const view = (tile: number) => ({ x: 0, y: 0, k: tile / 16 });

  it.each([
    [1060, 760],
    [1500, 900],
    [3400, 1450],
  ])("is whole at the sheet's own width on a %i x %i stage", (w, h) => {
    expect(insideWeight(layout, view(INSIDE_WIDTH), w, h)).toBe(1);
    expect(insideWeight(layout, view(INSIDE_WIDTH * 0.79), w, h)).toBe(0);
    const half = insideWeight(layout, view(INSIDE_WIDTH * 0.9), w, h);
    expect(half).toBeGreaterThan(0.2);
    expect(half).toBeLessThan(0.8);
    // The camera's flight to a node leaves it whole, and in the stage with room to spare.
    const flown = flightTarget({ x: 0, y: 0, w: 16, h: 10 }, w, h).k * 16;
    expect(insideWeight(layout, view(flown), w, h)).toBe(1);
    expect(INSIDE_WIDTH).toBeLessThan(w * 0.9);
    expect(INSIDE_WIDTH / 1.6).toBeLessThan(h * 0.8);
  });

  it("is whole on a small stage once a node is as large as a flight to it", () => {
    expect(insideWeight(layout, view(0.92 * 500), 500, 700)).toBe(1);
  });
});

describe("what the sheet says", () => {
  const said = (name: keyof typeof FIXTURES) => {
    const model = modelOf(name);
    return words(insideOf(model, factsFor(model)));
  };

  it("never says a type is unknown", () => {
    const model = modelOf("nvswitch");
    const bare = { ...model, gpus: model.gpus.map((g) => ({ ...g, name: null, memMib: null })) };
    const all = words(insideOf(bare, factsFor(bare))).join("|");
    expect(all).not.toContain("unknown");
    expect(all).toContain("GPU 0");
  });

  it("puts the devices of a split socket under the whole of it and says which half lists them", () => {
    const model = modelOf("split");
    const parts = insideOf(model, factsFor(model));
    const box = (id: string) => only(parts, "box").find((b) => b.id === id)!;
    const socket = box("socket0");
    const [a, b] = [box("numa0"), box("numa1")];
    expect(a.w).toBeCloseTo(b.w, 6);
    const gpus = model.gpus.map((_, i) => box(`gpu${i}`));
    const right = Math.max(...gpus.map((g) => g.x + g.w));
    expect(right).toBeGreaterThan(socket.x + socket.w * 0.95);
    // Every PCIe line of a GPU leaves the socket's lower edge, not the half's.
    for (const w of only(parts, "wire").filter((w) => /^wire:gpu\d:numa/.test(w.id))) {
      expect(w.points[1]).toBeCloseTo(socket.y + socket.h, 6);
    }
    expect(words(parts).join(" ")).toContain("GPUs and network cards");
    expect(words(parts).join(" ")).toContain("on this half");
    expect(words(parts).join(" ")).toContain("NUMA 0");
  });

  it("says nothing of halves when both list a device", () => {
    expect(said("documented").join("|")).not.toContain("on this half");
  });

  it("keeps the name of the probed node in the notes about another", () => {
    const answer = {
      ...(split as unknown as NodeDetailAnswer),
      notes: ["No probe of node0018 is cached: showing the probe of node0099."],
    };
    const model = buildNodeModel(answer, { host: "node0001", hosts: ["node0018", "node0099"] });
    expect(model.notes).toEqual(["No probe of node0001 is cached: showing the probe of node0099."]);
  });

  it("says where it all comes from", () => {
    expect(originLine(modelOf("split"), "node0018")).toMatch(
      /^Measured on node0099, same hardware, \d{1,2} [A-Z][a-z]{2} \d\d:\d\d$/,
    );
    expect(originLine(modelOf("split"), "node0099")).toMatch(/^Measured on this node, /);
    expect(said("documented").join("|")).toContain("From the site's documentation.");
    expect(said("cpu")).toContain("Only what the scheduler says: CPUs, memory");
    expect(originLine(modelOf("live"))).toMatch(/^Measured on this node/);
  });
});

describe("pointing inside a node", () => {
  const model = modelOf("documented");
  const parts = insideOf(model, factsFor(model));
  const centre = (id: string) => {
    const box = only(parts, "box").find((b) => b.id === id)!;
    return [box.x + box.w / 2, box.y + box.h / 2] as const;
  };

  it("finds the smallest part under the point", () => {
    for (const id of ["gpu1", "nic0", "mem2", "sw3", "disk0"]) {
      expect(partAt(parts, ...centre(id))).toBe(id);
    }
    expect(partAt(parts, 0.001, 0.001)).toBeNull();
  });

  it("lights a GPU's lines and what they reach", () => {
    const lit = linesOf(parts, "gpu1")!;
    expect(lit.title).toContain("H100");
    for (const id of [
      "gpu1",
      "gpu1:title",
      "wire:gpu1:sw1",
      "wire:gpu1:numa1",
      "wire:gpu0:gpu1",
      "wire:nic1:sw1",
      "wire:nic1:leaf:0",
      "sw1",
      "nic1",
      "numa1",
      "head:name",
    ]) {
      expect(lit.ids.has(id), id).toBe(true);
    }
    for (const id of ["nic0", "wire:gpu0:sw0", "numa0", "wire:gpu2:gpu3"]) {
      expect(lit.ids.has(id), id).toBe(false);
    }
  });

  it("lights a card's cable, a socket's domains and a memory's domain", () => {
    expect(linesOf(parts, "nic0")!.ids.has("wire:nic0:leaf:0")).toBe(true);
    const socket = linesOf(parts, "socket1")!;
    for (const id of ["numa2", "numa3", "mem3", "wire:gpu2:numa2", "wire:disk0:numa3"]) {
      expect(socket.ids.has(id), id).toBe(true);
    }
    expect(socket.ids.has("numa0")).toBe(false);
    expect(linesOf(parts, "mem0")!.ids.has("numa0")).toBe(true);
    expect(linesOf(parts, "head:name")).toBeNull();
  });
});
