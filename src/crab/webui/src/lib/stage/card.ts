// The words of the map: the hover card of a target, its name and the few facts that matter at that
// level. Counts come from the index and the scene's port counts, never from the drawing. Every switch
// cable is derived from the preset's uplink totals, and the card says so ("wiring derived"). Where
// the documentation comes from and long host lists are the side panel's.

import { countOf } from "@/lib/plural";
import { groupTitle, levelNoun, nounHint, pluralNoun } from "@/lib/fabricNames";
import {
  describeNode,
  hostsOf,
  leavesUnder,
  selectedRow,
  type CardRow,
  type HoverCard,
} from "@/lib/fabricMapCard";
import { contentionOf, kindOfGroup, upLinksText } from "@/lib/fabricPhysical";
import { cablesSummary, cablesOnSwitch, hostsUnder } from "@/lib/nodeCables";
import { BUCKET_COUNT, STATE_ORDER, UNKNOWN_BUCKET, type AppliedStates } from "@/lib/fabricIndex";
import type { StageTarget } from "@/lib/stage/pick";
import {
  countedLinks,
  FORM_BOX,
  hasBoxCore,
  TIER_CORE,
  TIER_LEAF,
  type Scene,
} from "@/lib/fabricSceneModel";
import { coreName, meshNoun } from "@/lib/stage/mapLabels";
import { cellNodes, neighbours, positionText, rangesOfList, unitPlace } from "@/lib/stage/grid";
import { lookupOf } from "@/lib/stage/lookup";
import type { NodeSelection } from "@/lib/selection";

const DERIVED = "derived from uplinks";

/** A host list longer than this is left to the side panel. */
const HOSTS_ON_CARD = 32;

/** "1887", or "1887 · 273 unknown": the nodes Slurm has jobs on, and those it says nothing of. */
function inUse(states: AppliedStates, group: number): string {
  const at = (bucket: number) => states.counts[group * BUCKET_COUNT + bucket];
  const busy = at(STATE_ORDER.indexOf("allocated")) + at(STATE_ORDER.indexOf("mixed"));
  const unknown = at(UNKNOWN_BUCKET);
  return unknown > 0 ? `${busy} · ${unknown} unknown` : String(busy);
}

function describeGroupCard(
  scene: Scene,
  states: AppliedStates | null,
  selection: NodeSelection | null,
  group: number,
  leaf: boolean,
): HoverCard {
  const { index } = scene;
  const g = index.groups[group];
  const kind = kindOfGroup(index, group);
  const sceneLeaf = scene.leaves.find((l) => l.group === group);
  const sw = sceneLeaf?.switchId ?? -1;
  const island =
    scene.islands[sceneLeaf?.island ?? scene.islands.findIndex((i) => i.group === group)];
  const many = sw >= 0 && scene.switches.form[sw] !== FORM_BOX;
  // The one switch over a flat cluster is "the switch", not the group's name ("all").
  const alone = leaf && sw >= 0 && !scene.hasCore && !scene.hasMid;
  const rows: CardRow[] = [{ label: "nodes", value: String(g.count) }];
  rows.push({ label: "in use", value: states === null ? "not loaded" : inUse(states, group) });
  if (leaf) {
    if (many) rows.push({ label: "switches", value: String(island.spines.length) });
    if (kind?.up_links) rows.push({ label: "uplinks", value: upLinksText(kind.up_links) });
    else if (sw >= 0 && scene.switches.up[sw] > 0) {
      const up = countedLinks(scene, sw, "up");
      rows.push({ label: "uplinks", value: up === null ? "not known" : String(up) });
    }
    const links = cablesSummary(index, hostsUnder(index, group));
    if (links !== null) rows.push({ label: "node links", value: links });
  } else {
    rows.push({ label: "leaves", value: String(leavesUnder(index, group)) });
    if (kind?.up_links && scene.mesh === null)
      rows.push({ label: "cables to core", value: upLinksText(kind.up_links) });
  }
  // What a group has towards the others, said once: per pair.
  if (scene.mesh !== null && island !== undefined && (!leaf || island.short)) {
    const { links, gbps } = scene.mesh;
    const rate = gbps === null ? "" : ` × ${gbps} Gb/s`;
    rows.push({
      label: `to each other ${meshNoun(scene)}`,
      value: links === null ? "linked, count not known" : `${countOf(links, "link")}${rate}`,
    });
  }
  const contention = contentionOf(index, group);
  if (contention !== null) rows.push({ label: "contention", value: contention });
  if (index.physical != null && kind === null) {
    rows.push({ label: "network", value: "no documented facts" });
  }
  // A switch that stands alone over a flat cluster is the preset's word, not something read.
  if (leaf && !many && g.parent === -1 && index.physical != null && kind !== null) {
    rows.push({ label: "switch", value: "described, not measured" });
  }
  rows.push(...selectedRow(selection, g.ranges, g.count));
  const hint = nounHint(scene.kind);
  const title = alone ? "switch" : groupTitle(index, group, hint);
  const hosts = hostsOf(index, g.ranges, g.count);
  return {
    kind: leaf ? "leaf" : "group",
    title,
    titleId: alone ? "" : title !== g.id ? g.id : "",
    subtitle: alone
      ? `over ${countOf(g.count, "node")}`
      : leaf && !many
        ? "leaf switch"
        : levelNoun(index, g.level, hint),
    rows,
    hosts: hosts.length > HOSTS_ON_CARD ? "" : hosts,
  };
}

function switchName(scene: Scene, sw: number): string {
  const label = scene.labelOf(sw);
  if (scene.switches.tier[sw] === TIER_CORE)
    return scene.switches.form[sw] === FORM_BOX ? label : coreName(scene, 0);
  const island = scene.switches.island[sw];
  const group = island >= 0 ? scene.islands[island].group : -1;
  return group >= 0
    ? `${groupTitle(scene.index, group, nounHint(scene.kind))} spine ${scene.switches.index[sw] + 1}`
    : label;
}

/** The card of the mesh bar. */
function meshCard(scene: Scene): HoverCard {
  const { links, gbps, total } = scene.mesh!;
  const noun = meshNoun(scene);
  const n = (v: number) => v.toLocaleString("en-US");
  const rows: CardRow[] = [
    { label: pluralNoun(noun), value: n(scene.islands.length) },
    {
      label: "per pair",
      value:
        links === null
          ? "not known"
          : `${countOf(links, "link")}${gbps === null ? "" : ` × ${gbps} Gb/s`}`,
    },
  ];
  if (total !== null) rows.push({ label: "in all", value: `${n(total)} links` });
  return {
    kind: "group",
    title: coreName(scene, 0),
    subtitle: "direct, no switch between",
    rows,
    hosts: "",
  };
}

/** What the card for a target says. */
/** A plane or a unit of a grid: where it stands, its nodes and their states. */
function describeCells(
  scene: Scene,
  states: AppliedStates | null,
  selection: NodeSelection | null,
  target: { kind: "plane" | "unit"; of: number },
): HoverCard {
  const grid = scene.grid!;
  const hosts = cellNodes(scene, target)
    .map((n) => scene.nodes.host[n])
    .sort((a, b) => a - b);
  const ranges = rangesOfList(hosts);
  const rows: CardRow[] = [{ label: "nodes", value: String(hosts.length) }];
  if (states === null) rows.push({ label: "in use", value: "not loaded" });
  else {
    const busy = new Set([STATE_ORDER.indexOf("allocated"), STATE_ORDER.indexOf("mixed")]);
    let used = 0;
    let unknown = 0;
    for (const h of hosts) {
      const code = states.codes[h];
      if (busy.has(code)) used++;
      else if (code === UNKNOWN_BUCKET) unknown++;
    }
    rows.push({ label: "in use", value: unknown ? `${used} · ${unknown} unknown` : `${used}` });
  }
  const at = target.kind === "unit" ? unitPlace(grid, target.of) : null;
  const z = at === null ? target.of : at.plane;
  const where: string[] = [];
  if (at !== null) where.push(`x ${at.col}`, `y ${at.row}`);
  if (grid.dims.length > 2) where.push(`z ${z}`);
  const own = grid.dims.slice(3);
  rows.push(...selectedRow(selection, ranges, hosts.length));
  return {
    kind: target.kind === "unit" ? "leaf" : "group",
    title: `${target.kind} ${where.join(" · ")}`,
    subtitle:
      target.kind === "unit" && own.length > 0
        ? `${own.join(" × ")} nodes linked among themselves`
        : "",
    rows,
    hosts: hosts.length > HOSTS_ON_CARD ? "" : hostsOf(scene.index, ranges, hosts.length),
  };
}

export function describeTarget(
  scene: Scene,
  states: AppliedStates | null,
  selection: NodeSelection | null,
  target: StageTarget,
): HoverCard {
  const { index } = scene;
  switch (target.kind) {
    case "node": {
      // The line under the name says what it is; its state has a row of its own, with a swatch.
      const card = describeNode(index, states, selection, target.node, null);
      const grid = scene.grid;
      if (!grid) return { ...card, subtitle: "node" };
      const n = lookupOf(scene).nodeOfHost[target.node];
      // A grid's one group says nothing about a node.
      const rows = card.rows.filter((r) => r.label !== "leaf" && r.label !== "in");
      if (n >= 0) {
        const links = neighbours(scene, n).length;
        rows.splice(1, 0, { label: "position", value: positionText(grid, n) });
        rows.push({ label: "neighbours", value: String(links) });
      }
      return { ...card, subtitle: "node", rows };
    }
    case "leaf":
      return describeGroupCard(scene, states, selection, target.group, true);
    case "group":
      return describeGroupCard(scene, states, selection, target.group, false);
    case "switch": {
      const sw = target.sw;
      const tier = scene.switches.tier[sw];
      const kind = scene.switches.kind[sw];
      const kinds = index.physical?.kinds ?? [];
      const rows: CardRow[] = [];
      const island = scene.switches.island[sw];
      if (island >= 0)
        rows.push({
          label: "in",
          value: groupTitle(index, scene.islands[island].group, nounHint(scene.kind)),
        });
      if (kinds[kind]?.model) rows.push({ label: "model", value: kinds[kind].model as string });
      const down = scene.nodeCables.n > 0 && tier === TIER_LEAF ? cablesOnSwitch(scene, sw) : null;
      const dn = down ?? countedLinks(scene, sw, "dn");
      const up = countedLinks(scene, sw, "up");
      if (dn) rows.push({ label: "down ports", value: String(dn) });
      if (up) rows.push({ label: "up ports", value: String(up) });
      rows.push({ label: "wiring", value: DERIVED });
      return {
        kind: tier === TIER_LEAF ? "leaf" : "group",
        title: switchName(scene, sw),
        subtitle: tier === TIER_CORE ? "core switch" : island < 0 ? "switch" : "spine switch",
        rows,
        hosts: "",
      };
    }
    case "plane":
    case "unit":
      return describeCells(scene, states, selection, target);
    case "cores": {
      if (scene.mesh !== null) return meshCard(scene);
      if (!hasBoxCore(scene)) {
        const root = index.roots.length === 1 ? index.groups[index.roots[0]].id : "";
        return {
          kind: "group",
          title: coreName(scene, 0),
          titleId: root,
          subtitle: "not a known switch",
          rows: [{ label: "network up there", value: "not known" }],
          hosts: "",
        };
      }
      const first = scene.coreIds[target.of * scene.coreWidth];
      const rows: CardRow[] = [
        { label: "switches", value: String(scene.coreWidth) },
        { label: "ports of each", value: String(scene.switches.dn[first]) },
        { label: "wiring", value: DERIVED },
      ];
      return {
        kind: "group",
        title: `core group ${target.of + 1}`,
        subtitle: "core switches",
        rows,
        hosts: "",
      };
    }
  }
}
