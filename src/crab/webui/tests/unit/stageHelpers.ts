/**
 * The scenes the stage specs lay out, and their layouts. Not a spec: vitest only collects
 * `*.spec.ts`.
 */
import { layoutStage, type StageOptions } from "@/lib/stage/layout";
import type { Rects, StageLayout } from "@/lib/stage/types";
import type { Scene } from "@/lib/fabricSceneModel";
import { synthPhysicalFabric } from "./physicalSynth";
import { huge50kFabric } from "./scaleHelpers";
import { dept16, dept64, fixtureFabric, sceneOf } from "./sceneHelpers";

/** A wide stage, as a 3840 x 1600 screen leaves it. */
export const ASPECT = 2.5;

export interface Case {
  name: string;
  scene: Scene;
  layout: StageLayout;
}

export function caseOf(name: string, scene: Scene, options: StageOptions = {}): Case {
  return { name, scene, layout: layoutStage(scene, ASPECT, options) };
}

const phys = sceneOf(fixtureFabric("physical7k"));

export const physical = () => caseOf("physical7k rails", phys);
export const physicalBoxes = () => caseOf("physical7k boxes", phys, { core: "boxes" });
export const dept31 = () => caseOf("dept31", sceneOf(fixtureFabric("dept31")));

export const allCases = (): Case[] => [
  physical(),
  physicalBoxes(),
  dept31(),
  caseOf("lab4", sceneOf(fixtureFabric("lab4"))),
  caseOf("hidden7k", sceneOf(fixtureFabric("hidden7k"))),
  caseOf("cells23", sceneOf(fixtureFabric("cells23"))),
  caseOf("dept16", sceneOf(dept16())),
  caseOf("dept64", sceneOf(dept64())),
  caseOf("made-up 20k", sceneOf(synthPhysicalFabric())),
  caseOf("made-up 50k", sceneOf(huge50kFabric())),
];

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const boxesOf = (r: Rects): Box[] =>
  Array.from({ length: r.n }, (_, i) => ({ x: r.x[i], y: r.y[i], w: r.w[i], h: r.h[i] }));

/** Pairs of boxes that overlap (touching is not overlapping), by a sweep over x. */
export function overlaps(boxes: Box[]): number {
  const order = boxes.slice().sort((a, b) => a.x - b.x);
  const active: Box[] = [];
  let bad = 0;
  for (const b of order) {
    for (let k = active.length - 1; k >= 0; k--) {
      const a = active[k];
      if (a.x + a.w <= b.x + 1e-3) active.splice(k, 1);
      else if (b.y < a.y + a.h - 1e-3 && a.y < b.y + b.h - 1e-3) bad += 1;
    }
    active.push(b);
  }
  return bad;
}

/** A small seeded generator, so a failing point is the same point on the next run. */
export function random(seed = 1): () => number {
  let s = seed;
  return () => {
    s = (s * 48271) % 2147483647;
    return s / 2147483647;
  };
}
