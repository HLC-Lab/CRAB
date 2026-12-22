// The node tile as a clean card: a quiet surface, the state as a side stripe, a glyph and its word,
// the node name and one line of hardware. Drawn in css px over the tiles until the inside of the
// node comes in over it (a large cluster from `T_CARD`, a small one from `T_D`). Pure: no DOM.

import { NO_PROFILE, STATE_ORDER, UNKNOWN_BUCKET } from "@/lib/fabricIndex";
import type { View } from "@/lib/fabricMapView";
import { glyphPath } from "@/lib/fabricDrawNodes";
import { TILE_H, TILE_W } from "@/lib/fabricSceneLayout";
import type { LodWeights } from "@/lib/fabricSceneLod";
import { pickText } from "@/lib/fabricSceneNodeDraw";
import { jobColor } from "@/lib/fabricSceneOverlays";
import type { SceneDrawInput } from "@/lib/fabricSceneRender";
import type { NodeModel } from "@/lib/nodeLayout";

/** Which lines a card `tw` css px wide carries: the name first, then the state, then the hardware. */
export function cardLines(tw: number): { name: boolean; state: boolean; hardware: boolean } {
  return { name: tw >= 56, state: tw >= 84, hardware: tw >= 100 };
}

export function stateWord(code: number): string {
  return code === UNKNOWN_BUCKET ? "no state" : STATE_ORDER[code];
}

/** `2 × 200G, 1 × 25G`: the InfiniBand ports by rate. */
function fabricPorts(model: NodeModel): string {
  const counts = new Map<number, number>();
  for (const port of model.nics.flatMap((c) => c.ports)) {
    if (port.layer !== "InfiniBand" || port.rateMbps === null) continue;
    counts.set(port.rateMbps, (counts.get(port.rateMbps) ?? 0) + 1);
  }
  return [...counts].map(([rate, n]) => `${n} × ${rate / 1000}G`).join(", ");
}

/** The hardware line of a node whose inside is known, longest first: GPUs, fabric ports, cores. */
export function hardwareOfModel(model: NodeModel): string[] {
  const gpus =
    model.gpus.length === 0 ? "" : `${model.gpus.length} × ${model.gpus[0].name ?? "GPU"}`;
  const cores = model.domains.reduce((a, d) => a + d.cores, 0);
  const coreText = cores > 0 ? `${cores} cores` : "";
  const join = (...parts: string[]) => parts.filter((p) => p !== "").join(", ");
  return [join(gpus, fabricPorts(model), coreText), join(gpus, coreText), gpus || coreText];
}

/** The hardware line from Slurm alone: its CPU count is logical, so it says CPUs. */
export function hardwareOfProfile(profile: {
  gpus: number;
  gpu_type?: string | null;
  cpus?: number | null;
}): string[] {
  const type = profile.gpu_type?.replace(/_/g, " ").toUpperCase() ?? "GPU";
  const gpus = profile.gpus > 0 ? `${profile.gpus} × ${type}` : "";
  const cpus = profile.cpus === null ? "" : `${profile.cpus} CPUs`;
  return [[gpus, cpus].filter((p) => p !== "").join(", "), gpus || cpus];
}

export interface CardsInput {
  ctx: CanvasRenderingContext2D;
  input: SceneDrawInput;
  view: View;
  wt: LodWeights;
  /** How far the cards have come in, 0 to 1. */
  weight: number;
  /** The dimming of the lit path and of the traffic view, together. */
  dim: number;
  tileIds: number[];
  tileCount: number;
}

function hardwareOf(input: SceneDrawInput, node: number): string[] {
  const note = input.interiors?.hiddenNote(node) ?? "";
  if (note !== "") return [note, "hidden"];
  const model = input.interiors?.interiorOf(node)?.model;
  if (model !== undefined) return hardwareOfModel(model);
  const { scene } = input;
  const p = scene.index.profileOf[scene.nodes.host[node]];
  return p === NO_PROFILE ? [] : hardwareOfProfile(scene.index.profiles[p]);
}

/** Draw the cards of the visible tiles in css px (the context is in screen units). */
export function drawCards(c: CardsInput): void {
  const { ctx, input, view, wt, tileIds } = c;
  // The interior covers the card as it comes in; past that there is nothing to draw.
  if (c.weight < 0.01 || wt.E1 > 0.99 || c.tileCount === 0) return;
  const { scene, layout, colors, states, overlay } = input;
  const k = view.k;
  const w = TILE_W * k;
  const h = TILE_H * k;
  const lines = cardLines(w);
  const surface = c.weight * c.dim;
  // The words step back quickly, so the card and the interior never read over each other.
  const text = surface * (1 - Math.min(1, wt.E1 * 2.5));
  const stripe = Math.min(6, Math.max(3, 0.04 * w));
  const pad = w >= 100 ? 8 : w >= 70 ? 4 : 2;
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

    ctx.globalAlpha = surface;
    ctx.fillStyle = colors.frame;
    ctx.fillRect(x, y, w, h);
    ctx.globalAlpha = surface * (jobId !== 0 ? 0.16 : 0.05) * quiet;
    ctx.fillStyle = accent;
    ctx.fillRect(x, y, w, h);
    ctx.globalAlpha = surface * quiet;
    ctx.fillRect(x, y, stripe, h);
    ctx.globalAlpha = surface;
    ctx.strokeStyle = colors.frameBorder;
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);

    if (text < 0.02) continue;
    const left = x + stripe + pad;
    const room = x + w - pad - left;
    const say = (options: string[], size: number, ty: number, color: string, width = room) => {
      ctx.font = `${size}px ${colors.mono}`;
      ctx.fillStyle = color;
      const s = pickText(ctx, options, width);
      if (s !== null) ctx.fillText(s, left, ty);
    };
    ctx.globalAlpha = text * quiet;
    const nameSize = w >= 140 ? 12 : 11;
    const r = Math.min(5, Math.max(3, w * 0.035));
    // The glyph sits by the name once there is room for both, else in the bottom corner.
    const beside = room - 2 * r - 4;
    if (lines.name) {
      say([scene.hostOf(n)], nameSize, y + pad + 6, colors.text, lines.state ? beside : room);
    }
    if (lines.state) say([stateWord(code)], 11, y + pad + 22, colors.text2);
    if (lines.hardware) say(hardwareOf(input, n), 11, y + h - pad - 6, colors.text2);

    // The state's glyph: in a corner, clear of the name.
    const gx = x + w - pad - r;
    const gy = lines.state ? y + pad + 6 : y + h - pad - r;
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = accent;
    ctx.fillStyle = accent;
    for (const solid of [false, true]) {
      ctx.beginPath();
      glyphPath(ctx, code, gx, gy, r, solid);
      if (solid) ctx.fill();
      else ctx.stroke();
    }
  }
  ctx.restore();
}
