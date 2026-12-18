// Pure mapping between the editor's draft model and the engine-shaped config
// JSON ({global_options, experiments}). Kept free of Vue/IO so it can be unit
// tested (tests/unit/config.roundtrip.spec.ts).
//
// Value encoding mirrors the hand-written examples: numeric *options* stay
// strings, collect is boolean. (More fields land in later increments.)

import type { AppConfig, CrabConfig } from "@/api/types";
import { PLACEHOLDER, hasLayout, hostsList } from "@/lib/configShared";

/** config.json format version; matches CONFIG_SCHEMA_VERSION in core/engine.py. */
export const CONFIG_SCHEMA_VERSION = 2;

// start: when the app launches. end: when it stops (the victim/aggressor axis).
export type StartKind = "at_start" | "delay" | "after";
export type EndKind = "complete" | "force" | "timed";

export interface EnvRow {
  key: string;
  value: string;
}

export interface AppDraft {
  path: string;
  args: string;
  collect: boolean;
  on: string[]; // layout group names; empty means every group
  startKind: StartKind;
  startDelay: string; // seconds, when startKind === "delay"
  startAfter: string; // app index N, when startKind === "after" → "sN"
  endKind: EndKind;
  endTimed: string; // seconds, when endKind === "timed"
  env: EnvRow[]; // per-app environment variables, emitted as the `env` object
  cpus: string; // core list such as "0-3,8"; empty means no pinning
  ppn: string; // ranks per node for this app; empty means the experiment's or the global value
  // Non-reserved app keys are injected as wrapper attributes by the engine
  // (documented). Preserve them untouched so load→save doesn't drop them.
  rest: Record<string, unknown>;
}

/** App keys with their own editor field; every other key is a wrapper attribute (kept in `AppDraft.rest`). */
export const RESERVED_APP_KEYS: ReadonlySet<string> = new Set([
  "path",
  "args",
  "collect",
  "start",
  "end",
  "on",
  "cpus",
  "ppn",
  "env",
]);

/** The rows of an app's `env` object; anything else is not an env the editor can show. */
function readEnv(value: unknown): EnvRow[] {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return [];
  return Object.entries(value as Record<string, unknown>).map(([key, v]) => ({
    key,
    value: typeof v === "string" ? v : String(v),
  }));
}

/** The `env` object for the rows with a name, or null when there is none to emit. */
function envObject(rows: EnvRow[]): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const r of rows) if (r.key.trim()) out[r.key.trim()] = r.value;
  return Object.keys(out).length ? out : null;
}

function startStr(a: AppDraft): string {
  if (a.startKind === "delay") return a.startDelay.trim() || "0";
  if (a.startKind === "after") return "s" + (a.startAfter.trim() || "0");
  return "0";
}

function endStr(a: AppDraft): string {
  if (a.endKind === "force") return "f";
  if (a.endKind === "timed") return a.endTimed.trim() || "0";
  return "";
}

function parseStart(s: string): Pick<AppDraft, "startKind" | "startDelay" | "startAfter"> {
  if (s.startsWith("s"))
    return { startKind: "after", startDelay: "5", startAfter: s.slice(1) || "0" };
  if (s === "" || s === "0") return { startKind: "at_start", startDelay: "5", startAfter: "0" };
  return { startKind: "delay", startDelay: s, startAfter: "0" };
}

function parseEnd(s: string): Pick<AppDraft, "endKind" | "endTimed"> {
  if (s === "f") return { endKind: "force", endTimed: "60" };
  if (s === "") return { endKind: "complete", endTimed: "60" };
  return { endKind: "timed", endTimed: s };
}

export type TriBool = "" | "true" | "false";

// -- Layout (named node groups) ----------------------------------------------
// The `layout` object lives in global_options and, per experiment, in
// local_options (where it re-splits the job's nodes). Groups are held as an
// ordered list so the editor can add, remove and rename them; `toLayout`
// emits the name-keyed object the engine reads. Numeric values (nodes, share,
// stride, seed) are emitted as NUMBERS, except an exact {name} token which
// stays a string for SbatchMan (unlike numnodes/ppn which stay strings).

export type LayoutOrder = "linear" | "interleaved" | "random";
export type LayoutMeasure = "nodes" | "share";

export interface LayoutGroupDraft {
  name: string;
  measure: LayoutMeasure;
  nodes: string;
  share: string;
  switch: string; // job only; switch label for the group
  within: string; // job only; "near" keeps the group in one cell; "" = absent
  hosts: string; // job only; comma or whitespace separated host names
  rest: Record<string, unknown>; // unknown group keys, preserved untouched
}

export interface LayoutDraft {
  groups: LayoutGroupDraft[];
  order: string; // linear, interleaved or random (validated)
  orderSet: boolean; // keep an explicit "order": "linear" loaded from a config
  seed: string; // random only
  stride: string; // interleaved only
  cores: string; // "" = key absent (engine default disjoint), disjoint or shared
  strict: TriBool; // "" = key absent (engine default true), true or false
  switches?: unknown; // job only; kept as loaded, shown read-only
  idleWait?: unknown; // job only; kept as loaded, shown read-only
}

export function emptyLayoutGroup(name = ""): LayoutGroupDraft {
  return {
    name,
    measure: "nodes",
    nodes: "",
    share: "",
    switch: "",
    within: "",
    hosts: "",
    rest: {},
  };
}

export function emptyLayout(): LayoutDraft {
  return {
    groups: [],
    order: "linear",
    orderSet: false,
    seed: "",
    stride: "",
    cores: "",
    strict: "",
  };
}

function cloneValue(v: unknown): unknown {
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}

/** Deep copy, so mutating the clone never affects the source layout. */
export function cloneLayout(l: LayoutDraft, stripJobOnly = false): LayoutDraft {
  const out: LayoutDraft = {
    groups: l.groups.map((g) => ({
      name: g.name,
      measure: g.measure,
      nodes: g.nodes,
      share: g.share,
      switch: stripJobOnly ? "" : g.switch,
      within: stripJobOnly ? "" : g.within,
      hosts: stripJobOnly ? "" : g.hosts,
      rest: { ...g.rest },
    })),
    order: l.order,
    orderSet: l.orderSet,
    seed: l.seed,
    stride: l.stride,
    cores: l.cores,
    strict: l.strict,
  };
  if (!stripJobOnly) {
    if (l.switches !== undefined) out.switches = cloneValue(l.switches);
    if (l.idleWait !== undefined) out.idleWait = cloneValue(l.idleWait);
  }
  return out;
}

/** Deep copy of an experiment, so mutating the clone never affects the source. */
export function cloneExperiment(e: ExperimentDraft): ExperimentDraft {
  return {
    name: e.name,
    description: e.description,
    overrideLayout: e.overrideLayout,
    layout: cloneLayout(e.layout),
    options: { ...e.options },
    ppn: e.ppn,
    apps: e.apps.map((a) => ({
      ...a,
      on: [...a.on],
      env: a.env.map((r) => ({ ...r })),
      rest: { ...a.rest },
    })),
  };
}

// An exact `{name}` token (a SbatchMan sweep variable) is kept as a string so the
// campaign generator can place it; anything else goes through Number() as before.
/**
 * A config boolean as the engine reads it (core/config_checks.py parse_bool): JSON true/false,
 * or the text "true"/"false" in any case, which SbatchMan sweeps produce.
 */
function engineBool(v: unknown): boolean {
  if (typeof v === "string") return v.trim().toLowerCase() === "true";
  return v === true;
}

function numOrToken(raw: string): number | string {
  const s = raw.trim();
  return PLACEHOLDER.test(s) ? s : Number(s);
}

/** Build a group entry's engine object from a draft group. */
function layoutGroupEntry(g: LayoutGroupDraft): Record<string, unknown> {
  const entry: Record<string, unknown> = { ...g.rest };
  if (g.nodes.trim()) entry.nodes = numOrToken(g.nodes);
  if (g.share.trim()) entry.share = numOrToken(g.share);
  if (g.switch.trim()) entry.switch = g.switch.trim();
  if (g.within.trim()) entry.within = g.within.trim();
  const hosts = hostsList(g.hosts);
  if (hosts.length) entry.hosts = hosts;
  return entry;
}

/**
 * Build the `layout` object, or undefined when there is no content. Pass
 * `force` for a per-experiment override, where the layout replaces the global
 * one even when it looks empty (the engine then reports the missing groups).
 */
export function toLayout(l: LayoutDraft, force = false): Record<string, unknown> | undefined {
  if (!force && !hasLayout(l)) return undefined;
  const groups: Record<string, unknown> = {};
  for (const g of l.groups) {
    const name = g.name.trim();
    if (!name) continue;
    groups[name] = layoutGroupEntry(g);
  }
  const out: Record<string, unknown> = { groups };
  if (l.orderSet || l.order !== "linear") out.order = l.order;
  if (l.seed.trim()) out.seed = numOrToken(l.seed);
  if (l.stride.trim()) out.stride = numOrToken(l.stride);
  if (l.cores.trim()) out.cores = l.cores.trim();
  if (l.strict === "true") out.strict = true;
  else if (l.strict === "false") out.strict = false;
  if (l.switches !== undefined) out.switches = cloneValue(l.switches);
  if (l.idleWait !== undefined) out.idle_wait = cloneValue(l.idleWait);
  return out;
}

/** Inverse: read a `layout` object into a draft. */
export function fromLayout(raw: unknown): LayoutDraft {
  const l = emptyLayout();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return l;
  const o = raw as Record<string, unknown>;
  if (o.groups && typeof o.groups === "object" && !Array.isArray(o.groups)) {
    l.groups = Object.entries(o.groups as Record<string, unknown>).map(([name, value]) => {
      const g = emptyLayoutGroup(name);
      if (!value || typeof value !== "object" || Array.isArray(value)) return g;
      const v = value as Record<string, unknown>;
      if (v.nodes != null) g.nodes = String(v.nodes);
      if (v.share != null) g.share = String(v.share);
      if (v.nodes == null && v.share != null) g.measure = "share";
      if (v.switch != null) g.switch = String(v.switch);
      if (v.within != null) g.within = String(v.within);
      if (Array.isArray(v.hosts)) g.hosts = v.hosts.map((h) => String(h)).join(", ");
      else if (v.hosts != null) g.hosts = String(v.hosts);
      for (const [k, val] of Object.entries(v)) {
        if (!["nodes", "share", "switch", "within", "hosts"].includes(k)) g.rest[k] = val;
      }
      return g;
    });
  }
  if ("order" in o) {
    l.order = o.order == null ? "linear" : String(o.order);
    l.orderSet = true;
  }
  if (o.seed != null) l.seed = String(o.seed);
  if (o.stride != null) l.stride = String(o.stride);
  if (o.cores != null) l.cores = String(o.cores);
  if (typeof o.strict === "boolean") l.strict = o.strict ? "true" : "false";
  if ("switches" in o) l.switches = cloneValue(o.switches);
  if ("idle_wait" in o) l.idleWait = cloneValue(o.idle_wait);
  return l;
}

export interface ExperimentDraft {
  name: string;
  description: string;
  // Per-experiment overrides (local_options). `overrideLayout` gates the layout:
  // when off, the experiment inherits the global layout; when on, the editor's
  // layout is force-emitted so it replaces the global one.
  overrideLayout: boolean;
  layout: LayoutDraft;
  options: OptionsDraft;
  ppn: string; // local_options.ppn; empty means the global value
  apps: AppDraft[];
}

/** True when the experiment overrides at least one run setting (not the layout). */
export function hasLocalOverrides(e: ExperimentDraft): boolean {
  return optionsAreSet(e.options) || e.ppn.trim() !== "";
}

export function emptyExperiment(name = ""): ExperimentDraft {
  return {
    name,
    description: "",
    overrideLayout: false,
    layout: emptyLayout(),
    options: emptyOptions(),
    ppn: "",
    apps: [],
  };
}

// -- Tunable options (convergence / output / advanced) -----------------------
// These global_options keys are also overridable per-experiment via local_options
// (a later increment), so the model is shared. Emission is emit-on-set: a blank
// field is omitted (engine default globally / inherit-from-global locally) — there
// is no full default written out. Booleans/enums use an empty string as "unset"
// (a tri-state) so we can distinguish "leave default" from an explicit value.

// Global-pane checkbox for a tri-state whose engine default is true: checked is
// the omitted default ("") or an explicit "true" as loaded; unchecked is "false".
export function triChecked(v: TriBool): boolean {
  return v !== "false";
}
export function checkedToTri(checked: boolean): TriBool {
  return checked ? "" : "false";
}

export interface OptionsDraft {
  minruns: string;
  maxruns: string;
  timeout: string;
  convergeall: TriBool;
  alpha: string;
  beta: string;
  outformat: "" | "csv";
  retainFiles: TriBool;
  saveAppOutput: TriBool;
  tags: string;
  extrainfo: string;
  walltime: string;
  datapath: string;
  // Execution launcher (ADR-033). Empty = no key (the preset's launcher applies).
  launcher: string;
  // launcher_flags REPLACES the preset's flags for the launcher kind. Unchecked = key absent,
  // checked with empty text = [] ("no extra flags"), checked with text = the whitespace tokens.
  replaceLauncherFlags: boolean;
  launcherFlags: string;
  // A launcher_flags value the text field cannot hold (not a list of strings, or a flag that
  // contains whitespace). Kept as loaded and re-emitted until the user edits the field.
  launcherFlagsRaw?: unknown;
}

export function emptyOptions(): OptionsDraft {
  return {
    minruns: "",
    maxruns: "",
    timeout: "",
    convergeall: "",
    alpha: "",
    beta: "",
    outformat: "",
    retainFiles: "",
    saveAppOutput: "",
    tags: "",
    extrainfo: "",
    walltime: "",
    datapath: "",
    launcher: "",
    replaceLauncherFlags: false,
    launcherFlags: "",
  };
}

/** Spread the set option fields onto a target options object (global or local). */
export function applyOptions(target: Record<string, unknown>, o: OptionsDraft): void {
  const s = (k: string, v: string) => {
    if (v.trim()) target[k] = v.trim();
  };
  // Numeric options are kept as strings, mirroring the hand-written examples.
  s("minruns", o.minruns);
  s("maxruns", o.maxruns);
  s("timeout", o.timeout);
  s("alpha", o.alpha);
  s("beta", o.beta);
  s("tags", o.tags);
  s("extrainfo", o.extrainfo);
  s("walltime", o.walltime);
  s("datapath", o.datapath);
  if (o.outformat) target.outformat = o.outformat;
  if (o.convergeall) target.convergeall = o.convergeall === "true";
  if (o.retainFiles) target.retain_files = o.retainFiles === "true";
  if (o.saveAppOutput) target.save_app_output = o.saveAppOutput === "true";
  s("launcher", o.launcher);
  if (o.launcherFlagsRaw !== undefined) target.launcher_flags = o.launcherFlagsRaw;
  else if (o.replaceLauncherFlags)
    target.launcher_flags = o.launcherFlags.split(/\s+/).filter(Boolean);
}

/** True when the options would emit at least one key (same rule as applyOptions). */
export function optionsAreSet(o: OptionsDraft): boolean {
  const out: Record<string, unknown> = {};
  applyOptions(out, o);
  return Object.keys(out).length > 0;
}

/** Inverse: read the tunable option fields out of a global/local options object. */
export function readOptions(src: Record<string, unknown>): OptionsDraft {
  const o = emptyOptions();
  const str = (v: unknown) => (v == null ? "" : String(v));
  const tri = (v: unknown): TriBool => (v == null ? "" : engineBool(v) ? "true" : "false");
  o.minruns = str(src.minruns);
  o.maxruns = str(src.maxruns);
  o.timeout = str(src.timeout);
  o.alpha = str(src.alpha);
  o.beta = str(src.beta);
  o.tags = str(src.tags);
  o.extrainfo = str(src.extrainfo);
  o.walltime = str(src.walltime);
  o.datapath = str(src.datapath);
  const fmt = str(src.outformat);
  o.outformat = fmt === "csv" ? fmt : ""; // the engine accepts csv only
  o.convergeall = tri(src.convergeall);
  o.retainFiles = tri(src.retain_files);
  o.saveAppOutput = tri(src.save_app_output);
  o.launcher = str(src.launcher);
  if ("launcher_flags" in src) {
    const flags = src.launcher_flags;
    o.replaceLauncherFlags = true;
    if (Array.isArray(flags) && flags.every((f) => typeof f === "string" && /^\S+$/.test(f)))
      o.launcherFlags = flags.join(" ");
    else o.launcherFlagsRaw = flags;
  }
  return o;
}

// -- sbatch directives -------------------------------------------------------
// Slurm `#SBATCH` lines. Two accepted shapes: a list of full directive strings
// (doc-preferred) or a legacy dict ({key: value|true}). All real examples use the
// dict form, so we preserve whichever was loaded. Internally we always hold full
// directive strings ("--time=00:20:00", "--exclusive") and re-emit in `form`.

export type SbatchForm = "list" | "dict";

export interface SbatchDraft {
  form: SbatchForm;
  lines: string[];
}

export function emptySbatch(): SbatchDraft {
  return { form: "list", lines: [] };
}

/** "--key=value" → ["key","value"]; "--key" → ["key", true] (bare flag). */
function parseDirective(line: string): [string, string | true] | null {
  const t = line.trim().replace(/^--/, "");
  if (!t) return null;
  const eq = t.indexOf("=");
  return eq === -1 ? [t, true] : [t.slice(0, eq), t.slice(eq + 1)];
}

export function toSbatch(s: SbatchDraft): string[] | Record<string, string | boolean> | undefined {
  const lines = s.lines.map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return undefined;
  if (s.form === "list") return lines.map((l) => (l.startsWith("-") ? l : `--${l}`));
  const dict: Record<string, string | boolean> = {};
  for (const line of lines) {
    const parsed = parseDirective(line);
    if (parsed) dict[parsed[0]] = parsed[1];
  }
  return dict;
}

export function fromSbatch(v: unknown): SbatchDraft {
  if (Array.isArray(v)) {
    return { form: "list", lines: v.map((x) => String(x)) };
  }
  if (v && typeof v === "object") {
    const lines: string[] = [];
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (val === false) continue; // dict false ⇒ directive omitted (a no-op)
      lines.push(val === true ? `--${k}` : `--${k}=${val}`);
    }
    return { form: "dict", lines };
  }
  return emptySbatch();
}

export interface Draft {
  name: string;
  numnodes: string;
  ppn: string;
  layout: LayoutDraft;
  options: OptionsDraft;
  sbatch: SbatchDraft;
  experiments: ExperimentDraft[];
}

export function emptyApp(): AppDraft {
  return {
    path: "",
    args: "",
    collect: true,
    on: [],
    startKind: "at_start",
    startDelay: "5",
    startAfter: "0",
    endKind: "complete",
    endTimed: "60",
    env: [],
    cpus: "",
    ppn: "",
    rest: {},
  };
}

export function emptyDraft(): Draft {
  return {
    name: "",
    numnodes: "",
    ppn: "1",
    layout: emptyLayout(),
    options: emptyOptions(),
    sbatch: emptySbatch(),
    experiments: [],
  };
}

/** Build the engine config from the draft, pruning empty optionals. */
export function toConfig(draft: Draft): CrabConfig {
  const global: Record<string, unknown> = {};
  if (draft.name.trim()) global.name = draft.name.trim();
  if (draft.numnodes.trim()) global.numnodes = draft.numnodes.trim();
  if (draft.ppn.trim()) global.ppn = draft.ppn.trim();
  const layout = toLayout(draft.layout);
  if (layout) global.layout = layout;
  applyOptions(global, draft.options);
  const sbatch = toSbatch(draft.sbatch);
  if (sbatch) global.sbatch_directives = sbatch;

  const experiments: CrabConfig["experiments"] = {};
  for (const exp of draft.experiments) {
    const key = exp.name.trim() || "experiment";
    const apps: Record<string, AppConfig> = {};
    exp.apps.forEach((a, i) => {
      const entry: AppConfig = {
        ...a.rest, // wrapper-attribute extras; reserved keys below take precedence
        path: a.path.trim(),
        args: a.args,
        collect: a.collect,
        start: startStr(a),
        end: endStr(a),
      };
      if (a.on.length) entry.on = [...a.on];
      if (a.cpus.trim()) entry.cpus = a.cpus.trim();
      if (a.ppn.trim()) entry.ppn = a.ppn.trim();
      const env = envObject(a.env);
      if (env) entry.env = env;
      apps[String(i)] = entry;
    });

    // local_options overrides: layout (force-emitted when overriding) + scalars.
    const local: Record<string, unknown> = {};
    if (exp.overrideLayout) {
      const l = toLayout(exp.layout, true);
      if (l) local.layout = l;
    }
    applyOptions(local, exp.options);
    if (exp.ppn.trim()) local.ppn = exp.ppn.trim();

    const out: CrabConfig["experiments"][string] = { apps };
    if (exp.description.trim()) out.description = exp.description.trim();
    if (Object.keys(local).length) out.local_options = local;
    experiments[key] = out;
  }
  // Always emitted (unlike options): it names the format, so the engine can refuse a newer one.
  return { schema_version: CONFIG_SCHEMA_VERSION, global_options: global, experiments };
}

/** Read an app's `on` list: an array of layout group names, or [] when absent. */
function readOn(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((name): name is string => typeof name === "string");
}

/** Inverse: load an engine config (or legacy `applications` form) into a draft. */
export function fromConfig(config: CrabConfig): Draft {
  const g = (config?.global_options ?? {}) as Record<string, unknown>;
  const str = (v: unknown, fallback = "") => (v == null ? fallback : String(v));

  // Legacy single-experiment form: a top-level `applications` block. The engine
  // (engine.py:119-132) accepts two shapes: an object that already holds
  // `apps` (+ maybe `local_options`), used as-is; or a flat `{0:{...},1:{...}}`
  // map, wrapped under `apps`. Either way it becomes the experiment `default_ex`.
  let experiments = config?.experiments;
  const legacy = (config as unknown as { applications?: unknown })?.applications;
  if (!experiments && legacy && typeof legacy === "object") {
    const l = legacy as Record<string, unknown>;
    experiments =
      "apps" in l ? { default_ex: l as never } : { default_ex: { apps: legacy as never } };
  }

  const draft = emptyDraft();
  draft.name = str(g.name);
  draft.numnodes = str(g.numnodes);
  draft.ppn = str(g.ppn); // faithful: no default injection on import (emptyDraft seeds "1" for new configs)
  draft.layout = fromLayout(g.layout);
  draft.options = readOptions(g);
  draft.sbatch = fromSbatch(g.sbatch_directives);
  draft.experiments = Object.entries(experiments ?? {}).map(([name, exp]) => {
    const e = exp as {
      description?: unknown;
      local_options?: unknown;
      apps?: Record<string, never>;
    };
    const lo = (e.local_options ?? {}) as Record<string, unknown>;
    return {
      name,
      description: str(e.description),
      overrideLayout: lo.layout != null,
      layout: fromLayout(lo.layout),
      options: readOptions(lo),
      ppn: str(lo.ppn),
      apps: Object.values(e.apps ?? {}).map((a) => {
        const app = a as Record<string, unknown>;
        const rest: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(app)) {
          if (!RESERVED_APP_KEYS.has(k)) rest[k] = v;
        }
        return {
          path: str(app.path),
          args: str(app.args),
          collect: engineBool(app.collect), // doc default is false
          on: readOn(app.on),
          env: readEnv(app.env),
          cpus: str(app.cpus),
          ppn: str(app.ppn),
          rest,
          ...parseStart(str(app.start, "0")),
          ...parseEnd(str(app.end)),
        };
      }),
    };
  });
  return draft;
}

// -- Flow diagram ------------------------------------------------------------
// Lives in lib/flow.ts; re-exported so callers keep importing from here.
export { layoutSummary, flowForest } from "@/lib/flow";
export type { FlowNode, FlowTree } from "@/lib/flow";
export {
  CORES_MODES,
  LAYOUT_ORDERS,
  LAUNCHER_KINDS,
  hasLayout,
  hostsList,
} from "@/lib/configShared";

// -- Shape validation --------------------------------------------------------
// Lives in lib/configValidate.ts; re-exported so callers keep importing from here.
export {
  validateDraft,
  validateLayout,
  validateOptions,
  validateSbatch,
} from "@/lib/configValidate";
export type { WrapperCatalog } from "@/lib/configValidate";
