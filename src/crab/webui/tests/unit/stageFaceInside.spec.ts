import { describe, expect, it } from "vitest";
import documented from "../fixtures/fabric/node-documented.json";
import documentedCpu from "../fixtures/fabric/node-documented-cpu.json";
import nvswitch from "../fixtures/fabric/node-nvswitch.json";
import live from "../fixtures/fabric/node-live.json";
import cpu from "../fixtures/fabric/node-cpu.json";
import hidden from "../fixtures/fabric/node-hidden.json";
import type { NodeDetailAnswer } from "@/api/types";
import { buildNodeModel, type NodeModel } from "@/lib/nodeLayout";
import { nodeWiring } from "@/lib/nodeWiring";
import { hardwareOf, linksOf, type FaceFacts } from "@/lib/stage/face";
import { insideOf, linesOf, partAt } from "@/lib/stage/faceInside";
import type { FacePart } from "@/lib/stage/types";

const FIXTURES = { documented, documentedCpu, nvswitch, live, cpu, hidden };
const NAMES = Object.keys(FIXTURES) as (keyof typeof FIXTURES)[];
const WIDTHS = [900, 1000, 1125, 1300, 1400, 1600, 1750, 1900, 2200, 2600];
const ASPECTS = [1.5, 1.6, 1.7];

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
    const parts = insideOf(model, factsFor(model), 1400);
    // A port off this fabric has a card and no wire: a stub under it read as a fault.
    const expected = nodeWiring(model)
      .facts.filter((f) => f.kind !== "stub")
      .map((f) => `wire:${f.from}:${f.to}${f.port === undefined ? "" : `:${f.port}`}`);
    // A wire broken into the NVSwitch bar or a frame of dashes is no fact.
    const drawn = only(parts, "wire").filter((w) => w.id.startsWith("wire:"));
    const ids = drawn.map((w) => w.id).filter((id) => !id.startsWith("wire:nicx:"));
    expect([...ids].sort()).toEqual([...expected].sort());
  });

  it.each(NAMES)("%s: stays inside its tile with no text under 11 px", (name) => {
    const model = modelOf(name);
    for (const aspect of ASPECTS) {
      for (const tile of WIDTHS) {
        const parts = insideOf(model, factsFor(model, { aspect }), tile);
        const h = tile / aspect;
        for (const p of parts) {
          if (p.type === "text") {
            expect(p.size * h, `${p.id} at ${tile}`).toBeGreaterThanOrEqual(10.95);
            expect(p.y - p.size / 2).toBeGreaterThanOrEqual(-0.001);
            expect(p.y + p.size / 2).toBeLessThanOrEqual(1.001);
          } else if (p.type === "box") {
            expect(p.x, `${p.id} at ${tile}`).toBeGreaterThanOrEqual(-0.001);
            expect(p.y).toBeGreaterThanOrEqual(-0.001);
            expect(p.x + p.w, `${p.id} at ${tile}`).toBeLessThanOrEqual(1.001);
            expect(p.y + p.h, `${p.id} at ${tile}`).toBeLessThanOrEqual(1.001);
          } else {
            for (const v of p.points) {
              expect(v, `${p.id} at ${tile}`).toBeGreaterThanOrEqual(-0.001);
              expect(v, `${p.id} at ${tile}`).toBeLessThanOrEqual(1.001);
            }
          }
        }
      }
    }
  });

  it.each(NAMES)("%s: no two lines of text over each other", (name) => {
    const model = modelOf(name);
    for (const tile of WIDTHS) {
      const h = tile / 1.6;
      const lines = only(insideOf(model, factsFor(model), tile), "text").map((t) => {
        const size = t.size * h;
        const wide = Math.min(t.max * tile, t.text.length * size * 0.5);
        const x = t.x * tile;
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
          expect(over, `${a.id} / ${b.id} at ${tile}`).toBe(false);
        }),
      );
    }
  });

  it("says each part of the node once", () => {
    for (const name of NAMES) {
      const model = modelOf(name);
      const said = words(insideOf(model, factsFor(model), 1400));
      const times = (text: string) => said.filter((w) => w === text).length;
      for (const g of model.gpus) expect(times(`GPU ${g.index}`)).toBe(1);
      for (const c of model.nics) {
        expect(said.filter((w) => w === c.name || w.startsWith(`${c.name} ·`))).toHaveLength(1);
      }
      for (const k of model.disks) expect(times(k.name)).toBe(1);
      for (const d of model.domainsKnown ? model.domains : []) {
        expect(times(`NUMA ${d.id}`)).toBe(1);
      }
    }
  });

  it("frames what is not known in dashes and says so", () => {
    const model = modelOf("cpu");
    const parts = insideOf(model, factsFor(model, { job: null }), 1400);
    const dashed = only(parts, "wire").filter((w) => w.dashed);
    expect(dashed.map((w) => w.id)).toEqual(expect.arrayContaining(["numa0:frame", "nicx:frame"]));
    expect(words(parts)).toContain("NUMA layout unknown");
    expect(words(parts)).toContain("not known");
  });

  it("marks a card the two nodes of a tray share", () => {
    const model = modelOf("documentedCpu");
    const alone = words(insideOf(model, factsFor(model), 1400)).join("|");
    const shared = words(insideOf(model, factsFor(model, { sharedBy: 2 }), 1400)).join("|");
    expect(alone).not.toContain("shared");
    expect(shared).toContain("shared by 2 nodes");
  });

  it("ends one cable per fabric port on the left edge, side by side about the middle", () => {
    for (const name of NAMES) {
      const model = modelOf(name);
      const parts = insideOf(model, factsFor(model), 1400);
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

  it("lays out a node in a few milliseconds", () => {
    const model = modelOf("nvswitch");
    const spent = Array.from({ length: 30 }, (_, i) => {
      const facts = factsFor(model, { name: `node${i}` });
      const from = performance.now();
      insideOf(model, facts, 1400);
      return performance.now() - from;
    }).sort((a, b) => a - b);
    expect(spent[15]).toBeLessThan(8);
  });

  it("lays a node out once per size step", () => {
    const model = modelOf("documented");
    const facts = factsFor(model);
    const first = insideOf(model, facts, 1150);
    expect(insideOf(model, { ...facts }, 1300)).toBe(first);
    expect(insideOf(model, facts, 1500)).not.toBe(first);
  });
});

describe("pointing inside a node", () => {
  const model = modelOf("documented");
  const parts = insideOf(model, factsFor(model), 1400);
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
