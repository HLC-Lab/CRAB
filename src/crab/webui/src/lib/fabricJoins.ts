// What is linked to what, as the fabric's answer says it (`fabric.joins`, `groups[].switch`). An
// older CRAB says neither: then a leaf and a group the preset documents are switches, every other
// group is a neutral joint, and the preset's uplink totals are the only counts. No join, no line; a
// count nobody gave stays null. Pure.

import type { FabricJoin } from "@/api/types";
import type { FabricIndex } from "@/lib/fabricIndex";

export const IS_SWITCH = 1;
/** Only holds its members, which are linked directly: no box, no cable to it. */
export const CONTAINER = 0;
/** Named by the scheduler's tree only: a neutral joint. */
export const NOT_SAID = -1;

export interface LinkFact {
  /** `every`, `unknown`, `matched`, `grid`. */
  pattern: string;
  links: number | null;
  total: number | null;
  gbps: number | null;
}

/** 1 a switch, 0 a container, -1 not said. */
export function switchState(index: FabricIndex, group: number): number {
  const g = index.groups[group];
  const said = index.switchOf?.[group] ?? NOT_SAID;
  if (said !== NOT_SAID) return said;
  const k = index.physical?.kindOf[group] ?? -1;
  const kind = k >= 0 ? index.physical!.kinds[k] : null;
  const documented =
    kind !== null &&
    (kind.switches != null || kind.node_links != null || kind.up_links != null || !!kind.model);
  if (documented) return IS_SWITCH;
  if (index.source === "flat") return NOT_SAID;
  return g.level === 0 && index.joins === undefined ? IS_SWITCH : NOT_SAID;
}

/**
 * The join from `from` ("nodes", or the switches of group's level) of one group to the switches of
 * level `to`: the one of the group's own kind, else the one for every kind. Without `joins` the
 * tree is taken to be linked, with the preset's counts.
 */
export function joinUp(
  index: FabricIndex,
  group: number,
  from: "nodes" | "switches",
  to: number,
): LinkFact | null {
  const g = index.groups[group];
  const k = index.physical?.kindOf[group] ?? -1;
  if (index.joins === undefined) {
    const kind = k >= 0 ? index.physical!.kinds[k] : null;
    const said = from === "nodes" ? kind?.node_links : kind?.up_links;
    return {
      pattern: "every",
      links: null,
      total: said?.count ?? null,
      gbps: said?.gbps ?? null,
    };
  }
  let shared: FabricJoin | null = null;
  for (const join of index.joins) {
    if (join.net !== "fabric" || join.scope !== "in") continue;
    if (join.from.set !== from || (from === "switches" && join.from.level !== g.level)) continue;
    if (join.to.set !== "switches" || join.to.level !== to) continue;
    if (from === "nodes" && g.level !== 0) continue;
    if (join.kind != null && join.kind === k) return factOf(join);
    if (join.kind == null) shared = join;
  }
  return shared === null ? null : factOf(shared);
}

const factOf = (j: FabricJoin): LinkFact => ({
  pattern: j.pattern,
  links: j.links ?? null,
  total: j.total ?? null,
  gbps: j.gbps ?? null,
});

/** The links that run directly between the groups of a level, or null. */
export function joinAcross(index: FabricIndex, level: number): LinkFact | null {
  const found = index.joins?.find(
    (j) =>
      j.net === "fabric" &&
      j.scope === "across" &&
      j.level === level &&
      (j.from.set === "groups" || j.from.set === "switches"),
  );
  return found === undefined ? null : factOf(found);
}

/** The links of a level's groups among their own switches (every switch of a group to every other). */
export function joinWithin(index: FabricIndex, level: number): LinkFact | null {
  const found = index.joins?.find(
    (j) =>
      j.net === "fabric" &&
      j.scope === "in" &&
      j.level === level &&
      j.from.set === "switches" &&
      j.to.set === "switches" &&
      j.from.level === level &&
      j.to.level === level,
  );
  return found === undefined ? null : factOf(found);
}
