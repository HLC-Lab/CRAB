// Drawing the node interior inside the scene map's tiles (LOD E): the socket / NUMA cells, memory,
// core grids, GPUs, NVLink mesh or NVSwitch bar, PCIe lines, NICs and their wires to the leaf
// anchor, and disks, all inside the tile's own rectangle in world units. Text is drawn in screen
// space by `drawInteriorText` so it stays at a readable size. Pure: no DOM, only canvas calls.

import type { FabColors } from "@/lib/fabricDrawColors";
import type { View } from "@/lib/fabricMapView";
import { TILE_H, TILE_W, type SceneLayout } from "@/lib/fabricSceneLayout";
import type { Scene } from "@/lib/fabricSceneModel";
import type { LodWeights } from "@/lib/fabricSceneLod";
import { diskLabel, formatKb } from "@/lib/nodeLayout";
import type { Interior, NodeBox } from "@/lib/fabricSceneNode";
import { interiorWeights } from "@/lib/fabricSceneNode";
import type { NodeInteriors } from "@/lib/fabricSceneNodeKinds";

export interface InteriorFrame {
  ctx: CanvasRenderingContext2D;
  scene: Scene;
  layout: SceneLayout;
  colors: FabColors;
  view: View;
  width: number;
  height: number;
  wt: LodWeights;
  dim: number;
  interiors: NodeInteriors | null;
  hoverPart?: { node: number; id: string } | null;
  tileIds: number[];
  tileCount: number;
}

interface Palette {
  socket: string;
  cell: string;
  core: string;
  mem: string;
  gpu: string;
  nvlink: string;
  nic: string;
  wire: string;
  pcie: string;
  disk: string;
  textOnChip: string;
  textOnNic: string;
  textOnMem: string;
  textOnCore: string;
}

function isLight(bg: string): boolean {
  const m = /^#([0-9a-f]{6})$/i.exec(bg.trim());
  if (m === null) return false;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.55;
}

function paletteFor(colors: FabColors): Palette {
  if (isLight(colors.bg)) {
    return {
      socket: "rgba(255,255,255,0.82)",
      cell: "rgba(80,110,170,0.22)",
      core: "rgba(70,110,190,0.6)",
      mem: "rgba(40,150,110,0.72)",
      gpu: "#2faa73",
      nvlink: "#c28a00",
      nic: "#3d6fd6",
      wire: "rgba(50,80,190,0.9)",
      pcie: "rgba(60,70,110,0.5)",
      disk: "rgba(180,186,208,0.9)",
      textOnChip: "#ffffff",
      textOnNic: "#ffffff",
      textOnMem: "#ffffff",
      textOnCore: "#10204a",
    };
  }
  return {
    socket: "rgba(20,26,40,0.72)",
    cell: "rgba(70,100,160,0.32)",
    core: "rgba(150,190,250,0.6)",
    mem: "rgba(110,200,160,0.72)",
    gpu: "#4cc08a",
    nvlink: "#e8c25a",
    nic: "#7aa7ff",
    wire: "rgba(140,170,240,0.9)",
    pcie: "rgba(190,200,230,0.5)",
    disk: "rgba(120,130,165,0.9)",
    textOnChip: "#06210f",
    textOnNic: "#08183a",
    textOnMem: "#04150e",
    textOnCore: "#dbe7ff",
  };
}

interface TileInterior {
  n: number;
  x: number;
  y: number;
  interior: Interior;
}

function strokePolyline(
  ctx: CanvasRenderingContext2D,
  seg: number[],
  ox: number,
  oy: number,
): void {
  if (seg.length < 4) return;
  ctx.moveTo(ox + seg[0], oy + seg[1]);
  for (let i = 2; i < seg.length; i += 2) ctx.lineTo(ox + seg[i], oy + seg[i + 1]);
}

/** Draw the shapes of every visible node's interior in world units (the engine's transform). */
export function drawInteriors(f: InteriorFrame): void {
  const { ctx, wt, interiors, layout } = f;
  if (interiors === null || f.tileCount === 0) return;
  const w1 = wt.E1 * f.dim;
  const w2 = wt.E2 * f.dim;
  if (w1 < 0.01) return;
  const pal = paletteFor(f.colors);
  const hair = 1 / f.view.k;
  const tiles: TileInterior[] = [];
  for (let i = 0; i < f.tileCount; i++) {
    const n = f.tileIds[i];
    const interior = interiors.interiorOf(n);
    if (interior !== null) {
      tiles.push({ n, x: layout.nodes.x[n], y: layout.nodes.y[n], interior });
    }
  }
  if (tiles.length === 0) return;
  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  // Sockets as the plate under the NUMA domains.
  if (w1 > 0.01) {
    ctx.globalAlpha = w1 * 0.9;
    ctx.fillStyle = pal.socket;
    ctx.beginPath();
    for (const t of tiles) {
      const ch = t.interior.chassis;
      ctx.rect(t.x + ch.x, t.y + ch.y, ch.w, ch.h);
    }
    ctx.fill();
  }
  // Chassis outline.
  ctx.globalAlpha = w1;
  ctx.strokeStyle = f.colors.frameBorder;
  ctx.lineWidth = Math.max(0.05, 1 * hair);
  ctx.beginPath();
  for (const t of tiles) {
    const ch = t.interior.chassis;
    ctx.rect(t.x + ch.x, t.y + ch.y, ch.w, ch.h);
  }
  ctx.stroke();

  // NUMA cells.
  if (w1 > 0.01) {
    ctx.globalAlpha = w1;
    ctx.fillStyle = pal.cell;
    ctx.beginPath();
    for (const t of tiles) {
      for (const d of t.interior.domains) ctx.rect(t.x + d.x, t.y + d.y, d.w, d.h);
    }
    ctx.fill();
    // Memory strips.
    ctx.fillStyle = pal.mem;
    ctx.beginPath();
    for (const t of tiles) {
      for (const d of t.interior.domains) {
        const m = d.mem;
        ctx.rect(t.x + m.x, t.y + m.y, m.w, m.h);
      }
    }
    ctx.fill();
  }

  // Cores (E2).
  if (w2 > 0.01) {
    ctx.globalAlpha = w2;
    ctx.fillStyle = pal.core;
    ctx.beginPath();
    for (const t of tiles) {
      for (const d of t.interior.domains) {
        for (const c of d.cores) {
          ctx.rect(t.x + c.x, t.y + c.y, Math.max(c.w, 0.5 * hair), Math.max(c.h, 0.5 * hair));
        }
      }
    }
    ctx.fill();
  }

  // PCIe and cross-socket links, then NVLink.
  if (w2 > 0.01) {
    ctx.globalAlpha = w2 * 0.85;
    ctx.strokeStyle = pal.pcie;
    ctx.lineWidth = Math.max(0.045, 1.1 * hair);
    ctx.beginPath();
    for (const t of tiles) {
      for (const l of t.interior.links) {
        if (l.kind !== "pcie") continue;
        for (const s of l.segs) strokePolyline(ctx, s, t.x, t.y);
      }
    }
    ctx.stroke();
    ctx.setLineDash([Math.max(0.1, 3 * hair), Math.max(0.08, 2.5 * hair)]);
    ctx.beginPath();
    for (const t of tiles) {
      for (const l of t.interior.links) {
        if (l.kind !== "numa") continue;
        for (const s of l.segs) strokePolyline(ctx, s, t.x, t.y);
      }
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // NVSwitch bar.
    ctx.fillStyle = pal.nvlink;
    ctx.beginPath();
    let anySw = false;
    for (const t of tiles) {
      const sw = t.interior.nvswitch;
      if (sw === null) continue;
      ctx.rect(t.x + sw.x, t.y + sw.y, sw.w, sw.h);
      anySw = true;
    }
    if (anySw) ctx.fill();

    // NVLink mesh.
    ctx.strokeStyle = pal.nvlink;
    ctx.lineWidth = Math.max(0.075, 1.7 * hair);
    ctx.beginPath();
    for (const t of tiles) {
      for (const l of t.interior.links) {
        if (l.kind !== "nvlink") continue;
        for (const s of l.segs) strokePolyline(ctx, s, t.x, t.y);
      }
    }
    ctx.stroke();
  }

  // GPUs.
  if (w1 > 0.01) {
    ctx.globalAlpha = w1;
    ctx.fillStyle = pal.gpu;
    ctx.beginPath();
    for (const t of tiles) {
      for (const g of t.interior.gpus) {
        if (g === undefined) continue;
        ctx.rect(t.x + g.x, t.y + g.y, g.w, g.h);
      }
    }
    ctx.fill();
    // NICs.
    ctx.fillStyle = pal.nic;
    ctx.beginPath();
    for (const t of tiles) {
      for (const n of t.interior.nics) ctx.rect(t.x + n.x, t.y + n.y, n.w, n.h);
    }
    ctx.fill();
  }

  // Wires from the NIC ports to the leaf anchor (E2).
  if (w2 > 0.01) {
    ctx.globalAlpha = w2;
    ctx.strokeStyle = pal.wire;
    ctx.lineWidth = Math.max(0.085, 1.5 * hair);
    ctx.beginPath();
    for (const t of tiles) {
      for (const w of t.interior.wires) {
        if (w.layer !== "ib") continue;
        const pts = w.points;
        if (pts.length === 0) continue;
        ctx.moveTo(t.x + pts[0][0], t.y + pts[0][1]);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(t.x + pts[i][0], t.y + pts[i][1]);
      }
    }
    ctx.stroke();
    // Ethernet and other ports end at their own edge, dashed.
    ctx.setLineDash([Math.max(0.1, 3 * hair), Math.max(0.08, 2 * hair)]);
    ctx.strokeStyle = pal.wire;
    ctx.globalAlpha = w2 * 0.7;
    ctx.beginPath();
    for (const t of tiles) {
      for (const w of t.interior.wires) {
        if (w.layer === "ib") continue;
        const pts = w.points;
        if (pts.length === 0) continue;
        ctx.moveTo(t.x + pts[0][0], t.y + pts[0][1]);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(t.x + pts[i][0], t.y + pts[i][1]);
      }
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // Port ticks on the NICs' top edge.
    ctx.globalAlpha = w2;
    ctx.fillStyle = pal.wire;
    ctx.beginPath();
    for (const t of tiles) {
      const model = t.interior.model;
      model.nics.forEach((c, i) => {
        const n = t.interior.nics[i];
        if (n === undefined) return;
        const k = Math.max(1, c.ports.length);
        const pw = Math.max((n.w / k) * 0.35, 0.6 * hair);
        for (let p = 0; p < k; p++) {
          const px = n.x + (n.w * (p + 0.5)) / k - pw / 2;
          ctx.rect(t.x + px, t.y + n.y - 1.6 * hair, pw, 1.8 * hair);
        }
      });
    }
    ctx.fill();

    // Disks.
    ctx.globalAlpha = w2;
    ctx.fillStyle = pal.disk;
    ctx.strokeStyle = f.colors.frameBorder;
    ctx.lineWidth = Math.max(0.04, 0.9 * hair);
    ctx.beginPath();
    for (const t of tiles) {
      for (const d of t.interior.disks) ctx.rect(t.x + d.x, t.y + d.y, d.w, d.h);
    }
    ctx.fill();
    ctx.stroke();
  }

  // A hovered part gets a bright outline.
  const hover = f.hoverPart ?? null;
  if (hover !== null && w2 > 0.01) {
    const t = tiles.find((x) => f.scene.nodes.host[x.n] === hover.node);
    if (t !== undefined) {
      const box = partBox(t.interior, hover.id);
      if (box !== null) {
        ctx.globalAlpha = 1;
        ctx.strokeStyle = f.colors.hover;
        ctx.lineWidth = Math.max(0.08, 2 * hair);
        ctx.strokeRect(t.x + box.x - hair, t.y + box.y - hair, box.w + 2 * hair, box.h + 2 * hair);
      }
    }
  }
  ctx.restore();
  ctx.globalAlpha = 1;
  void TILE_W;
  void TILE_H;
}

function partBox(interior: Interior, id: string): NodeBox | null {
  if (id.startsWith("gpu")) {
    const key = id.slice(3);
    const g = interior.gpus.find(
      (x, i) => x !== undefined && (String(x.index) === key || String(i) === key),
    );
    return g ?? null;
  }
  if (id.startsWith("nic")) {
    const key = id.slice(3);
    return interior.nics.find((x, i) => String(x.index) === key || String(i) === key) ?? null;
  }
  if (id.startsWith("numa")) {
    const key = id.slice(4);
    return interior.domains.find((x, i) => String(x.id) === key || String(i) === key) ?? null;
  }
  if (id === "nvsw") return interior.nvswitch;
  if (id.startsWith("disk")) return interior.disks[Number(id.slice(4))] ?? null;
  return null;
}

function pickText(ctx: CanvasRenderingContext2D, options: string[], room: number): string | null {
  for (const t of options) {
    if (t !== "" && ctx.measureText(t).width <= room) return t;
  }
  return null;
}

function rateShort(mbps: number | null): string {
  if (mbps === null) return "?";
  return mbps >= 1000 ? `${Math.round(mbps / 1000)}G` : `${mbps}M`;
}

/** The interior text of big tiles, in css px over the map: labels, rates, memory, disks, hidden note. */
export function drawInteriorText(
  ctx: CanvasRenderingContext2D,
  f: Omit<InteriorFrame, "ctx" | "wt"> & { wt: LodWeights; dpr: number },
): void {
  const { interiors, layout, view, colors, wt } = f;
  if (interiors === null || f.tileCount === 0) return;
  if (wt.E2 < 0.02 && wt.E1 < 0.02) return;
  const k = view.k;
  const tw = TILE_W * k;
  const iw = interiorWeights(tw);
  const pal = paletteFor(colors);
  const toX = (x: number) => x * k + view.x;
  const toY = (y: number) => y * k + view.y;
  ctx.save();
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";

  // Hidden notes on plain tiles (LOD E, not only when the text weight is up yet).
  if (wt.E1 > 0.05 && f.tileCount < 500) {
    const font = Math.max(7, Math.min(12, tw * 0.06));
    ctx.font = `${font}px ${colors.mono}`;
    ctx.globalAlpha = wt.E1 * f.dim;
    ctx.fillStyle = colors.text;
    for (let i = 0; i < f.tileCount; i++) {
      const n = f.tileIds[i];
      if (interiors.interiorOf(n) !== null) continue;
      const note = interiors.hiddenNote(n);
      if (note === "") continue;
      const x = layout.nodes.x[n];
      const y = layout.nodes.y[n];
      const cx = toX(x + TILE_W / 2);
      const cy = toY(y + (TILE_H - 1.5) / 2);
      if (cx < -tw || cx > f.width + tw || cy < -20 || cy > f.height + 20) continue;
      // One line; shrink only down to the 7 px floor, otherwise clip to the tile width.
      const room = tw - 6;
      if (ctx.measureText(note).width <= room) ctx.fillText(note, cx, cy);
      else ctx.fillText(note, cx, cy, room);
    }
  }

  if (iw.text < 0.02 || wt.E2 < 0.02 || f.tileCount > 120) {
    ctx.restore();
    return;
  }
  const size = iw.font;
  ctx.font = `${size}px ${colors.mono}`;
  ctx.globalAlpha = iw.text;
  const lineGap = size * 1.15;

  for (let q = 0; q < f.tileCount; q++) {
    const n = f.tileIds[q];
    const interior = interiors.interiorOf(n);
    if (interior === null) continue;
    const tx = layout.nodes.x[n];
    const ty = layout.nodes.y[n];
    const model = interior.model;
    // Skip tiles off screen.
    const sx0 = toX(tx);
    const sy0 = toY(ty);
    if (sx0 + tw < -4 || sx0 > f.width + 4 || sy0 + TILE_H * k < -4 || sy0 > f.height + 4) continue;

    // NUMA memory strip text.
    interior.domains.forEach((d, di) => {
      const dom = model.domains[di];
      if (dom === undefined) return;
      const cores = dom.cores;
      const mem = dom.memKb !== null ? formatKb(dom.memKb) : "";
      const opts = [
        `NUMA ${dom.id} · ${cores} cores${mem ? ` · ${mem}` : ""}`,
        `NUMA ${dom.id} · ${cores}c${mem ? ` · ${mem}` : ""}`,
        `N${dom.id} · ${cores}c`,
        `N${dom.id}`,
      ];
      const room = d.mem.w * k - 3;
      const txt = pickText(ctx, opts, room);
      if (txt !== null) {
        ctx.fillStyle = pal.textOnMem;
        ctx.fillText(txt, toX(tx + d.mem.x + d.mem.w / 2), toY(ty + d.mem.y + d.mem.h / 2));
      }
    });

    // GPU labels and, when the box has room, a second line with the model / memory.
    interior.gpus.forEach((g, gi) => {
      if (g === undefined) return;
      const part = model.gpus[gi];
      const name = part?.name ?? "";
      const mem =
        part?.memMib !== null && part?.memMib !== undefined
          ? `${Math.round(part.memMib / 1024)}G`
          : "";
      const room = g.w * k - 3;
      const label = pickText(ctx, [`GPU${g.index}`, `G${g.index}`], room);
      if (label === null) return;
      const cy = toY(ty + g.y + g.h / 2);
      ctx.fillStyle = pal.textOnChip;
      if (g.h * k >= size * 2.7 && (name !== "" || mem !== "")) {
        const second = pickText(ctx, [`${name}${mem ? ` ${mem}` : ""}`, mem], room);
        if (second !== null) {
          ctx.fillText(label, toX(tx + g.x + g.w / 2), cy - lineGap * 0.45);
          ctx.fillText(second, toX(tx + g.x + g.w / 2), cy + lineGap * 0.55);
          return;
        }
      }
      ctx.fillText(label, toX(tx + g.x + g.w / 2), cy);
    });

    // NIC labels: a rate per card when its slice has room, else a short layer tag.
    interior.nics.forEach((nbox, ni) => {
      const card = model.nics[ni];
      if (card === undefined) return;
      const room = nbox.w * k - 2;
      const rate = rateShort(card.ports[0]?.rateMbps ?? null);
      const layer =
        card.ports[0]?.layer === "Ethernet"
          ? "Eth"
          : card.ports[0]?.layer === "InfiniBand"
            ? "IB"
            : "";
      const opts = [rate, `${rate}${layer ? ` ${layer}` : ""}`, layer];
      const txt = pickText(ctx, opts, room);
      if (txt === null) return;
      ctx.fillStyle = pal.textOnNic;
      ctx.fillText(txt, toX(tx + nbox.x + nbox.w / 2), toY(ty + nbox.y + nbox.h / 2));
    });

    // NVSwitch bar label.
    if (interior.nvswitch !== null) {
      const sw = interior.nvswitch;
      const txt = pickText(ctx, ["NVSwitch", "NVS"], sw.w * k - 4);
      if (txt !== null) {
        ctx.fillStyle = colors.bg;
        ctx.fillText(txt, toX(tx + sw.x + sw.w / 2), toY(ty + sw.y + sw.h / 2));
      }
    }

    // Disk labels.
    interior.disks.forEach((db, di) => {
      const disk = model.disks[di];
      if (disk === undefined) return;
      const full = diskLabel(disk);
      const room = db.w * k - 4;
      const txt = pickText(ctx, [full, disk.name, ""], room);
      if (txt === null || txt === "") return;
      ctx.fillStyle = colors.text;
      ctx.fillText(txt, toX(tx + db.x + db.w / 2), toY(ty + db.y + db.h / 2));
    });
  }
  ctx.restore();
  ctx.globalAlpha = 1;
}
