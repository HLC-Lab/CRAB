// "Where would it land?": the form for a job shape, the query it turns into, the words for Slurm's
// start estimate (in the cluster's own time) and the nodes of the answer as a map overlay. The
// answer comes from `sbatch --test-only` (`/api/remotes/{name}/forecast`): nothing is submitted.
// Pure: no Vue, no fetch.

import type { ForecastAnswer } from "@/api/types";
import type { FabricIndex } from "@/lib/fabricIndex";

/** The form's fields as typed: text, so an empty box means "leave it to Slurm". */
export interface ForecastForm {
  nodes: string;
  /** GPUs per node; empty asks for none. */
  gpus: string;
  /** A Slurm time limit: minutes, `H:MM:SS` or `D-HH:MM`. */
  time: string;
}

/** What the route takes as its query. */
export interface ForecastQuery {
  nodes: number;
  gpus_per_node?: number;
  time?: string;
}

/**
 * The form's starting values: one node, all the GPUs of the biggest node profile of this machine
 * (none when the machine has no GPUs or the profiles are not known), ten minutes.
 */
export function defaultForm(index: FabricIndex | null): ForecastForm {
  let gpus = 0;
  for (const profile of index?.profiles ?? []) gpus = Math.max(gpus, profile.gpus ?? 0);
  return { nodes: "1", gpus: gpus > 0 ? String(gpus) : "", time: "10" };
}

/** The query of a form, or the one-line reason it cannot be asked. */
export function formQuery(form: ForecastForm): ForecastQuery | { error: string } {
  const nodes = form.nodes.trim();
  if (!/^[1-9]\d*$/.test(nodes)) return { error: "Nodes: a whole number, 1 or more." };
  const query: ForecastQuery = { nodes: Number(nodes) };
  const gpus = form.gpus.trim();
  if (gpus !== "") {
    if (!/^\d+$/.test(gpus)) return { error: "GPUs per node: a whole number, or empty." };
    query.gpus_per_node = Number(gpus);
  }
  const time = form.time.trim();
  if (time !== "") query.time = time;
  return query;
}

const HAS_ZONE = /(Z|[+-]\d\d:?\d\d)$/i;
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Epoch ms of an ISO time; text with no zone is read as UTC. */
function parseClock(text: string): number {
  return Date.parse(HAS_ZONE.test(text) ? text : `${text}Z`);
}

/** The offset of an ISO time in minutes east of UTC; 0 for `Z` or no zone. */
function offsetMinutes(text: string): number {
  const m = /([+-])(\d\d):?(\d\d)$/.exec(text);
  if (m === null) return 0;
  return (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
}

/** "in 12 min", "in 3 h 20 min", "in 2 d 7 h", "now". */
export function inText(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes <= 0) return "now";
  if (minutes < 60) return `in ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `in ${hours} h${minutes % 60 > 0 ? ` ${minutes % 60} min` : ""}`;
  const days = Math.floor(hours / 24);
  return `in ${days} d${hours % 24 > 0 ? ` ${hours % 24} h` : ""}`;
}

/**
 * The estimated start as the page says it: "in 2 d 7 h · Wed 16:16". The weekday and the clock are
 * the cluster's own (the offset of `start`); the wait counts from `now`, which is the answer's
 * `taken_at` when it has one. Empty when `start` is not a time.
 */
export function startText(start: string | null | undefined, now: string | number): string {
  if (!start) return "";
  const at = parseClock(start);
  if (Number.isNaN(at)) return "";
  const from = typeof now === "number" ? now : parseClock(now);
  const local = new Date(at + offsetMinutes(start) * 60_000);
  const clock = `${DAYS[local.getUTCDay()]} ${String(local.getUTCHours()).padStart(2, "0")}:${String(local.getUTCMinutes()).padStart(2, "0")}`;
  const wait = Number.isNaN(from) ? "" : inText(at - from);
  return wait === "" ? clock : `${wait} · ${clock}`;
}

/** The node indices an answer would pick, on this fabric (hosts the map does not know are dropped). */
export function forecastNodes(index: FabricIndex, answer: ForecastAnswer | null): number[] {
  const out: number[] = [];
  if (answer === null) return out;
  for (const host of answer.nodes ?? []) {
    const at = index.indexOf.get(host);
    if (at !== undefined) out.push(at);
  }
  return out;
}

/** The map's forecast overlay: a flag per node and per leaf group. */
export interface ForecastMarks {
  nodes: Uint8Array;
  leaves: Uint8Array;
}

export function forecastMarks(index: FabricIndex, nodes: ArrayLike<number>): ForecastMarks {
  const marks: ForecastMarks = {
    nodes: new Uint8Array(index.hosts.length),
    leaves: new Uint8Array(index.groups.length),
  };
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    marks.nodes[node] = 1;
    const leaf = index.leafOf[node];
    if (leaf >= 0) marks.leaves[leaf] = 1;
  }
  return marks;
}

/** The result line: where and when, or Slurm's refusal word for word. */
export function forecastResult(
  answer: ForecastAnswer,
  known: number,
  now: string | number,
): { kind: "refused" | "start" | "none"; text: string; detail: string } {
  if (answer.refused) return { kind: "refused", text: answer.refused, detail: "" };
  if (answer.available === false) {
    return {
      kind: "none",
      text: answer.note ?? "This cluster cannot estimate a start.",
      detail: "",
    };
  }
  const when = startText(answer.start, answer.taken_at ?? now);
  if (when === "") return { kind: "none", text: "Slurm gave no start estimate.", detail: "" };
  const total = answer.nodes?.length ?? 0;
  const bits: string[] = [];
  if (answer.partition) bits.push(answer.partition);
  if (total > 0) bits.push(`${total} ${total === 1 ? "node" : "nodes"}`);
  if (total > known) bits.push(`${total - known} not on this map`);
  return { kind: "start", text: when, detail: bits.join(" · ") };
}
