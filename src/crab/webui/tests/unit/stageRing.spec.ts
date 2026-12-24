// The ring of a machine whose groups all reach each other directly: where the groups stand, what the
// chords cross, and that the leaves stay whole blocks.

import { describe, expect, it } from "vitest";
import type { Fabric } from "@/api";
import type { Scene } from "@/lib/fabricSceneModel";
import { layoutStage } from "@/lib/stage/layout";
import { NodeSelection } from "@/lib/selection";
import { StageController } from "@/lib/stage/controller";
import { isRing } from "@/lib/stage/layoutRing";
import { createLit, litOf } from "@/lib/stage/lit";
import { edgeLabels, mapLabels } from "@/lib/stage/mapLabels";
import { pickStage, worldRect } from "@/lib/stage/pick";
import type { StageLayout } from "@/lib/stage/types";
import { sceneOf } from "./sceneHelpers";

const pad = (n: number) => `node${String(n).padStart(5, "0")}`;

/** `n` groups of `leaves` leaves of `per` nodes; `links` per pair, null when nobody says. */
function dragonfly(n: number, links: number | null, leaves = 18, per = 10): Fabric {
  const groups: Record<string, unknown>[] = [];
  let host = 1;
  for (let g = 0; g < n; g++) {
    const first = host;
    for (let l = 0; l < leaves; l++) {
      const hosts = `node[${pad(host).slice(4)}-${pad(host + per - 1).slice(4)}]`;
      groups.push({ id: `l${g}-${l}`, level: 0, parent: `c${g}`, hosts, count: per, switch: true });
      host += per;
    }
    const hosts = `node[${pad(first).slice(4)}-${pad(host - 1).slice(4)}]`;
    groups.push({ id: `c${g}`, level: 1, parent: "top", hosts, count: leaves * per, switch: null });
  }
  const all = `node[00001-${pad(host - 1).slice(4)}]`;
  groups.push({ id: "top", level: 2, parent: null, hosts: all, count: host - 1, switch: false });
  const end = (set: string, level: number | null) => ({ set, level });
  const join = (from: object, to: object, scope: string, level: number, n: number | null) => ({
    from,
    to,
    scope,
    level,
    pattern: "every",
    links: n,
    total: null,
    gbps: null,
    net: "fabric",
    source: "scheduler",
    kind: null,
  });
  return {
    fabric_version: 1,
    source: "slurm-topology",
    layout_hint: "dragonfly",
    levels: [
      { index: 0, name: "leaf" },
      { index: 1, name: "cell" },
      { index: 2, name: "system" },
    ],
    groups,
    profiles: [],
    hosts: all,
    unplaced: "",
    no_access: "",
    notes: [],
    links: [],
    joins: [
      join(end("nodes", null), end("switches", 0), "in", 0, null),
      join(end("switches", 0), end("switches", 1), "in", 1, null),
      join(end("groups", 1), end("groups", 1), "across", 1, links),
    ],
    coords: null,
    hash: "test",
  } as unknown as Fabric;
}

interface Case {
  scene: Scene;
  layout: StageLayout;
}

function ringOf(n: number, links: number | null = null, leaves = 18, per = 10): Case {
  const scene = sceneOf(dragonfly(n, links, leaves, per));
  return { scene, layout: layoutStage(scene, 2.4) };
}

/** The frames a chord passes over, the two it ends on left out near their ends. */
function crossings({ scene, layout }: Case): number {
  const { lower, upper, bend } = layout.cables;
  const r = layout.islands;
  let bad = 0;
  for (let c = 0; c < scene.cables.n; c++) {
    if (scene.cables.partner[c] < 0) continue;
    const a = [upper.portX[c], upper.portY[c]];
    const b = [lower.portX[c], lower.portY[c]];
    const h = bend!.subarray(c * 4, c * 4 + 4);
    const p = [a, [a[0] + h[0], a[1] + h[1]], [b[0] + h[2], b[1] + h[3]], b];
    for (let s = 1; s < 40; s++) {
      const t = s / 40;
      const w = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3];
      const x = w.reduce((sum, k, i) => sum + k * p[i][0], 0);
      const y = w.reduce((sum, k, i) => sum + k * p[i][1], 0);
      const hit = scene.islands.some(
        (_, i) =>
          x > r.x[i] + 1 && x < r.x[i] + r.w[i] - 1 && y > r.y[i] + 1 && y < r.y[i] + r.h[i] - 1,
      );
      if (hit) {
        bad++;
        break;
      }
    }
  }
  return bad;
}

describe("the ring", () => {
  it("is for three groups or more that all reach each other", () => {
    expect(isRing(sceneOf(dragonfly(3, null)))).toBe(true);
    expect(isRing(sceneOf(dragonfly(2, null)))).toBe(false);
  });

  it("runs clockwise from the left, both arcs on one middle", () => {
    const { layout } = ringOf(23, 18);
    const r = layout.islands;
    const mid = layout.ring!.y;
    const above = Array.from({ length: 23 }, (_, i) => i).filter((i) => r.y[i] + r.h[i] <= mid);
    const below = Array.from({ length: 23 }, (_, i) => i).filter((i) => r.y[i] >= mid);
    expect(above.length + below.length).toBe(23);
    expect(above).toEqual(above.map((_, k) => k));
    for (let k = 1; k < above.length; k++) expect(r.x[above[k]]).toBeGreaterThan(r.x[above[k - 1]]);
    for (let k = 1; k < below.length; k++) expect(r.x[below[k]]).toBeLessThan(r.x[below[k - 1]]);
    const centre = (ids: number[]) =>
      (Math.min(...ids.map((i) => r.x[i])) + Math.max(...ids.map((i) => r.x[i] + r.w[i]))) / 2;
    expect(centre(above) / layout.bounds.w).toBeCloseTo(0.5, 2);
    expect(centre(below) / layout.bounds.w).toBeCloseTo(0.5, 2);
    // The middle of an arc stands farther from the centre line than its ends.
    const gapOf = (i: number) => (r.y[i] >= mid ? r.y[i] - mid : mid - r.y[i] - r.h[i]);
    expect(gapOf(above[above.length >> 1])).toBeGreaterThan(gapOf(above[0]) + 5);
  });

  it.each([3, 8, 23])("draws %i groups without a chord over a group", (n) => {
    for (const links of [null, 4]) {
      const c = ringOf(n, links);
      expect(c.scene.cables.partner.filter((p) => p >= 0).length).toBe(n * (n - 1));
      expect([n, links, crossings(c)]).toEqual([n, links, 0]);
    }
  });

  it("joins the two halves of a chord in one point", () => {
    const { scene, layout } = ringOf(8, 4);
    const { island, partner } = scene.cables;
    const { upper } = layout.cables;
    const at = new Map<string, number[]>();
    for (let c = 0; c < scene.cables.n; c++) {
      if (partner[c] < 0) continue;
      const key = [island[c], partner[c]].sort((a, b) => a - b).join("-");
      const point = [upper.portX[c], upper.portY[c]];
      const first = at.get(key);
      if (!first) at.set(key, point);
      else expect(Math.hypot(first[0] - point[0], first[1] - point[1])).toBeLessThan(0.01);
    }
    expect(at.size).toBe(28);
  });

  it("has room for the name of every group beside its nodes", () => {
    const scene = sceneOf(dragonfly(23, 18));
    for (const [width, height] of [
      [1040, 760],
      [1520, 880],
      [2300, 960],
      [2300, 1300],
    ]) {
      const layout = layoutStage(scene, width / height);
      const { bounds } = layout;
      const k = Math.min(width / bounds.w, height / bounds.h);
      const view = { k, x: -bounds.x * k, y: -bounds.y * k };
      const names = mapLabels(scene, layout, { view, width, height }).filter((l) => l.strong);
      expect(names).toHaveLength(23);
      const tops = Array.from(layout.nodes.y);
      for (const name of names) {
        const top = name.y * k + (name.dy ?? 0) - (name.baseline === "bottom" ? name.size : 0);
        const under = tops.some((y, node) => {
          const x = layout.nodes.x[node];
          const beside = Math.abs(x + layout.tileW / 2 - name.x) * k < (name.max ?? 0) / 2;
          return beside && y * k < top + name.size - 1 && (y + layout.tileH) * k > top + 1;
        });
        expect(under, `${name.text} at ${width} x ${height}`).toBe(false);
      }
    }
  });

  it("keeps every leaf of ten nodes a whole block", () => {
    const { scene, layout } = ringOf(23);
    for (const leaf of scene.leaves) {
      const xs = new Set<number>();
      const ys = new Set<number>();
      for (let n = leaf.nodeStart; n < leaf.nodeEnd; n++) {
        xs.add(layout.nodes.x[n]);
        ys.add(layout.nodes.y[n]);
      }
      expect(xs.size * ys.size).toBe(10);
    }
  });

  it("picks a node of a group and nothing in the open middle", () => {
    const { scene, layout } = ringOf(23);
    const view = { x: 0, y: 0, k: 1 };
    const at = (x: number, y: number) => pickStage(layout, scene, view, x, y, "node");
    expect(at(layout.ring!.x, layout.ring!.y)).toBeNull();
    for (const n of [0, 1999, scene.nodes.n - 1]) {
      const got = at(layout.nodes.x[n] + layout.tileW / 2, layout.nodes.y[n] + layout.tileH / 2);
      expect(got).toEqual({ kind: "node", node: scene.nodes.host[n] });
    }
  });

  it.each([77, 175])("fits %i groups, calm at rest", (n) => {
    const scene = sceneOf(dragonfly(n, null));
    const from = performance.now();
    const layout = layoutStage(scene, 2.4);
    console.log(`ring of ${n}: ${Math.round(performance.now() - from)} ms`);
    expect(layout.ring!.calm).toBe(true);
    const r = layout.islands;
    for (let a = 0; a < n; a++) {
      expect(r.x[a]).toBeGreaterThanOrEqual(0);
      expect(r.y[a] + r.h[a]).toBeLessThanOrEqual(layout.bounds.h + 1);
      for (let b = a + 1; b < n; b++) {
        const apart =
          r.x[a] + r.w[a] <= r.x[b] + 0.01 ||
          r.x[b] + r.w[b] <= r.x[a] + 0.01 ||
          r.y[a] + r.h[a] <= r.y[b] + 0.01 ||
          r.y[b] + r.h[b] <= r.y[a] + 0.01;
        expect(apart).toBe(true);
      }
    }
  });

  it("walks from group to group with the arrows, on a row and across the middle", () => {
    const { scene, layout } = ringOf(23);
    const quiet = { redraw: () => undefined, hover: () => undefined };
    const ctl = new StageController(
      { scene, layout },
      scene.index,
      new NodeSelection(scene.index.hosts.length),
      { ...quiet, select: () => undefined, openNode: () => undefined },
      () => false,
    );
    ctl.setSize(1600, 800);
    const group = (i: number) => ({ kind: "group", group: scene.islands[i].group }) as const;
    const r = ctl.onStage(worldRect(layout, scene, group(0))!);
    const p = { x: r.x + r.w / 2, y: r.y + 3, id: 1, button: 0, t: 1000 };
    ctl.pointerMove({ ...p, shift: false, alt: false, ctrl: false });
    expect(ctl.hover).toEqual(group(0));
    const press = (key: string) => {
      ctl.key({ key, ctrl: false, shift: false, alt: false });
      for (let t = 0; t < 4000 && ctl.step(t); t += 16);
      return ctl.hover;
    };
    expect(press("ArrowRight")).toEqual(group(1));
    const below = press("ArrowDown");
    const at = scene.islands.findIndex((i) => below?.kind === "group" && i.group === below.group);
    expect(layout.islands.y[at]).toBeGreaterThan(layout.ring!.y);
    // The lower row runs right to left.
    expect(press("ArrowLeft")).toEqual(group(at + 1));
  });

  it("names the partner groups at the window's edge, each pair counted once", () => {
    const { scene, layout } = ringOf(8, 4);
    const lit = litOf(
      scene,
      layout,
      { kind: "group", group: scene.islands[0].group },
      createLit(scene),
    );
    const r = worldRect(layout, scene, { kind: "group", group: scene.islands[0].group })!;
    const k = 1600 / r.w;
    const view = { k, x: -r.x * k, y: -r.y * k };
    const out = edgeLabels(scene, layout, lit, { view, width: 1600, height: r.h * k });
    expect(out.length).toBeGreaterThan(0);
    for (const e of out) expect(e.text).toMatch(/^cell [2-8], 4 cables$/);
  });

  it("says the count on the chord of two chosen groups", () => {
    for (const [links, words] of [
      [4, "4 links"],
      [null, "linked, count not known"],
    ] as const) {
      const { scene, layout } = ringOf(8, links);
      const hosts = scene.islands.slice(0, 2).flatMap((island) =>
        island.leaves.flatMap((l) => {
          const nodes = scene.leaves[l];
          const length = nodes.nodeEnd - nodes.nodeStart;
          return Array.from({ length }, (_, n) => scene.nodes.host[nodes.nodeStart + n]);
        }),
      );
      const lit = litOf(scene, layout, hosts, createLit(scene));
      const r = layout.islands;
      const k = 1600 / (Math.max(...r.x.map((x, i) => x + r.w[i])) + 1);
      const view = { k, x: 0, y: 0 };
      const out = edgeLabels(scene, layout, lit, { view, width: 1600, height: 800 });
      expect(out.map((e) => e.text)).toEqual([`cell 1 and cell 2: ${words}`]);
    }
  });
});
