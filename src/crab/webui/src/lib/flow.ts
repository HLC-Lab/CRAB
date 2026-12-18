// The experiment flow diagram and the per-app layout summary behind its
// badges. Pure (no Vue/IO). Types only are imported from config.ts, so there is no
// runtime cycle; config.ts re-exports these names for its callers.

import type { AppDraft, LayoutDraft } from "@/lib/config";
import { hasLayout, isNumeric as _numeric } from "@/lib/configShared";
import { sliceColor } from "@/lib/slices";

// -- Flow diagram ------------------------------------------------------------
// An abstract (not-to-scale) view of an experiment's apps: columns are
// sequential stages (an "after app N" app sits one stage right of N), apps in
// the same column run in parallel. End-behavior (victim/aggressor/timed) is
// not shown here; it's already surfaced by each app's own "Ends" dropdown in
// the editor. `measured` reflects `collect`. Duration is intentionally not
// depicted.

export interface FlowNode {
  index: number;
  name: string;
  measured: boolean; // the `collect` flag: metrics are parsed and stored
  note: string; // small qualifier, e.g. "+5s"
  group?: string; // node-group name(s), when the effective layout has groups
  color?: string; // the group's palette color, when on one group (see lib/slices.ts)
  nodes?: number; // approximate node count for this app (sizing aid, not engine placement)
}

/** A flow node plus the apps that depend on it (their `start` is "s<index>"). */
export interface FlowTree extends FlowNode {
  children: FlowTree[];
}

function _wrapperName(path: string): string {
  // Full relative path (so suite/benchmark is visible), minus the .py extension.
  return path.trim().replace(/\.py$/, "");
}

/**
 * Approximate per-app node counts, for the flow-diagram badges. Returns counts
 * only when a layout is actually configured: `nodes` × group count, or
 * `share% × numnodes` for a share group. Indexed by app position. Best-effort
 * sizing aid — NOT authoritative placement.
 */
export function layoutSummary(
  apps: AppDraft[],
  layout: LayoutDraft,
  numnodes: string,
): { group?: string; color?: string; nodes?: number }[] {
  const out = apps.map(() => ({}) as { group?: string; color?: string; nodes?: number });
  if (!apps.length || !hasLayout(layout)) return out;
  const n = parseInt(numnodes.trim(), 10);
  const total = Number.isFinite(n) && n > 0 ? n : 0;

  const info = new Map<string, { color: string; nodes?: number }>();
  layout.groups.forEach((g, i) => {
    const name = g.name.trim();
    if (!name) return;
    let nodes: number | undefined;
    if (g.nodes.trim() && _numeric(g.nodes)) {
      nodes = parseInt(g.nodes.trim(), 10);
    } else if (g.share.trim() && _numeric(g.share) && total) {
      nodes = Math.round((Number(g.share) / 100) * total);
    }
    info.set(name, { color: sliceColor(i), nodes });
  });
  if (!info.size) return out;

  apps.forEach((a, i) => {
    const on = a.on.filter((name) => name.trim());
    if (!on.length) {
      // No `on`: the app runs on every group.
      const counts = [...info.values()].map((g) => g.nodes);
      out[i] = {
        nodes: counts.every((v): v is number => v !== undefined)
          ? counts.reduce((sum, v) => sum + v, 0)
          : undefined,
      };
      return;
    }
    const chosen = on.map((name) => info.get(name));
    const first = chosen.find((entry) => entry !== undefined);
    out[i] = {
      group: on.join(", "),
      color: first?.color,
      nodes: chosen.every((entry) => entry?.nodes !== undefined)
        ? chosen.reduce((sum, entry) => sum + (entry?.nodes ?? 0), 0)
        : undefined,
    };
  });
  return out;
}

/**
 * Build the dependency forest of an experiment's apps. An app whose `start` is
 * "s<index>" (startKind "after") becomes a child of that app, drawn directly off
 * it; apps that start at run start or after a delay are roots (they run together).
 * Cycles and forward/invalid references degrade gracefully to roots. Pass the
 * effective layout + numnodes to annotate nodes with group badges.
 */
export function flowForest(apps: AppDraft[], layout?: LayoutDraft, numnodes = ""): FlowTree[] {
  const badges = layout ? layoutSummary(apps, layout, numnodes) : [];
  const nodes: FlowTree[] = apps.map((a, i) => ({
    index: i,
    name: _wrapperName(a.path) || `app ${i}`,
    measured: a.collect,
    note: a.startKind === "delay" ? `+${a.startDelay || 0}s` : "",
    group: badges[i]?.group,
    color: badges[i]?.color,
    nodes: badges[i]?.nodes,
    children: [],
  }));

  // The app each one starts after, if any and valid.
  const parentOf = apps.map((a, i) => {
    if (a.startKind !== "after") return -1;
    const ref = parseInt(a.startAfter, 10);
    return Number.isInteger(ref) && ref >= 0 && ref < apps.length && ref !== i ? ref : -1;
  });
  // Drop a parent link that would close a cycle, so rendering can't recurse forever.
  const wouldCycle = (i: number): boolean => {
    const seen = new Set<number>([i]);
    for (let p = parentOf[i]; p >= 0; p = parentOf[p]) {
      if (seen.has(p)) return true;
      seen.add(p);
    }
    return false;
  };
  const roots: FlowTree[] = [];
  apps.forEach((_, i) => {
    const p = parentOf[i];
    if (p >= 0 && !wouldCycle(i)) nodes[p].children.push(nodes[i]);
    else roots.push(nodes[i]);
  });
  return roots;
}
