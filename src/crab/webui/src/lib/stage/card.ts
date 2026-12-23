// The words of the scene map: the hover card of a target. Counts come from the index and the scene's
// port counts, never from the drawing. Every switch cable is derived from the preset's uplink totals,
// and the card says so ("wiring derived"). A spine or a core switch has no group of its own, so its
// card is built here; a node, a leaf and an island reuse the old map's rows.

import { countOf } from "@/lib/plural";
import { groupTitle, levelNoun } from "@/lib/fabricNames";
import {
  countRows,
  describeNode,
  hostsOf,
  leavesUnder,
  selectedRow,
  type CardRow,
  type HoverCard,
} from "@/lib/fabricMapCard";
import { kindRows } from "@/lib/fabricPhysical";
import type { AppliedStates } from "@/lib/fabricIndex";
import type { SceneTarget } from "@/lib/fabricSceneHit";
import { TIER_CORE, TIER_LEAF, type Scene } from "@/lib/fabricSceneModel";
import type { SceneGeo } from "@/lib/fabricSceneGeo";
import type { NodeSelection } from "@/lib/selection";

const DERIVED = "derived from uplinks";

function describeGroupCard(
  scene: Scene,
  states: AppliedStates | null,
  selection: NodeSelection | null,
  group: number,
  leaf: boolean,
): HoverCard {
  const { index } = scene;
  const g = index.groups[group];
  const rows: CardRow[] = [];
  const sceneLeaf = scene.leaves.find((l) => l.group === group);
  if (leaf) {
    const s = sceneLeaf?.switchId ?? -1;
    rows.push({ label: "ports to nodes", value: String(s >= 0 ? scene.switches.dn[s] : g.count) });
    if (s >= 0 && scene.switches.up[s] > 0) {
      rows.push({ label: "uplinks", value: String(scene.switches.up[s]) });
    }
    if (g.parent !== -1) rows.push({ label: "in", value: groupTitle(index, g.parent, null) });
  } else {
    rows.push({ label: "leaves", value: String(leavesUnder(index, group)) });
    rows.push({ label: "nodes", value: String(g.count) });
    if (g.parent !== -1) rows.push({ label: "in", value: groupTitle(index, g.parent, null) });
  }
  rows.push(...kindRows(index, group));
  // A switch that stands alone over a flat cluster is the preset's word, not something read.
  if (leaf && g.parent === -1 && index.physical != null && index.physical.kindOf[group] >= 0) {
    rows.push({ label: "switch", value: "described, not measured" });
  }
  rows.push(...countRows(index, states, group));
  rows.push(...selectedRow(selection, g.ranges, g.count));
  // The one switch over a flat cluster is "the switch", not the group's name ("all").
  const alone =
    leaf && sceneLeaf !== undefined && sceneLeaf.switchId >= 0 && !scene.hasCore && !scene.hasMid;
  const title = alone ? "switch" : groupTitle(index, group, null);
  return {
    kind: leaf ? "leaf" : "group",
    title,
    titleId: alone ? "" : title !== g.id ? g.id : "",
    subtitle: alone
      ? `over ${countOf(g.count, "node")}`
      : leaf
        ? "leaf switch"
        : `${levelNoun(index, g.level, null)}, ${countOf(g.count, "node")}`,
    rows,
    hosts: hostsOf(index, g.ranges, g.count),
  };
}

function switchName(scene: Scene, sw: number): string {
  const label = scene.labelOf(sw);
  if (scene.switches.tier[sw] === TIER_CORE) return label;
  const island = scene.switches.island[sw];
  const group = island >= 0 ? scene.islands[island].group : -1;
  return group >= 0
    ? `${groupTitle(scene.index, group, null)} spine ${scene.switches.index[sw] + 1}`
    : label;
}

/** What the card for a target says. */
export function describeSceneTarget(
  scene: Scene,
  geo: SceneGeo,
  states: AppliedStates | null,
  selection: NodeSelection | null,
  target: SceneTarget,
): HoverCard {
  const { index } = scene;
  switch (target.kind) {
    case "node": {
      // The line under the name says what it is; its state has a row of its own, with a swatch.
      const card = describeNode(index, states, selection, target.node, null);
      return { ...card, subtitle: "node" };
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
        rows.push({ label: "in", value: groupTitle(index, scene.islands[island].group, null) });
      if (kinds[kind]?.model) rows.push({ label: "model", value: kinds[kind].model as string });
      if (scene.switches.dn[sw] > 0)
        rows.push({ label: "down ports", value: String(scene.switches.dn[sw]) });
      if (scene.switches.up[sw] > 0)
        rows.push({ label: "up ports", value: String(scene.switches.up[sw]) });
      rows.push({ label: "wiring", value: DERIVED });
      return {
        kind: tier === TIER_LEAF ? "leaf" : "group",
        title: switchName(scene, sw),
        subtitle: tier === TIER_CORE ? "core switch" : "spine switch",
        rows,
        hosts: "",
      };
    }
    default: {
      const pair = target.pair;
      const a = scene.pairs.a[pair];
      const b = scene.pairs.b[pair];
      const count = scene.pairs.count[pair];
      const rows: CardRow[] = [
        { label: "from", value: switchName(scene, a) },
        { label: "to", value: switchName(scene, b) },
      ];
      if (target.cable !== undefined) {
        rows.push({
          label: "ports",
          value: `up ${scene.cables.slotA[target.cable] + 1} → down ${scene.cables.slotB[target.cable] + 1}`,
        });
      }
      rows.push({ label: "wiring", value: DERIVED });
      void geo;
      return { kind: "cable", title: "links", subtitle: countOf(count, "cable"), rows, hosts: "" };
    }
  }
}
