// How the camera keeps moving after the input: the wheel and the zoom keys glide to their scale, a
// released drag and the arrow keys coast to a stop. Frame-rate independent and pure.

/** Time constant of the zoom glide: two thirds of a notch shows in the first frame. */
export const GLIDE_TAU = 14;
/** Time constant of a coast: it travels `velocity * COAST_TAU` px in all. */
export const COAST_TAU = 160;
/** Below this speed (px per ms) a coast ends. */
const COAST_MIN = 0.03;
/** A release is measured over the pointer's last moves, this far back (ms). */
const RELEASE_WINDOW = 90;
/** A pointer that rested this long before the release throws nothing. */
const RELEASE_STILL = 60;

export interface Velocity {
  vx: number;
  vy: number;
}

export interface PointerSample {
  x: number;
  y: number;
  t: number;
}

/** One frame of the zoom: the scale after `dt` ms, exactly `target` once it is as good as there. */
export function glideScale(k: number, target: number, dt: number): number {
  const next = k * Math.pow(target / k, 1 - Math.exp(-dt / GLIDE_TAU));
  return Math.abs(Math.log(target / next)) < 0.004 ? target : next;
}

/** One frame of a coast: how far to move, and the speed left (null when it has ended). */
export function coastFrame(
  v: Velocity,
  dt: number,
): { dx: number; dy: number; left: Velocity | null } {
  const keep = Math.exp(-dt / COAST_TAU);
  const left = { vx: v.vx * keep, vy: v.vy * keep };
  const ended = Math.hypot(left.vx, left.vy) < COAST_MIN;
  // The last frame covers what was still to come, so the total does not depend on the frame rate.
  const share = COAST_TAU * (ended ? 1 : 1 - keep);
  return { dx: v.vx * share, dy: v.vy * share, left: ended ? null : left };
}

/** The speed a released drag had, or null when the pointer had stopped. */
export function releaseVelocity(samples: PointerSample[], now: number): Velocity | null {
  const last = samples[samples.length - 1];
  if (last === undefined || now - last.t > RELEASE_STILL) return null;
  const first = samples.find((s) => last.t - s.t <= RELEASE_WINDOW) ?? last;
  const span = last.t - first.t;
  if (span <= 0) return null;
  const v = { vx: (last.x - first.x) / span, vy: (last.y - first.y) / span };
  return Math.hypot(v.vx, v.vy) < COAST_MIN * 4 ? null : v;
}
