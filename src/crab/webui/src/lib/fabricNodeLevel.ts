// The node level of the fabric map: one level below a leaf, where the map's area shows the inside
// of one node under its leaf switch. This is the small state machine of that level and the zoom
// path it reads: "Fabric / lab / GPU island 4 / leaf 4.3 / node6487". The level lives in the URL
// as `?node=HOST` on the page (and in the workspace on the picker); this module only says what a
// level change means. Pure: no Vue, no DOM.

import { chainOf, type FabricIndex } from "@/lib/fabricIndex";
import { groupLabel } from "@/lib/fabricNames";
import type { ZoomCrumb } from "@/lib/fabricZoomPath";

/** The map level (the zoomed group view, whatever its depth), or one node's interior. */
export type MapLevel = { kind: "map"; zoom?: number | null } | { kind: "node"; host: string };

export type LevelEvent =
  /** A node is opened: double-click, Enter, or zooming right in on it. */
  | { type: "enter"; host: string }
  /** Esc, or the Close button. */
  | { type: "leave" }
  /** A crumb of the path: leave the node and zoom the map to that group (null: the whole map). */
  | { type: "crumb"; group: number | null };

export function nextLevel(level: MapLevel, event: LevelEvent): MapLevel {
  switch (event.type) {
    case "enter":
      return { kind: "node", host: event.host };
    case "leave":
      return level.kind === "node" ? { kind: "map" } : level;
    case "crumb":
      return { kind: "map", zoom: event.group };
  }
}

/** The open node's host name, or null on the map level. */
export function nodeLevelOf(level: MapLevel): string | null {
  return level.kind === "node" ? level.host : null;
}

/** The groups from the top down to a node's leaf, then the node: the path of the node level. */
export function nodeCrumbs(index: FabricIndex, host: string, hint: string | null): ZoomCrumb[] {
  const at = index.indexOf.get(host);
  const path: ZoomCrumb[] = [];
  if (at !== undefined) {
    for (const group of chainOf(index, at).reverse()) {
      const label = groupLabel(index, group, hint);
      if (label !== "") path.push({ group, label });
    }
  }
  path.push({ group: -1, label: host, node: host });
  return path;
}

/** What the header's path shows: the zoomed groups, or the way down to the open node. */
export function levelCrumbs(
  zoomed: ZoomCrumb[],
  host: string | null,
  index: FabricIndex | null,
  hint: string | null,
): ZoomCrumb[] {
  if (host === null || index === null) return zoomed;
  return nodeCrumbs(index, host, hint);
}
