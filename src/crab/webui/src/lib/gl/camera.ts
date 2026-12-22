// The camera as shader uniforms. The point of the world at the stage's top-left corner is split into
// a float32 and what the float32 lost: the shader subtracts both from a world position, so the
// screen position stays exact at deep zoom, where `world * k + pan` would cancel to noise.

import type { View } from "@/lib/fabricMapView";

export interface CameraUniforms {
  hi: [number, number];
  lo: [number, number];
  k: number;
}

export function cameraOf(view: View): CameraUniforms {
  const x = -view.x / view.k;
  const y = -view.y / view.k;
  const hx = Math.fround(x);
  const hy = Math.fround(y);
  return { hi: [hx, hy], lo: [x - hx, y - hy], k: view.k };
}
