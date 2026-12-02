// The Configs tab's form model: a config of the umbrella's configs template as text fields,
// its client-side checks, and the pure helpers around them. The backend (`umbrella_local.py`)
// checks the same rules again; these exist so a mistake shows next to its field, not after Save.

import type { ConfigEntry, ConfigUpdate, ConfigsInfo } from "@/api/types";

/** One config as the form holds it. Lists are text, one entry per line. */
export interface ConfigForm {
  /** Position in the file when it was loaded; null for a config added in this session. */
  index: number | null;
  name: string;
  nodes: string;
  gpus: string;
  time: string;
  partition: string;
  qos: string;
  exclusive: boolean | null;
  modules: string;
  env: string;
  /** Fields that hold a site placeholder (`{account}`, `{crab_dir}`): shown, never edited. */
  locked: string[];
  /** Keys the form does not manage (`tasks_per_node`, `mem`, ...): shown as a note. */
  otherKeys: string[];
}

export type ConfigField =
  "name" | "nodes" | "gpus" | "time" | "partition" | "qos" | "modules" | "env";
export type FieldProblems = Partial<Record<ConfigField, string>>;

export const SITE_PLACEHOLDER = /\{(?:account|crab_dir)\}/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.{}-]{0,119}$/;
const COUNT = /^([0-9]{1,6}|\{[A-Za-z_][A-Za-z0-9_]*\})$/;
const TIME = /^([0-9]{1,3}-)?[0-9]{1,3}:[0-9]{2}:[0-9]{2}$/;
const WORD = /^[A-Za-z0-9_.,:+-]{1,64}$/;
const CLUSTER_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const YAML_WORDS = new Set([
  "variables",
  "true",
  "false",
  "yes",
  "no",
  "on",
  "off",
  "null",
  "y",
  "n",
]);
export const MAX_NODE_COUNT = 100_000;

/** The `nodes` placeholder a config name or node count may use; it needs `variables.nodes`. */
export const NODES_PLACEHOLDER = "{nodes}";

const text = (v: string | null | undefined): string => v ?? "";

export function toForm(entry: ConfigEntry): ConfigForm {
  return {
    index: entry.index,
    name: entry.name,
    nodes: text(entry.nodes),
    gpus: text(entry.gpus),
    time: text(entry.time),
    partition: text(entry.partition),
    qos: text(entry.qos),
    exclusive: entry.exclusive ?? null,
    modules: entry.modules.join("\n"),
    env: entry.env.join("\n"),
    locked: [...entry.locked],
    otherKeys: [...entry.other_keys],
  };
}

export function newForm(name = ""): ConfigForm {
  return {
    index: null,
    name,
    nodes: "",
    gpus: "",
    time: "",
    partition: "",
    qos: "",
    exclusive: null,
    modules: "",
    env: "",
    locked: [],
    otherKeys: [],
  };
}

/** The entries of a one-per-line text field: trimmed, blank lines dropped. */
export function parseLines(value: string): string[] {
  return value
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

/** What the backend takes for one form. An empty field is null, which removes its key. */
export function toUpdate(form: ConfigForm): ConfigUpdate {
  const scalar = (v: string): string | null => (v.trim() === "" ? null : v.trim());
  return {
    index: form.index,
    name: form.name.trim(),
    nodes: scalar(form.nodes),
    gpus: scalar(form.gpus),
    time: scalar(form.time),
    partition: scalar(form.partition),
    qos: scalar(form.qos),
    exclusive: form.exclusive,
    modules: parseLines(form.modules),
    env: parseLines(form.env),
  };
}

function sameForm(a: ConfigForm, b: ConfigForm): boolean {
  return JSON.stringify(toUpdate(a)) === JSON.stringify(toUpdate(b));
}

/** True when the drafts differ from the file's configs: an edit, an added or a removed config. */
export function formsChanged(drafts: ConfigForm[], original: ConfigForm[]): boolean {
  if (drafts.length !== original.length) return true;
  return drafts.some((d, i) => !sameForm(d, original[i]));
}

/** The node counts as a field's text: `1, 2, 4`. */
export function formatCounts(values: number[] | null | undefined): string {
  return (values ?? []).join(", ");
}

export type Counts = { ok: true; values: number[] } | { ok: false; reason: string };

/** Node counts typed as `1, 2, 4`: whole numbers from 1 to 100000, each once. */
export function parseCounts(value: string): Counts {
  const parts = value
    .split(/[\s,]+/)
    .map((p) => p.trim())
    .filter((p) => p !== "");
  if (parts.length === 0) return { ok: false, reason: "Give at least one node count." };
  const values: number[] = [];
  for (const p of parts) {
    if (!/^[0-9]+$/.test(p)) return { ok: false, reason: `"${p}" is not a whole number.` };
    const n = Number(p);
    if (n < 1 || n > MAX_NODE_COUNT)
      return { ok: false, reason: `Node counts go from 1 to ${MAX_NODE_COUNT}.` };
    if (values.includes(n)) return { ok: false, reason: `${n} is listed twice.` };
    values.push(n);
  }
  return { ok: true, values };
}

const SITE_HINT =
  "install.sh writes {account} and {crab_dir} into .local/site.yaml; they cannot be typed here.";

/**
 * The problems of one config, by field. A field that holds a site placeholder is locked and
 * never checked; one the user did not change is not checked either (a hand-written value must
 * not block a save, same as the backend). `siblings` are the other configs of the block and
 * `original` is this config as the file had it (null for a new one).
 */
export function checkForm(
  form: ConfigForm,
  siblings: ConfigForm[],
  hasNodesVariable: boolean,
  original: ConfigForm | null,
): FieldProblems {
  const out: FieldProblems = {};
  const unchanged = (key: keyof ConfigForm): boolean =>
    original !== null && form[key] === original[key];
  const skip = (key: ConfigField): boolean => form.locked.includes(key) || unchanged(key);
  const name = form.name.trim();

  if (!skip("name")) {
    if (SITE_PLACEHOLDER.test(name)) out.name = SITE_HINT;
    else if (!NAME.test(name))
      out.name = "Letters, digits and _ . - { } only, up to 120, starting with a letter or digit.";
  }
  if (name !== "" && siblings.some((s) => s.name.trim() === name))
    out.name = out.name ?? "Another config in this block has this name.";

  for (const key of ["nodes", "gpus"] as const) {
    const v = form[key].trim();
    if (v === "" || skip(key)) continue;
    if (SITE_PLACEHOLDER.test(v)) out[key] = SITE_HINT;
    else if (!COUNT.test(v)) out[key] = "A number, or a {variable}.";
  }
  const time = form.time.trim();
  if (time !== "" && !skip("time")) {
    if (SITE_PLACEHOLDER.test(time)) out.time = SITE_HINT;
    else if (!TIME.test(time)) out.time = "Like 01:30:00, or 1-12:00:00 with days.";
  }
  for (const key of ["partition", "qos"] as const) {
    const v = form[key].trim();
    if (v === "" || skip(key)) continue;
    if (SITE_PLACEHOLDER.test(v)) out[key] = SITE_HINT;
    else if (!WORD.test(v)) out[key] = "Letters, digits and _ . , : + - only.";
  }
  for (const key of ["modules", "env"] as const) {
    if (skip(key)) continue;
    if (SITE_PLACEHOLDER.test(form[key])) out[key] = SITE_HINT;
  }
  const usesNodes = name.includes(NODES_PLACEHOLDER) || form.nodes.includes(NODES_PLACEHOLDER);
  if (usesNodes && !hasNodesVariable && out.name === undefined && !form.locked.includes("name"))
    out.name = "This uses {nodes}: give the node counts above first.";
  return out;
}

/** How many configs in a block have a problem. */
export function countProblems(
  drafts: ConfigForm[],
  original: ConfigForm[],
  hasNodesVariable: boolean,
): number {
  const byIndex = new Map(original.filter((o) => o.index !== null).map((o) => [o.index, o]));
  return drafts.filter((d, i) => {
    const siblings = drafts.filter((_, j) => j !== i);
    const was = d.index === null ? null : (byIndex.get(d.index) ?? null);
    return Object.keys(checkForm(d, siblings, hasNodesVariable, was)).length > 0;
  }).length;
}

/** The reason a new cluster's name is refused, or "" when it is fine. */
export function checkClusterName(name: string, existing: string[]): string {
  const n = name.trim();
  if (n === "") return "Give the cluster a name.";
  if (!CLUSTER_NAME.test(n))
    return "Start with a letter, then letters, digits and _ . - (up to 64).";
  if (YAML_WORDS.has(n.toLowerCase())) return `"${n}" is a YAML word: pick another name.`;
  if (existing.includes(n)) return `The file already has a block named ${n}.`;
  return "";
}

/** The reason a partition or QOS typed for a new cluster is refused, or "". */
export function checkSiteValue(label: string, value: string): string {
  const v = value.trim();
  if (v === "") return `Give the ${label}.`;
  if (!WORD.test(v)) return `The ${label}: letters, digits and _ . , : + - only.`;
  return "";
}

/** The cluster to show: the one asked for, else the one that defines `config`, else the first. */
export function pickCluster(
  info: Pick<ConfigsInfo, "clusters">,
  wanted: string,
  config: string,
): string {
  const names = info.clusters.map((c) => c.name);
  if (wanted !== "" && names.includes(wanted)) return wanted;
  if (config !== "") {
    const owner = info.clusters.find((c) => c.configs.some((e) => e.name === config));
    if (owner) return owner.name;
  }
  return names[0] ?? "";
}

/** The Configs tab link for a config name a jobs file group uses. */
export function configsLink(
  clusters: { name: string; configs: string[] }[],
  config: string,
): { path: string; query: Record<string, string> } {
  const query: Record<string, string> = {};
  const owner = clusters.find((c) => c.configs.includes(config.trim()));
  if (owner) {
    query.cluster = owner.name;
    query.config = config.trim();
  }
  return { path: "/configs", query };
}
