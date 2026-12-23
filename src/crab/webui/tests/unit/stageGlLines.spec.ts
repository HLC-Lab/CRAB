/**
 * The painter's lines: what is drawn is always the true sum of the cables below it, a lit line says
 * how much of it is lit, and lines open only once they would be apart.
 */
import { describe, expect, it } from "vitest";
import { layoutStage } from "@/lib/stage/layout";
import {
  bundlesOf,
  dropLines,
  LINE_FLOATS,
  lineLoads,
  lineStates,
  NO_LANE,
  SIDE_ENTRY,
  type Lines,
} from "@/lib/stage/gl/bundles";
import { usualGap } from "@/lib/stage/gl/gaps";
import { insideWeight, linkWeights, spacingOf } from "@/lib/stage/gl/levels";
import { PATH, SELF } from "@/lib/stage/types";
import { fixtureFabric, sceneOf } from "./sceneHelpers";

const scene = sceneOf(fixtureFabric("physical7k"));
const layout = layoutStage(scene, 2.4);
const bundles = bundlesOf(scene, layout);
const levels = ["trunk", "pair", "port"] as const;
const total = (lines: Lines) => lines.count.reduce((s, c) => s + c, 0);
const core = Array.from(scene.cables.kind).filter((k) => k !== 0).length;

describe("cable lines", () => {
  it("stand for every cable of their tier once, at every level", () => {
    for (const level of levels) {
      expect(total(bundles.core[level])).toBe(core);
      expect(total(bundles.local[level])).toBe(scene.cables.n - core);
    }
  });

  it("are fewer the further out, and one a cable on the ports", () => {
    for (const tier of [bundles.core, bundles.local]) {
      expect(tier.trunk.n).toBeLessThanOrEqual(tier.pair.n);
      expect(tier.pair.n).toBeLessThanOrEqual(tier.port.n);
    }
    expect(bundles.core.port.n).toBe(core);
    // One trunk per island and core group, the layout's own count.
    expect(bundles.core.trunk.n).toBe(layout.trunks.length);
  });

  it("open from the level before: a port line starts where its pair line ends", () => {
    const { pair, port } = bundles.local;
    for (let c = 0; c < scene.cables.n; c += 97) {
      if (port.of[c] < 0) continue;
      const from = port.of[c] * LINE_FLOATS;
      const to = pair.of[c] * LINE_FLOATS;
      for (let k = 0; k < 4; k++) expect(port.data[from + k]).toBe(pair.data[to + 4 + k]);
    }
  });

  it("carry their place and their count", () => {
    const { trunk } = bundles.core;
    for (let i = 0; i < trunk.n; i++) {
      expect(trunk.data[i * LINE_FLOATS + 11]).toBe(i);
      expect(trunk.data[i * LINE_FLOATS + 12]).toBe(trunk.count[i]);
    }
  });

  it("take a node cable from the switch into the side of its tile", () => {
    const drops = dropLines(scene, layout);
    expect(drops.data[13]).toBe(SIDE_ENTRY);
    expect(drops.data[10]).toBeGreaterThan(NO_LANE);
  });

  it("draw as many node cables as the kind of leaf documents, one on another until they part", () => {
    const drops = dropLines(scene, layout);
    const { kinds } = scene.index.physical!;
    const counts = new Int32Array(scene.nodeCables.n);
    // The straight piece across a tray is not a cable of its own.
    drops.cable.forEach(
      (k, i) => (counts[k] += drops.data[i * LINE_FLOATS + 10] > NO_LANE ? 1 : 0),
    );
    for (let k = 0; k < scene.nodeCables.n; k++) {
      const node = scene.nodeCables.node[k];
      expect(counts[k]).toBe(
        kinds[scene.leaves[scene.nodes.leaf[node]].kind]?.node_links?.count ?? 1,
      );
    }
    const four = drops.cable.indexOf(counts.indexOf(4));
    const at = (line: number, f: number) => drops.data[line * LINE_FLOATS + f];
    // At weight 0 the lines of a node are one line, as wide as all of them.
    for (const f of [0, 1, 2, 3, 8]) expect(at(four + 3, f)).toBe(at(four, f));
    expect(at(four, 12)).toBe(4);
    // Apart, each enters at its own height and keeps its own lane, the highest nearest the tile.
    expect(at(four + 1, 7)).toBeGreaterThan(at(four, 7));
    expect(at(four + 1, 9)).toBeLessThan(at(four, 9));
    expect(at(four + 3, 7) + at(four, 7)).toBeCloseTo(2 * at(four, 3), 3);
  });

  it("bring one line down to the two nodes that share a card", () => {
    const { laneX, portX, tileX } = layout.drops;
    const shared = scene.leaves.find(
      (l) => scene.index.physical!.kinds[l.kind]?.node_links?.shared_by === 2,
    )!;
    const first = scene.nodeCables.node.indexOf(shared.nodeStart);
    expect(portX[first + 1]).toBe(portX[first]);
    expect(laneX[first + 1]).toBe(laneX[first]);
    expect(tileX[first + 1]).toBeGreaterThan(tileX[first]);
    expect(portX[first + 2]).not.toBe(portX[first]);
    const drops = dropLines(scene, layout);
    const of = (k: number) => [...drops.cable.keys()].filter((i) => drops.cable[i] === k);
    const [a] = of(first);
    const [down, across] = of(first + 1);
    const floats = (i: number, from: number, n: number) => [
      ...drops.data.subarray(i * LINE_FLOATS + from, i * LINE_FLOATS + from + n),
    ];
    // The second node's line is the first one's, then a straight piece to its own tile.
    expect(floats(down, 0, 11)).toEqual(floats(a, 0, 11));
    expect(floats(across, 1, 1)).toEqual(floats(across, 3, 1));
    expect(floats(across, 10, 1)[0]).toBe(NO_LANE);
    expect(floats(across, 2, 1)[0]).toBeCloseTo(tileX[first + 1], 3);
  });
});

describe("lit and loaded lines", () => {
  it("take the highest state of their cables and the share that is lit", () => {
    const lines = bundles.core.trunk;
    const cable = new Uint8Array(scene.cables.n);
    const members = [...lines.of.keys()].filter((c) => lines.of[c] === 0);
    cable[members[0]] = SELF;
    cable[members[1]] = PATH;
    const out = new Uint8Array(lines.n * 2);
    lineStates(lines, cable, out);
    expect(out[0]).toBe(SELF);
    expect(out[1]).toBe(Math.round((255 * 2) / lines.count[0]));
    expect(out[3]).toBe(0);
  });

  it("average the known loads, and say unknown when none is", () => {
    const lines = bundles.core.trunk;
    const load = new Float32Array(scene.cables.n).fill(NaN);
    const members = [...lines.of.keys()].filter((c) => lines.of[c] === 0);
    load[members[0]] = 1;
    load[members[1]] = 0;
    const out = new Uint8Array(lines.n);
    lineLoads(lines, load, out);
    expect(out[0]).toBe(127);
    expect(out[1]).toBe(255);
  });
});

describe("levels", () => {
  const spacing = spacingOf(bundles);

  it("open with the zoom, ports only after pairs, node cables only near", () => {
    let last = linkWeights(spacing, layout, 0.05);
    expect(last).toEqual({ corePair: 0, corePort: 0, localPair: 0, localPort: 0, drops: 0 });
    for (let k = 0.1; k < 200; k *= 1.3) {
      const w = linkWeights(spacing, layout, k);
      for (const key of ["corePair", "corePort", "localPair", "localPort", "drops"] as const) {
        expect(w[key]).toBeGreaterThanOrEqual(last[key]);
        expect(w[key]).toBeLessThanOrEqual(1);
      }
      if (w.corePort > 0) expect(w.corePair).toBe(1);
      if (w.localPort > 0) expect(w.localPair).toBe(1);
      last = w;
    }
    expect(last).toEqual({ corePair: 1, corePort: 1, localPair: 1, localPort: 1, drops: 1 });
  });

  it("measure the usual gap of a row, not between rows", () => {
    const xs = [0, 2, 4, 100, 101];
    const ys = [0, 0, 0, 50, 50];
    expect(
      usualGap(
        xs.length,
        (i) => xs[i],
        (i) => ys[i],
      ),
    ).toBe(2);
    expect(
      usualGap(
        0,
        () => 0,
        () => 0,
      ),
    ).toBe(0);
  });

  it("open a node when it fills the stage, or once readable with internals on", () => {
    const view = (css: number) => ({ x: 0, y: 0, k: css / layout.tileW });
    expect(insideWeight(layout, view(300), 1600, "auto")).toBe(0);
    expect(insideWeight(layout, view(300), 1600, "on")).toBe(1);
    expect(insideWeight(layout, view((1600 * layout.tileW) / layout.tileH), 1600, "auto")).toBe(1);
  });
});
