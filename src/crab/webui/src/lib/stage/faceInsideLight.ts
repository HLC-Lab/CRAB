// Pointing inside an open node: which part is under a point, and what lights with it. Pure: no DOM.

import type { Info, PartCard } from "@/lib/stage/faceInsideDrawing";
import type { FacePart } from "@/lib/stage/types";

const infos = new WeakMap<readonly FacePart[], Info>();

/** Keep what pointing at a drawing needs, beside its parts. */
export function remember(parts: readonly FacePart[], info: Info): void {
  infos.set(parts, info);
}

/** The id of the part under a point of the tile (0..1 across, 0..1 down), the smallest wins. */
export function partAt(parts: readonly FacePart[], u: number, v: number): string | null {
  const info = infos.get(parts);
  if (info === undefined) return null;
  let found: string | null = null;
  let area = Infinity;
  for (const p of parts) {
    if (p.type !== "box" || !info.cards.has(p.id)) continue;
    if (u < p.x || u > p.x + p.w || v < p.y || v > p.y + p.h) continue;
    if (p.w * p.h < area) {
      area = p.w * p.h;
      found = p.id;
    }
  }
  return found;
}

export interface PartLines extends PartCard {
  /** The ids of every part of the drawing that lights: boxes, words and wires. */
  ids: Set<string>;
}

/**
 * What lights when a part is pointed at: itself, its wires, what they reach, and through a PCIe
 * switch the parts on the other side with their cables. With it, the part's card.
 */
export function linesOf(parts: readonly FacePart[], id: string): PartLines | null {
  const info = infos.get(parts);
  const card = info?.cards.get(id);
  if (info === undefined || card === undefined) return null;
  // The title block never steps back: the node stays named while a part of it is pointed at.
  const owners = new Set<string>([id, "head"]);
  const wires = new Set<string>();
  /** Light every wire of `part` whose other end passes, and give those ends back. */
  const follow = (part: string, keep: (other: string) => boolean = () => true): string[] => {
    const out: string[] = [];
    for (const e of info.edges) {
      const other = e.from === part ? e.to : e.to === part ? e.from : null;
      if (other === null || !keep(other)) continue;
      wires.add(e.wire);
      owners.add(other);
      out.push(other);
    }
    return out;
  };
  const cables = (part: string) => follow(part, (other) => other === "leaf");
  const domain = (numa: string) => {
    owners.add(numa);
    owners.add(numa.replace("numa", "mem"));
    follow(numa);
  };

  if (/^(numa|mem)\d+$/.test(id)) domain(id.replace("mem", "numa"));
  else if (id.startsWith("socket")) {
    follow(id);
    for (const numa of info.sockets.get(id) ?? []) domain(numa);
  } else if (id.startsWith("sw")) {
    for (const member of follow(id)) cables(member);
  } else {
    for (const next of follow(id)) {
      if (!next.startsWith("sw")) continue;
      for (const other of follow(next, (o) => o !== id)) cables(other);
    }
  }

  const ids = new Set<string>(wires);
  for (const p of parts) {
    // A wire's words go with the wire, every other piece with its part.
    if (owners.has(p.id.split(":")[0]) || wires.has(p.id.replace(/:label$/, ""))) ids.add(p.id);
  }
  const nvlink = [...wires].some((w) => /^wire:gpu\d+:(gpu\d+|nvsw)$/.test(w));
  if (nvlink || id === "nvsw") ids.add("nvlink:title");
  return { ...card, ids };
}
