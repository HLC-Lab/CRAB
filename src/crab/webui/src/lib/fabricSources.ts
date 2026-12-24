// Where each thing the map shows comes from: the scheduler, a measurement, the site's
// documentation, or nowhere. The payload says it itself (`facts`); for a cluster with an older CRAB
// it is worked out from the rest of the answer. Pure: no DOM.

import type { components } from "@/api/generated";

type Fabric = components["schemas"]["Fabric"];

export type FactOrigin = "scheduler" | "measured" | "documentation" | "unknown";

export const ORIGIN_WORDS: Record<FactOrigin, string> = {
  scheduler: "read from the scheduler",
  measured: "measured",
  documentation: "documentation",
  unknown: "not known",
};

export interface FactRow {
  what: string;
  from: FactOrigin;
  /** One more sentence, where the word alone would mislead. */
  note?: string;
}

/** The origin of one `source` string of the payload. */
function originOf(source: string): FactOrigin {
  if (source === "preset" || source === "documented") return "documentation";
  if (source.startsWith("slurm") || source === "scheduler" || source === "sinfo") {
    return "scheduler";
  }
  return "unknown";
}

/** Documentation beats what was read, and both beat nothing: the drawing shows the fuller one. */
const best = (...all: FactOrigin[]): FactOrigin =>
  (["documentation", "measured", "scheduler"] as const).find((o) => all.includes(o)) ?? "unknown";

const STATED: Record<components["schemas"]["FabricFact"]["source"], FactOrigin> = {
  scheduler: "scheduler",
  measured: "measured",
  preset: "documentation",
  none: "unknown",
};

/** The rows as the cluster's CRAB states them. */
function stated(facts: components["schemas"]["FabricFacts"]): FactRow[] {
  const row = (what: string, fact: components["schemas"]["FabricFact"]): FactRow => ({
    what,
    from: STATED[fact.source],
    note: fact.detail,
  });
  return [
    row("Which nodes hang from which switch", facts.tree),
    row("Shape of the network", facts.shape),
    row("Node kinds (CPUs, memory, GPUs)", facts.node_kinds),
    row("Inside of the nodes", facts.node_internals),
    row("Number of switches", facts.switch_counts),
    row("Number of cables", facts.link_counts),
    row("Cable speed", facts.link_speeds),
  ];
}

/** The table, from the payload's own block, else worked out for a cluster whose CRAB sends none. */
export function fabricFacts(fabric: Fabric): FactRow[] {
  if (fabric.facts) return stated(fabric.facts);
  const kinds = fabric.physical?.kinds ?? [];
  const joins = fabric.joins ?? [];
  const described = fabric.physical != null;
  const tree = originOf(fabric.source);
  const joinOrigins = joins.filter((j) => j.net === "fabric").map((j) => originOf(j.source));
  const counted = (some: boolean): FactOrigin => (described && some ? "documentation" : "unknown");
  const cables = joins.filter((j) => j.links != null || j.total != null || j.gbps != null);
  const profiles = fabric.profiles.map((p) => originOf(p.source));
  const insides = kinds.some((k) => k.topology != null);
  return [
    { what: "Which nodes hang from which switch", from: tree },
    {
      what: "Shape of the network",
      from: fabric.layout_hint === "flat" ? "unknown" : best(tree, ...joinOrigins),
    },
    { what: "Node kinds (CPUs, memory, GPUs)", from: best(...profiles) },
    {
      what: "Inside of the nodes",
      from: insides ? "documentation" : "unknown",
      // The scheduler counts parts and says nothing of how they are wired.
      note: `${insides ? "Or measured" : "Measured"} where a node was probed. An opened node says which.`,
    },
    {
      what: "Number of switches",
      from: best(
        counted(kinds.some((k) => k.switches != null || k.switch_groups != null)),
        tree === "scheduler" ? "scheduler" : "unknown",
      ),
    },
    {
      what: "Cables and their speed",
      from: best(
        counted(kinds.some((k) => k.node_links != null || k.up_links != null)),
        ...cables.map((j) => originOf(j.source)),
      ),
    },
  ];
}
