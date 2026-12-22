// The node tile of a small cluster as a calm card: a neutral surface from the page's tokens, the
// state as a side stripe plus a small glyph and its word, the node name, and a sketch of the
// hardware (a box per GPU, the cores and the memory as short bars against the biggest node of the
// cluster). Drawn in css px over the tiles, from the width where a tile is a card (`T_D`); the
// stripe stays when the interior of the node comes in, the text steps back. Pure: no DOM.

import { NO_PROFILE, STATE_ORDER, UNKNOWN_BUCKET } from "@/lib/fabricIndex";
import type { View } from "@/lib/fabricMapView";
import { glyphPath } from "@/lib/fabricDrawNodes";
import { TILE_H, TILE_W } from "@/lib/fabricSceneLayout";
import type { LodWeights } from "@/lib/fabricSceneLod";
import { memoryGbOf, memoryText } from "@/lib/fabricSceneGroups";
import { jobColor } from "@/lib/fabricSceneOverlays";
import type { SceneDrawInput } from "@/lib/fabricSceneRender";
import type { Scene } from "@/lib/fabricSceneModel";

/** The tile width in css px a card is laid out for; text and boxes scale from it. */
const DESIGN_W = 94;

const biggest = new WeakMap<Scene, { cpus: number; memoryGb: number }>();

function biggestOf(scene: Scene): { cpus: number; memoryGb: number } {
  const known = biggest.get(scene);
  if (known !== undefined) return known;
  let cpus = 1;
  let memoryGb = 1;
  for (const p of scene.index.profiles) {
    cpus = Math.max(cpus, p.cpus ?? 0);
    memoryGb = Math.max(memoryGb, memoryGbOf(p.memory_mb) ?? 0);
  }
  const made = { cpus, memoryGb };
  biggest.set(scene, made);
  return made;
}

/** The scale of a card's text and sketch: 1 at the design width, within 0.7 and 1.3. */
export function cardScale(tilePx: number): number {
  return Math.max(0.7, Math.min(1.3, tilePx / DESIGN_W));
}

export function stateWord(code: number): string {
  return code === UNKNOWN_BUCKET ? "no state" : STATE_ORDER[code];
}

export interface CardsInput {
  ctx: CanvasRenderingContext2D;
  input: SceneDrawInput;
  view: View;
  wt: LodWeights;
  /** The dimming of the lit path and of the traffic view, together. */
  dim: number;
  tileIds: number[];
  tileCount: number;
}

/** Draw the cards of the visible tiles in css px (the context is in screen units). */
export function drawCards(c: CardsInput): void {
  const { ctx, input, view, wt, tileIds } = c;
  if (wt.D < 0.01 || c.tileCount === 0) return;
  const { scene, layout, colors, states, overlay } = input;
  const k = view.k;
  const w = TILE_W * k;
  const h = TILE_H * k;
  const s = cardScale(w);
  const surface = wt.D * c.dim;
  // The text steps back quickly as the interior comes in, so the two never read over each other.
  const text = wt.D * (1 - Math.min(1, wt.E1 * 2.5)) * c.dim;
  const stripe = Math.max(3, 0.05 * w);
  const pad = 7 * s;
  const big = biggestOf(scene);
  ctx.save();
  ctx.lineCap = "round";
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  for (let i = 0; i < c.tileCount; i++) {
    const n = tileIds[i];
    const host = scene.nodes.host[n];
    const x = layout.nodes.x[n] * k + view.x;
    const y = layout.nodes.y[n] * k + view.y;
    const code = states === null ? UNKNOWN_BUCKET : states.codes[host];
    const jobId = overlay != null ? (overlay.colors[host] ?? 0) : 0;
    const accent = jobId !== 0 ? jobColor(colors, overlay!, jobId) : colors.states[code];
    const quiet = overlay != null && jobId === 0 ? 0.55 : 1;

    // Surface, border, side stripe (the stripe is the state, or the job when jobs are shown).
    ctx.globalAlpha = surface * 0.07 * quiet;
    ctx.fillStyle = colors.text;
    ctx.fillRect(x, y, w, h);
    if (jobId !== 0) {
      ctx.globalAlpha = surface * 0.16;
      ctx.fillStyle = accent;
      ctx.fillRect(x, y, w, h);
    }
    ctx.globalAlpha = surface * quiet;
    ctx.fillStyle = accent;
    ctx.fillRect(x, y, stripe, h);
    ctx.strokeStyle = colors.frameBorder;
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);

    if (text < 0.02) continue;
    const left = x + stripe + pad;
    ctx.globalAlpha = text * quiet;

    // Name, and the state's glyph at the right edge.
    ctx.font = `${11 * s}px ${colors.mono}`;
    ctx.fillStyle = colors.text;
    ctx.fillText(scene.hostOf(n), left, y + 11 * s);
    const r = 4 * s;
    const gx = x + w - pad - r;
    const gy = y + 11 * s;
    ctx.lineWidth = Math.max(1.2, 1.5 * s);
    ctx.strokeStyle = accent;
    ctx.fillStyle = accent;
    for (const solid of [false, true]) {
      ctx.beginPath();
      glyphPath(ctx, code, gx, gy, r, solid);
      if (solid) ctx.fill();
      else ctx.stroke();
    }
    if (w < 56) continue;

    // The state in a word under the name.
    ctx.font = `${9 * s}px ${colors.mono}`;
    ctx.fillStyle = colors.text2;
    ctx.fillText(stateWord(code), left, y + 21 * s);
    if (w < 70) continue;

    // Hardware: a box per GPU, then the cores and the memory against the biggest node.
    const p = scene.index.profileOf[host];
    if (p === NO_PROFILE) continue;
    const profile = scene.index.profiles[p];
    const room = x + w - pad - left;
    if (profile.gpus > 0) {
      const count = Math.min(profile.gpus, 8);
      const bw = Math.min(14 * s, (room - (count - 1) * 3 * s) / count);
      ctx.strokeStyle = colors.text2;
      ctx.fillStyle = colors.text2;
      ctx.lineWidth = 1;
      for (let g = 0; g < count; g++) {
        const bx = left + g * (bw + 3 * s);
        ctx.globalAlpha = text * 0.35 * quiet;
        ctx.fillRect(bx, y + 27 * s, bw, 6 * s);
        ctx.globalAlpha = text * 0.8 * quiet;
        ctx.strokeRect(bx + 0.5, y + 27 * s + 0.5, bw - 1, 6 * s - 1);
      }
    }
    const lines: Array<[string, number]> = [];
    if (profile.cpus != null) lines.push([`${profile.cpus} cores`, profile.cpus / big.cpus]);
    const gb = memoryGbOf(profile.memory_mb);
    if (gb != null) lines.push([memoryText(gb), gb / big.memoryGb]);
    lines.forEach(([label, share], li) => {
      const ly = y + h - (lines.length - li) * 10 * s + 3 * s;
      ctx.globalAlpha = text * quiet;
      ctx.font = `${9 * s}px ${colors.mono}`;
      ctx.fillStyle = colors.text2;
      const tw = ctx.measureText(label).width;
      ctx.fillText(label, left, ly);
      const trackX = left + tw + 5 * s;
      const trackW = x + w - pad - trackX;
      if (trackW < 10) return;
      ctx.fillStyle = colors.text2;
      ctx.globalAlpha = text * 0.16 * quiet;
      ctx.fillRect(trackX, ly - 1.5 * s, trackW, 3 * s);
      ctx.globalAlpha = text * 0.5 * quiet;
      ctx.fillRect(trackX, ly - 1.5 * s, trackW * Math.max(0.04, Math.min(1, share)), 3 * s);
    });
  }
  ctx.restore();
}
