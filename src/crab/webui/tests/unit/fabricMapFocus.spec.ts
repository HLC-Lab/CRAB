/**
 * The map controller's part in lighting links: a hover finds the link to a core group under the
 * pointer, a click on it selects nothing, and Esc takes the selection (and with it the lit links)
 * away in one undo step. On `physical7k`.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Fabric } from "@/api/types";
import { coreWiring } from "@/lib/fabricCoreWiring";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { layoutFabric } from "@/lib/fabricLayout";
import { layoutInputOf } from "@/lib/fabricMapCard";
import { FabricMapController, type MapListener } from "@/lib/fabricMapController";
import { NodeSelection } from "@/lib/selection";

const url = new URL("./../fixtures/fabric/physical7k.json", import.meta.url);
const fabric = JSON.parse(readFileSync(fileURLToPath(url), "utf8")).fabric as Fabric;
const index = buildFabricIndex(fabric);
const layout = layoutFabric(layoutInputOf(fabric, index));

function setup() {
  const selection = new NodeSelection(index.hosts.length);
  const log: string[] = [];
  const listener: MapListener = {
    invalidate: () => undefined,
    select: (c) => log.push(`${c.action}:${c.label}:${c.selected}`),
    hover: () => undefined,
    openNode: () => undefined,
  };
  const ctl = new FabricMapController(layout, index, selection, listener, () => true);
  ctl.setSize(1440, 900);
  return { ctl, selection, log };
}

const pointer = (x: number, y: number) => ({
  x,
  y,
  id: 1,
  button: 0,
  shift: false,
  alt: false,
  ctrl: false,
});

describe("the link to a core group under the pointer", () => {
  it("is hovered, and a click on it changes nothing", () => {
    const { ctl, selection } = setup();
    const link = coreWiring(layout, index)[12];
    // A point along the line where no cable or group is: the pointer reads a cable first.
    let px = 0;
    let py = 0;
    for (let t = 0.15; t < 0.9; t += 0.05) {
      px = (link.x1 + (link.x2 - link.x1) * t) * ctl.view.k + ctl.view.x;
      py = (link.y1 + (link.y2 - link.y1) * t) * ctl.view.k + ctl.view.y;
      ctl.pointerMove(pointer(px, py));
      if (ctl.hover?.kind === "bundle") break;
    }
    ctl.pointerMove(pointer(px, py));
    expect(ctl.hover?.kind).toBe("bundle");
    ctl.pointerDown(pointer(px, py));
    ctl.pointerUp(pointer(px, py));
    expect(selection.count()).toBe(0);
  });
});

describe("Esc", () => {
  it("takes the selection away in one undo step", () => {
    const { ctl, selection, log } = setup();
    selection.addRange(0, 72);
    expect(selection.count()).toBe(72);
    expect(ctl.key({ key: "Escape", ctrl: false, shift: false, alt: false })).toBe(true);
    expect(selection.count()).toBe(0);
    expect(log).toEqual(["replace:clear:0"]);
    ctl.key({ key: "z", ctrl: true, shift: false, alt: false });
    expect(selection.count()).toBe(72);
  });

  it("does nothing to an empty selection but still stops the key", () => {
    const { ctl, log } = setup();
    expect(ctl.key({ key: "Escape", ctrl: false, shift: false, alt: false })).toBe(true);
    expect(log).toEqual([]);
  });
});
