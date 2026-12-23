import type { Fabric } from "@/api/types";

// The old map draws a dragonfly from `links`, which the engine no longer sends (it says `joins`,
// with no count of its own). Its specs add the all-pairs links themselves until that map goes.
export function withGlobalLinks(fabric: Fabric): Fabric {
  if (fabric.layout_hint !== "dragonfly" || (fabric.links?.length ?? 0) > 0) return fabric;
  const cells = fabric.groups.filter((g) => g.level === 1).map((g) => g.id);
  const links = cells.flatMap((a, i) =>
    cells.slice(i + 1).map((b) => ({ a, b, kind: "global", mult: 1, source: "preset" })),
  );
  return { ...fabric, links };
}
