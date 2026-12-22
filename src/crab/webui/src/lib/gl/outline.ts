// The outline of the hovered and of the pinned thing: a rectangle round a node, leaf, switch or
// island, a thicker curve along a pair of switches.

import { linkPieces } from "@/lib/fabricSceneLink";
import type { FabColors } from "@/lib/fabricDrawColors";
import type { SceneGeo } from "@/lib/fabricSceneGeo";
import type { SceneTarget } from "@/lib/fabricSceneHit";
import { TILE_H, TILE_W, type SceneLayout } from "@/lib/fabricSceneLayout";
import { parseColor, type Rgba } from "@/lib/gl/color";
import { CURVE_FLOATS, RECT_FLOATS, type Layer } from "@/lib/gl/geometry";
import { CURVE_BYTES, RECT_BYTES, setCurve, setRect, type Extra } from "@/lib/gl/paint";

type Box = [number, number, number, number];

function boxOf(
  layout: SceneLayout,
  geo: SceneGeo,
  t: SceneTarget,
): { box: Box; pad: number } | null {
  if (t.kind === "node") {
    const n = geo.nodeOfHost[t.node];
    return n < 0 ? null : { box: [layout.nodes.x[n], layout.nodes.y[n], TILE_W, TILE_H], pad: 1.5 };
  }
  if (t.kind === "switch") {
    const { sw } = layout;
    return { box: [sw.x[t.sw], sw.y[t.sw], sw.w[t.sw], sw.h[t.sw]], pad: 2.5 };
  }
  if (t.kind === "leaf" || t.kind === "group") {
    const i = t.kind === "leaf" ? geo.leafOfGroup[t.group] : geo.islandOfGroup[t.group];
    if (i < 0) return null;
    const r = t.kind === "leaf" ? geo.leafBox[i] : geo.islandRect[i];
    return { box: [r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0], pad: t.kind === "leaf" ? 2.5 : 0.5 };
  }
  return null;
}

function layerOf(data: number[], floats: number): Layer {
  const n = data.length / floats;
  return { n, data: Float32Array.from(data), ids: new Int32Array(n), entity: "none" };
}

export function outlineRects(
  layout: SceneLayout,
  geo: SceneGeo,
  colors: FabColors,
  hover: SceneTarget | null,
  pinned: SceneTarget | null,
): { rects: Extra; curves: Extra } {
  const rects: number[] = [];
  const styles: [Rgba, number, number][] = [];
  const curves: number[] = [];
  const lines: Rgba[] = [];
  const add = (t: SceneTarget | null, color: Rgba, width: number) => {
    if (t === null) return;
    if (t.kind === "pair") {
      const p = geo.pair;
      const i = t.pair;
      for (const piece of linkPieces(p.x1[i], p.y1[i], p.x2[i], p.y2[i], p.route[i])) {
        curves.push(...piece, width + 0.5, 0, 0, 0, 0, 0);
        lines.push(color);
      }
      return;
    }
    const found = boxOf(layout, geo, t);
    if (found === null) return;
    rects.push(...found.box, 0);
    styles.push([color, width, found.pad]);
  };
  add(pinned, parseColor(colors.select), 2);
  add(hover, parseColor(colors.hover), 1.5);
  const rectBytes = new Uint8Array(styles.length * RECT_BYTES);
  styles.forEach(([color, width, pad], i) =>
    setRect(rectBytes, i, [0, 0, 0, 0], color, width, false, pad),
  );
  const curveBytes = new Uint8Array(lines.length * CURVE_BYTES);
  lines.forEach((color, i) => setCurve(curveBytes, i, color));
  return {
    rects: { layer: layerOf(rects, RECT_FLOATS), bytes: rectBytes },
    curves: { layer: layerOf(curves, CURVE_FLOATS), bytes: curveBytes },
  };
}
