// The words of the fabric map: the hover card, the one-line summary, the mapping from a fabric to
// layout input, and the rows and keys of the group list (the map's keyboard twin).

import { countOf } from "@/lib/plural";
import type { Fabric } from "@/api/types";
import {
  BUCKET_COUNT,
  NO_PROFILE,
  STATE_ORDER,
  UNKNOWN_BUCKET,
  chainOf,
  type AppliedStates,
  type FabricIndex,
} from "@/lib/fabricIndex";
import { type FabricLayout, type LayoutCable, type LayoutInput } from "@/lib/fabricLayout";
import { groupTitle, layoutHint, levelNoun } from "@/lib/fabricNames";
import { coreSpreadNote, coreWiring } from "@/lib/fabricCoreWiring";
import { bundleCard, kindRows, nodeLinkRows, upLinksText } from "@/lib/fabricPhysical";
import { cablesOfNode } from "@/lib/nodeCables";
import { compressHostlist } from "@/lib/hostlist";
import { NodeSelection, type IndexRange } from "@/lib/selection";
import { cacheOf, type HoverTarget } from "@/lib/fabricMapHit";

export interface CardRow {
  label: string;
  value: string;
  /** The raw switch id behind a display name in `value`, drawn muted beside it. */
  muted?: string;
  /** A state bucket code when the row counts nodes in that state: the card draws its swatch. */
  swatch?: number;
}

export interface HoverCard {
  kind: HoverTarget["kind"];
  title: string;
  /** The raw id of the group when `title` is a display name for it; else empty. */
  titleId?: string;
  subtitle: string;
  rows: CardRow[];
  /** Compact hostlist of the nodes under a leaf or group; empty when there are too many to list. */
  hosts: string;
}

const HOSTLIST_LIMIT = 3000;

export function stateName(code: number): string {
  return code === UNKNOWN_BUCKET ? "unknown" : STATE_ORDER[code];
}

export function leavesUnder(index: FabricIndex, group: number): number {
  const g = index.groups[group];
  if (g.level === 0) return 1;
  let total = 0;
  for (const child of g.children) total += leavesUnder(index, child);
  return total;
}

export function hostsOf(
  index: FabricIndex,
  ranges: ReadonlyArray<IndexRange>,
  count: number,
): string {
  if (count === 0 || count > HOSTLIST_LIMIT) return "";
  const names: string[] = [];
  for (const [start, end] of ranges)
    for (let node = start; node < end; node++) names.push(index.hosts[node]);
  return compressHostlist(names);
}

export function countRows(
  index: FabricIndex,
  states: AppliedStates | null,
  group: number,
): CardRow[] {
  if (states === null) return [{ label: "state", value: "not loaded" }];
  const rows: CardRow[] = [];
  for (let b = 0; b < BUCKET_COUNT; b++) {
    const n = states.counts[group * BUCKET_COUNT + b];
    if (n > 0) rows.push({ label: stateName(b), value: String(n), swatch: b });
  }
  void index;
  return rows;
}

function profileText(index: FabricIndex, node: number): string {
  const p = index.profileOf[node];
  if (p === NO_PROFILE) return "";
  const profile = index.profiles[p];
  const parts: string[] = [];
  if (profile.gpus > 0) parts.push(`${profile.gpus} × ${profile.gpu_type ?? "gpu"}`);
  if (profile.cpus) parts.push(`${profile.cpus} cpu`);
  if (profile.memory_mb) parts.push(`${Math.round(profile.memory_mb / 1024)} GB`);
  return parts.join(", ");
}

const KIND_LABEL: Record<LayoutCable["kind"], string> = {
  uplink: "uplink",
  local: "local link",
  global: "global link",
  torus: "torus link",
};

export function describeNode(
  index: FabricIndex,
  states: AppliedStates | null,
  selection: NodeSelection | null,
  node: number,
  hint: string | null,
): HoverCard {
  const rows: CardRow[] = [];
  const code = states ? states.codes[node] : -1;
  if (code >= 0) rows.push({ label: "state", value: stateName(code), swatch: code });
  const profile = profileText(index, node);
  if (profile) rows.push({ label: "profile", value: profile });
  const chain = chainOf(index, node);
  if (chain.length > 0) {
    const raw = index.groups[chain[0]].id;
    const name = groupTitle(index, chain[0], hint);
    rows.push({ label: "leaf", value: name, ...(name !== raw ? { muted: raw } : {}) });
  }
  if (chain.length > 1) {
    rows.push({
      label: "in",
      value: chain
        .slice(1)
        .map((g) => groupTitle(index, g, hint))
        .join(", "),
    });
  }
  const links = nodeLinkRows(index, node);
  rows.push(...links);
  // A document's count, not a measured one: said, as the cards of its switches say it.
  if (links.length > 0 && cablesOfNode(index, node).source === "documented") {
    rows.push({ label: "node links from", value: "documentation" });
  }
  if (selection) rows.push({ label: "selected", value: selection.has(node) ? "yes" : "no" });
  return {
    kind: "node",
    title: index.hosts[node],
    subtitle: code >= 0 ? stateName(code) : "",
    rows,
    hosts: "",
  };
}

export function selectedRow(
  selection: NodeSelection | null,
  ranges: ReadonlyArray<IndexRange>,
  count: number,
): CardRow[] {
  if (selection === null) return [];
  const n = selection.countIn(ranges);
  return n > 0 ? [{ label: "selected", value: `${n} of ${count}` }] : [];
}

function describeGroup(
  index: FabricIndex,
  layout: FabricLayout,
  states: AppliedStates | null,
  selection: NodeSelection | null,
  group: number,
  leaf: boolean,
): HoverCard {
  const g = index.groups[group];
  const hint = layoutHint(layout);
  const rows: CardRow[] = [];
  if (leaf) {
    rows.push({ label: "ports to nodes", value: String(layout.groups[group].portCount) });
    const cable = cacheOf(layout, index).uplinkOf[group];
    if (g.parent !== -1 && cable >= 0) {
      rows.push({
        label: "uplink",
        value: `${layout.cables[cable].mult} → ${groupTitle(index, g.parent, hint)}`,
      });
    }
  } else {
    rows.push({ label: "leaves", value: String(leavesUnder(index, group)) });
    rows.push({ label: "nodes", value: String(g.count) });
    if (g.parent !== -1) rows.push({ label: "in", value: groupTitle(index, g.parent, hint) });
  }
  rows.push(...kindRows(index, group));
  rows.push(...countRows(index, states, group));
  rows.push(...selectedRow(selection, g.ranges, g.count));
  const title = groupTitle(index, group, hint);
  return {
    kind: leaf ? "leaf" : "group",
    title,
    titleId: title !== g.id ? g.id : "",
    subtitle: leaf
      ? "leaf switch"
      : `${levelNoun(index, g.level, hint)}, ${countOf(g.count, "node")}`,
    rows,
    hosts: hostsOf(index, g.ranges, g.count),
  };
}

/** What the card for a hover target says. Counts come from the index, never from the drawing. */
export function describeTarget(
  index: FabricIndex,
  layout: FabricLayout,
  states: AppliedStates | null,
  selection: NodeSelection | null,
  target: HoverTarget,
): HoverCard {
  if (target.kind === "node") {
    return describeNode(index, states, selection, target.node, layoutHint(layout));
  }
  if (target.kind === "cable") {
    const cable = layout.cables[target.cable];
    // A cable end is a switch id; a group the map knows is named as the list names it.
    const endName = (id: string): string => {
      const at = index.groupIndexOf.get(id);
      return at === undefined ? id : groupTitle(index, at, layoutHint(layout));
    };
    const rows: CardRow[] = [
      { label: "from", value: endName(cable.from) },
      { label: "to", value: endName(cable.to) },
    ];
    if (cable.mult > 1) rows.push({ label: "links", value: String(cable.mult) });
    const from = cable.kind === "uplink" ? index.groupIndexOf.get(cable.from) : undefined;
    const bundle =
      from === undefined
        ? null
        : bundleCard(index, from, (g) => groupTitle(index, g, layoutHint(layout)));
    if (bundle !== null) return { kind: "cable", ...bundle, rows, hosts: "" };
    return { kind: "cable", title: KIND_LABEL[cable.kind], subtitle: "", rows, hosts: "" };
  }
  if (target.kind === "bundle") {
    const link = coreWiring(layout, index)[target.link];
    const island = groupTitle(index, link.island, layoutHint(layout));
    return {
      kind: "bundle",
      title: `${island} → ${link.blockName}`,
      subtitle: upLinksText({ count: link.count, gbps: link.gbps }),
      rows: [
        { label: "from", value: island },
        { label: "to", value: link.blockName },
        { label: "spread", value: coreSpreadNote(link) },
      ],
      hosts: "",
    };
  }
  return describeGroup(index, layout, states, selection, target.group, target.kind === "leaf");
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** One line for the canvas's accessible name: "23 cells, 396 leaves, 4248 nodes, 1538 idle". */
export function mapSummary(
  index: FabricIndex,
  layout: FabricLayout,
  states: AppliedStates | null,
  partial = false,
): string {
  const parts: string[] = [];
  if (layout.strategy === "lattice") {
    if (layout.panels.length > 1) parts.push(plural(layout.panels.length, "plane", "planes"));
  } else if (layout.tiles.length > 0) {
    const noun = layout.strategy === "ring" ? ["group", "groups"] : ["cell", "cells"];
    // A leaf that hangs straight under the top switch is a tile too, but it is no cell.
    const cells = layout.tiles.filter((t) => index.groups[t].level > 0).length;
    parts.push(plural(cells > 0 ? cells : layout.tiles.length, noun[0], noun[1]));
  }
  const leaves = index.groups.filter((g) => g.level === 0).length;
  if (leaves > 0) parts.push(plural(leaves, "leaf", "leaves"));
  parts.push(plural(index.hosts.length, "node", "nodes"));
  if (states) {
    // An answer that covers only some nodes (a site that hides the rest) has no idle count: the
    // nodes it does not name are unknown, not idle.
    const want = partial ? UNKNOWN_BUCKET : STATE_ORDER.indexOf("idle");
    let n = 0;
    for (let i = 0; i < states.codes.length; i++) if (states.codes[i] === want) n += 1;
    parts.push(`${n} ${partial ? "unknown" : "idle"}`);
  }
  return parts.join(", ");
}

/** The layout input a fabric answer describes. */
export function layoutInputOf(fabric: Fabric, index: FabricIndex): LayoutInput {
  return {
    index,
    hint: fabric.layout_hint as LayoutInput["hint"],
    links: fabric.links as LayoutInput["links"],
    coords: fabric.coords ?? undefined,
  };
}

// ---------------------------------------------------------------------------------------------
// The group list (the keyboard twin of the map)

export interface GroupRow {
  group: number;
  depth: number;
  expandable: boolean;
  expanded: boolean;
}

/** The rows of the group tree: the roots, and the children of every expanded group. */
export function groupRows(index: FabricIndex, expanded: ReadonlySet<number>): GroupRow[] {
  const rows: GroupRow[] = [];
  const walk = (group: number, depth: number) => {
    const g = index.groups[group];
    const expandable = g.children.length > 0;
    const open = expandable && expanded.has(group);
    rows.push({ group, depth, expandable, expanded: open });
    if (open) for (const child of g.children) walk(child, depth + 1);
  };
  for (const root of index.roots) walk(root, 0);
  return rows;
}

export interface GroupListAction {
  focus?: number;
  expand?: number;
  collapse?: number;
  toggle?: number;
  zoom?: number;
}

/** What a key does in the group list; `current` is the focused row. */
export function groupListKey(rows: GroupRow[], current: number, key: string): GroupListAction {
  const row = rows[current];
  if (!row) return {};
  const last = rows.length - 1;
  switch (key) {
    case "ArrowDown":
      return { focus: Math.min(last, current + 1) };
    case "ArrowUp":
      return { focus: Math.max(0, current - 1) };
    case "Home":
      return { focus: 0 };
    case "End":
      return { focus: last };
    case "ArrowRight":
      if (!row.expandable) return {};
      return row.expanded ? { focus: current + 1 } : { expand: row.group };
    case "ArrowLeft": {
      if (row.expanded) return { collapse: row.group };
      for (let i = current - 1; i >= 0; i--) if (rows[i].depth < row.depth) return { focus: i };
      return {};
    }
    case " ":
      return { toggle: row.group };
    case "Enter":
      return { zoom: row.group };
    default:
      return {};
  }
}
