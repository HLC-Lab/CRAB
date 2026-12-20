/**
 * Helpers for the 50 000-node timing specs (not a spec itself: vitest only collects `*.spec.ts`).
 *
 * `bestOf` makes a timing assert stable on a loaded machine (fastest of five runs, in CPU time). `huge50kFabric` mirrors the
 * `huge50k` shape of `tests/fabric_synth.py` (250 cells of 20 leaves of 10 hosts with 4 GPUs, one
 * top switch), shaped like the real `crab fabric --json` answer, so no 50k-node JSON is committed.
 */
import type { Fabric } from "@/api/types";

/** How many times a timing assert runs its work; it keeps the fastest run. */
export const RUNS = 5;

/**
 * The shortest of `runs` runs of `work`, in milliseconds of CPU time (user + system) of this
 * process. `work` is synchronous, so CPU time is what it costs; unlike wall time it does not grow
 * when the machine is busy and the process waits for a core (the gate runs the whole suite in
 * parallel next to other jobs, and 3x budgets on wall time failed there at 460 ms against 450).
 */
export function bestOf(runs: number, work: () => unknown): number {
  let best = Number.POSITIVE_INFINITY;
  for (let run = 0; run < runs; run++) {
    const before = process.cpuUsage();
    work();
    const used = process.cpuUsage(before);
    best = Math.min(best, (used.user + used.system) / 1000);
  }
  return best;
}

export const CELLS = 250;
export const LEAVES_PER_CELL = 20;
export const HOSTS_PER_LEAF = 10;
export const NODES = CELLS * LEAVES_PER_CELL * HOSTS_PER_LEAF;
export const LEAVES = CELLS * LEAVES_PER_CELL;

/** `node00001`, the name of the node at 0-based position `i`. */
export function hostName(i: number): string {
  return `node${String(i + 1).padStart(5, "0")}`;
}

/** A hostlist for the nodes at the 0-based positions `first..last`, both included. */
export function span(first: number, last: number): string {
  const pad = (i: number) => String(i + 1).padStart(5, "0");
  return first === last ? hostName(first) : `node[${pad(first)}-${pad(last)}]`;
}

/** A hostlist for ascending 0-based positions, as one bracket of runs (`node[00001-00003,00007]`). */
export function runsText(sorted: ArrayLike<number>): string {
  const pad = (i: number) => String(i + 1).padStart(5, "0");
  const parts: string[] = [];
  let k = 0;
  while (k < sorted.length) {
    let end = k;
    while (end + 1 < sorted.length && sorted[end + 1] === sorted[end] + 1) end += 1;
    parts.push(end === k ? pad(sorted[k]) : `${pad(sorted[k])}-${pad(sorted[end])}`);
    k = end + 1;
  }
  return parts.length === 0 ? "" : `node[${parts.join(",")}]`;
}

/** A small deterministic generator (mulberry32): the same numbers on every machine. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The static fabric of the `huge50k` shape: leaves, then cells, then the top, as `crab fabric` orders them. */
export function huge50kFabric(): Fabric {
  const groups: Fabric["groups"] = [];
  const per = LEAVES_PER_CELL * HOSTS_PER_LEAF;
  for (let c = 0; c < CELLS; c++) {
    for (let s = 0; s < LEAVES_PER_CELL; s++) {
      const first = c * per + s * HOSTS_PER_LEAF;
      groups.push({
        id: `sw${String(c * LEAVES_PER_CELL + s + 1).padStart(4, "0")}`,
        level: 0,
        parent: `cell${String(c + 1).padStart(3, "0")}`,
        hosts: span(first, first + HOSTS_PER_LEAF - 1),
        count: HOSTS_PER_LEAF,
      });
    }
  }
  for (let c = 0; c < CELLS; c++) {
    groups.push({
      id: `cell${String(c + 1).padStart(3, "0")}`,
      level: 1,
      parent: "top",
      hosts: span(c * per, c * per + per - 1),
      count: per,
    });
  }
  groups.push({ id: "top", level: 2, parent: null, hosts: span(0, NODES - 1), count: NODES });
  return {
    fabric_version: 1,
    source: "slurm-topology",
    layout_hint: "tree",
    levels: [
      { index: 0, name: "leaf" },
      { index: 1, name: "level1" },
      { index: 2, name: "level2" },
    ],
    groups,
    profiles: [
      {
        id: "p0",
        hosts: span(0, NODES - 1),
        cpus: 32,
        memory_mb: 512000,
        gpus: 4,
        gpu_type: "a100",
        features: ["a100", "gpu"],
        partitions: ["gpu"],
        source: "sinfo",
      },
    ],
    hosts: span(0, NODES - 1),
    unplaced: "",
    notes: [],
    links: [],
    coords: null,
    hash: "huge50k",
  };
}

/**
 * A state answer like the synthetic sinfo of `fabric_synth.py`: a state per leaf (idle, mixed or
 * allocated), then 3 % of the nodes drained and 1 % down at scattered positions, so the lists hold
 * thousands of short runs. Seeded, so it is the same on every run.
 */
export function scatteredStates(seed = 7): Record<string, string> {
  const rand = seeded(seed);
  const base = ["idle", "mixed", "allocated"];
  const state: string[] = new Array(NODES);
  for (let leaf = 0; leaf < LEAVES; leaf++) {
    const name = base[Math.floor(rand() * base.length)];
    for (let n = leaf * HOSTS_PER_LEAF; n < (leaf + 1) * HOSTS_PER_LEAF; n++) state[n] = name;
  }
  const drained = Math.round(NODES * 0.03);
  const down = Math.round(NODES * 0.01);
  const picked = new Set<number>();
  while (picked.size < drained + down) picked.add(Math.floor(rand() * NODES));
  const order = [...picked];
  order.forEach((node, k) => {
    state[node] = k < drained ? "drained" : "down";
  });
  const byState = new Map<string, number[]>();
  state.forEach((name, node) => {
    const list = byState.get(name) ?? [];
    list.push(node);
    byState.set(name, list);
  });
  const out: Record<string, string> = {};
  for (const [name, nodes] of byState) out[name] = runsText(nodes);
  return out;
}
