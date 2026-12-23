/**
 * The map behind the component, with a painter that draws nothing: what the pointer does while the
 * painter is still getting ready is not lost.
 */
import { describe, expect, it } from "vitest";
import type { StagePainter } from "@/lib/stage/gl/painter";
import { StageMap, type MapData } from "@/lib/stage/mapView";
import { physical } from "./stageHelpers";

const DATA: MapData = {
  mode: "state",
  states: null,
  overlay: null,
  match: null,
  lit: null,
  load: null,
  oldLayout: null,
  jobFacts: null,
};

/** Every method of a painter does nothing. */
const painter = new Proxy({} as Record<string, unknown>, {
  get: (made, name: string) => made[name] ?? (() => false),
}) as unknown as StagePainter;

describe("the set-up of the map", () => {
  it("keeps a zoom turned before the first picture", async () => {
    const { scene } = physical();
    const map = new StageMap(
      scene,
      scene.index,
      painter,
      DATA,
      null,
      {} as never,
      () => ({}) as never,
      {
        hover: () => undefined,
        drawn: () => undefined,
        loader: () => Promise.resolve(null),
        select: () => undefined,
        openNode: () => undefined,
      },
      () => true,
    );
    const done = map.setup(1600, 800, 1, 2);
    const ctl = map.controller!;
    const fit = ctl.view.k;
    const at = { x: 800, y: 400, id: 1, button: 0, shift: false, alt: false, ctrl: false, t: 1 };
    ctl.wheel(at, -500, 0);
    // The painter's tasks may fail on the empty theme: only the camera is asked about.
    await done.catch(() => undefined);
    expect(ctl.view.k).toBeCloseTo(fit * Math.E, 6);
    map.dispose();
  });
});
