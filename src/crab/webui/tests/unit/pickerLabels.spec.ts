/**
 * What the node picker calls the ways to keep a choice, on every kind of fabric: a tree (leaf
 * switch, cell), a dragonfly (leaf switch, group), and a torus or a flat lab, which have no switches
 * to choose between. Real fixtures; expected values are literals.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Fabric, LayoutPreviewAnswer } from "@/api/types";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { availableForms } from "@/lib/layoutFromSelection";
import { formLabel, previewLine, type PreviewContext } from "@/lib/layoutPicks";

function load(name: string) {
  const url = new URL(`./../fixtures/fabric/${name}.json`, import.meta.url);
  const fabric = JSON.parse(readFileSync(fileURLToPath(url), "utf8")).fabric as Fabric;
  return { index: buildFabricIndex(fabric), hint: fabric.layout_hint ?? null };
}

const cells = load("cells23");
const dfly = load("dfly");
const torus = load("torus");
const lab = load("lab4");

describe("formLabel", () => {
  it("names the forms of a tree after its leaves and cells", () => {
    expect(formLabel("leaf", cells.index, cells.hint)).toBe("On one leaf switch");
    expect(formLabel("within", cells.index, cells.hint)).toBe("Within one cell");
    expect(formLabel("pin", cells.index, cells.hint)).toBe("These exact hosts");
    expect(formLabel("count", cells.index, cells.hint)).toBe("Count only (placement is dropped)");
  });

  it("calls a dragonfly's cells groups", () => {
    expect(formLabel("leaf", dfly.index, dfly.hint)).toBe("On one leaf switch");
    expect(formLabel("within", dfly.index, dfly.hint)).toBe("Within one group");
  });

  it("does not talk of a switch on a torus or a flat lab, which have none to choose between", () => {
    expect(formLabel("leaf", torus.index, torus.hint)).toBe("On the torus");
    expect(formLabel("leaf", lab.index, lab.hint)).toBe("On this machine");
  });

  it("still offers the leaf form there (the engine reads it as the one group)", () => {
    expect(availableForms(torus.index, [0, 1, 2])).toEqual(["leaf", "pin", "count"]);
  });
});

describe("the preview line on a fabric without switches", () => {
  const answer = (): { kind: "answer"; answer: LayoutPreviewAnswer } => ({
    kind: "answer",
    answer: {
      ok: true,
      errors: [],
      warnings: [],
      checked_at: "2026-12-20T10:00:00Z",
      layout_pick: {
        met: true,
        all_idle: true,
        busy: {},
        reasons: [],
        groups: [{ name: "A", hosts: "tor[001-004]", count: 4, leaves: ["all"], above: [] }],
      },
    } as LayoutPreviewAnswer,
  });
  const ctx: PreviewContext = {
    form: "leaf",
    groupName: "A",
    leafName: "all",
    unitName: null,
    noSwitches: true,
  };

  it("counts the nodes and leaves out the one group that holds them all", () => {
    expect(previewLine(answer(), ctx)).toBe("Would run on 4 nodes, all idle");
  });

  it("keeps counting leaves on a fabric that has switches", () => {
    const tree = { ...ctx, leafName: "leaf", noSwitches: false };
    expect(previewLine(answer(), tree)).toBe("Would run on 4 nodes, 1 leaf, all idle");
  });
});
