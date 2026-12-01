// SbatchMan campaign composer. PURE module (no DOM/fetch) so the unit
// suite can import it, mirroring lib/config.ts.
//
// It turns a CampaignSpec into a SbatchMan jobs YAML (`sbatchman launch -f`). Each
// group becomes one `jobs:` entry whose `preprocess` writes config.json into
// $SBATCHMAN_JOB_DIR and whose `command` runs the CRAB worker inside the allocation
// SbatchMan obtained. The document starts with the optional `configs:` key (the configs
// file SbatchMan loads). A group's heredoc is quoted (`<<'JSON'`) unless its config uses a
// shell variable such as $CRAB_ROOT, then unquoted so bash expands it. The cartesian expansion of `variables` and the `{var}`
// substitution are done by SbatchMan at launch time (core/launcher.py,
// core/variables.py); this module only PREVIEWS the product and emits the templates.
//
// ADR-045: this module does NOT write environment.json. The job environment comes only
// from the partner's own SbatchMan config (its `env` and `modules`, documented in
// docs/using/sbatchman-integration.md), and `crab worker` inherits it when no
// environment.json exists in the workdir -- CRAB_ROOT/CRAB_SYSTEM/CRAB_PATH_WRAPPERS and
// the PATH to the CRAB environment are set there, not generated here. config.json still
// gets heredoc'd -- it is per-job sweep data, not a static config value.
//
// config.json's `global_options.name` defaults to the group tag (placeholders included),
// so the run registry names each job instead of recording `unknown`.
//
// The embedded CRAB JSON keeps its `{var}` placeholders literal — SbatchMan's own
// substitution regex ignores `{` followed by whitespace, so JSON object braces are
// safe; only `{token}` (no spaces) is substituted.

import yaml from "js-yaml";
import type { CrabConfig } from "@/api/types";
import { fromConfig, toConfig, validateDraft, type Draft, type WrapperCatalog } from "@/lib/config";

/** A sweep variable: a name and the list of values SbatchMan will expand. */
export interface SbatchmanVar {
  name: string;
  values: Array<string | number>;
}

/** One job group = one CRAB experiment template + its own tag, SbatchMan config and variables. */
export interface SbatchmanGroup {
  /** Tag template, e.g. "run_{nodes}". */
  tag: string;
  /** SbatchMan config name (the field is called `configName`), may be templated, e.g. "{nodes}_nodes". */
  configName: string;
  /** Variables scoped to this group (merged over the campaign-global ones). */
  variables: SbatchmanVar[];
  /** The CRAB experiment JSON (from config.ts::toConfig); may hold `{var}`. */
  config: CrabConfig;
}

export interface SbatchmanCampaign {
  /** The `configs:` value: where SbatchMan reads the cluster's configs file from, relative
   * to the jobs file. Empty or missing writes no key. */
  configsFile?: string;
  /** False writes `retain_files: false` into every group's global options. True or missing
   * writes nothing, so a group's own value stands. */
  keepRunFiles?: boolean;
  /** False writes `save_app_output: false` into every group's global options. True or missing
   * writes nothing, so a group's own value stands. */
  saveAppOutput?: boolean;
  /** Campaign-global variables (merged into every group). */
  variables: SbatchmanVar[];
  groups: SbatchmanGroup[];
}

const WORKDIR = "$SBATCHMAN_JOB_DIR";

type RunFilesFlags = Pick<SbatchmanCampaign, "keepRunFiles" | "saveAppOutput">;

// -- Variable analysis / preview --------------------------------------------

/** A variable's name as it is used and written: surrounding spaces never count. */
function varName(v: SbatchmanVar): string {
  return v.name.trim();
}

/** The only names `{name}` can expand: the dashboard's own token rule (see TOKEN_RE). */
const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Group-scoped variables win over campaign-global ones of the same (trimmed) name. A name that
 * is not an identifier can never be referenced, so it is left out (varIssues reports it). */
function effectiveVars(campaign: SbatchmanCampaign, group: SbatchmanGroup): SbatchmanVar[] {
  const byName = new Map<string, SbatchmanVar>();
  for (const v of [...campaign.variables, ...group.variables]) {
    const name = varName(v);
    if (IDENTIFIER_RE.test(name)) byName.set(name, { ...v, name });
  }
  return [...byName.values()];
}

/** `{identifier}` tokens, with the `$` of a `${HOME}` shell expansion captured. Object braces,
 * `{}`, `{ x }`, `{"a": 1}` and `x{3}` are not identifiers and never match. */
const TOKEN_RE = /(\$?)\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

/** Names referenced as `{name}` in `texts`; the value is true when at least one reference is
 * not a `${name}` shell expansion (only those can be "not a defined variable"). */
function tokenNames(texts: string[]): Map<string, boolean> {
  const names = new Map<string, boolean>();
  for (const t of texts)
    for (const m of t.matchAll(TOKEN_RE)) names.set(m[2], (names.get(m[2]) ?? false) || !m[1]);
  return names;
}

/** Names actually referenced (as `{name}`) across a group's templates + JSON. */
function usedNames(group: SbatchmanGroup): Set<string> {
  return new Set(tokenNames([group.tag, group.configName, JSON.stringify(group.config)]).keys());
}

/** Only the effective variables a group actually references (what SbatchMan expands). */
function usedVars(campaign: SbatchmanCampaign, group: SbatchmanGroup): SbatchmanVar[] {
  const used = usedNames(group);
  return effectiveVars(campaign, group).filter((v) => used.has(v.name));
}

/** A shared variable as one group sees it: `replaced` when the group's own list holds the same name. */
export interface SharedVarRow {
  name: string;
  values: Array<string | number>;
  state: "used" | "unused" | "replaced";
}

/** A group's own variable; `replaces` is true when a shared variable has the same name. */
export interface OwnVarRow {
  name: string;
  values: Array<string | number>;
  state: "used" | "unused";
  replaces: boolean;
}

/** What the Variables card shows for one group. `own` keeps the group list's order and length. */
export function variableRows(
  campaign: SbatchmanCampaign,
  group: SbatchmanGroup,
): { shared: SharedVarRow[]; own: OwnVarRow[] } {
  const used = usedNames(group);
  const ownNames = new Set(group.variables.map(varName));
  const sharedNames = new Set(campaign.variables.map(varName));
  const shared: SharedVarRow[] = [];
  for (const v of campaign.variables) {
    const name = varName(v);
    if (!IDENTIFIER_RE.test(name)) continue;
    const state = ownNames.has(name) ? "replaced" : used.has(name) ? "used" : "unused";
    shared.push({ name, values: [...v.values], state });
  }
  const own = group.variables.map((v): OwnVarRow => {
    const name = varName(v);
    return {
      name,
      values: [...v.values],
      state: used.has(name) ? "used" : "unused",
      replaces: IDENTIFIER_RE.test(name) && sharedNames.has(name),
    };
  });
  return { shared, own };
}

/** Number of jobs a group expands to = product of its used variables' value counts. */
export function groupJobCount(campaign: SbatchmanCampaign, group: SbatchmanGroup): number {
  const vars = usedVars(campaign, group);
  if (vars.length === 0) return 1; // no variables -> a single job
  return vars.reduce((n, v) => n * v.values.length, 1);
}

/** The wrapper paths a jobs file uses, each once, in first-use order. An app with no path yet is
 * skipped. What the paths mean (registered or not) is the Wrappers list's business. */
export function usedWrapperPaths(
  groups: { draft: { experiments: { apps: { path: string }[] }[] } }[],
): string[] {
  const seen = new Set<string>();
  for (const g of groups)
    for (const e of g.draft.experiments)
      for (const a of e.apps) {
        const path = a.path.trim();
        if (path) seen.add(path);
      }
  return [...seen];
}

/** Total jobs the whole campaign expands to. */
export function campaignJobCount(campaign: SbatchmanCampaign): number {
  return campaign.groups.reduce((n, g) => n + groupJobCount(campaign, g), 0);
}

/** The combinations in SbatchMan's order, at most `limit` of them. Each step is cut to `limit`
 * because the first `limit` finished combinations only come from the first `limit` partial ones. */
function cartesian(vars: SbatchmanVar[], limit = Infinity): Array<Record<string, string>> {
  let combos: Array<Record<string, string>> = [{}];
  for (const v of vars) {
    const next: Array<Record<string, string>> = [];
    for (const combo of combos) {
      for (const val of v.values) {
        if (next.length >= limit) break;
        next.push({ ...combo, [v.name]: String(val) });
      }
      if (next.length >= limit) break;
    }
    combos = next;
  }
  return combos;
}

function substitute(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (m, name) => (name in vars ? vars[name] : m));
}

/** Up to `limit` example expanded tags for a group, for the live preview. */
export function sampleTags(
  campaign: SbatchmanCampaign,
  group: SbatchmanGroup,
  limit = 8,
): string[] {
  return cartesian(usedVars(campaign, group))
    .slice(0, limit)
    .map((combo) => substitute(group.tag, combo));
}

// -- YAML emission ------------------------------------------------------------
//
// The document is built as a plain object and serialized by js-yaml, so any name or
// value the user types (blank, `:`, `#`, quotes, a leading `{`) comes out as valid,
// correctly quoted YAML. Hand-built strings produced invalid YAML for e.g. a blank
// variable name.

/** Numbers, and text in canonical numeric form ("8", "1.5", "-3"), become YAML numbers
 * (SbatchMan substitutes them into numeric positions). Any other text stays a string:
 * "08", "1.10", "1e3", "+8" or " 8 " must reach the job exactly as typed. js-yaml quotes a
 * string that YAML would read as a non-string, so the text round-trips. */
function listItem(v: string | number): string | number {
  if (typeof v === "number") return v;
  const n = Number(v);
  return Number.isFinite(n) && String(n) === v ? n : v;
}

/** The `variables` mapping: trimmed names; a name that is not an identifier is not written (it
 * could never expand, and varIssues reports it), so it cannot look like a working variable. */
function varsObject(vars: SbatchmanVar[]): Record<string, Array<string | number>> {
  const out: Record<string, Array<string | number>> = {};
  for (const v of vars) {
    const name = varName(v);
    if (IDENTIFIER_RE.test(name)) out[name] = v.values.map(listItem);
  }
  return out;
}

// -- Numeric placeholders in config.json ---------------------------------------
//
// The engine uses allocation numerics raw (core/allocation/allocator.py compares
// `stride < 1`), so a `{var}` in those positions must be written UNQUOTED in the
// heredoc: `"stride": {stride}` becomes `"stride": 4` after SbatchMan substitutes it.
// Everywhere else a placeholder stays inside its JSON string.

const NUMERIC_ALLOC_KEYS = new Set(["stride", "seed", "share"]);
const TOKEN = /^\{(\w+)\}$/;
const SENTINEL = (name: string) => `@@crab-num:${name}@@`;
const SENTINEL_QUOTED = /"@@crab-num:(\w+)@@"/g;

function asSentinel(v: unknown): unknown {
  if (typeof v !== "string") return v;
  const m = TOKEN.exec(v);
  return m ? SENTINEL(m[1]) : v;
}

/** Copy of `node` where numeric-position tokens under any `allocation` are sentinels. */
function markNumericTokens(node: unknown, inAllocation = false): unknown {
  if (Array.isArray(node)) return node.map((x) => markNumericTokens(x, inAllocation));
  if (!node || typeof node !== "object") return node;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (inAllocation && NUMERIC_ALLOC_KEYS.has(k)) out[k] = asSentinel(v);
    else if (inAllocation && k === "split" && Array.isArray(v)) out[k] = v.map(asSentinel);
    else out[k] = markNumericTokens(v, inAllocation || k === "allocation");
  }
  return out;
}

/** The group's config with `global_options.name` set to the group tag when the
 * experiment sets no name of its own. Returns a copy; the group is never modified. */
function withRunName(group: SbatchmanGroup): CrabConfig {
  const name = group.config.global_options.name;
  const hasName = typeof name === "string" && name.trim() !== "";
  if (hasName || !group.tag.trim()) return group.config;
  return { ...group.config, global_options: { ...group.config.global_options, name: group.tag } };
}

/** The config with `retain_files` / `save_app_output` set to false in its global options when
 * the campaign unchecks that box. A checked box leaves the config as it is. Returns a copy. */
function withRunFiles(config: CrabConfig, run: RunFilesFlags): CrabConfig {
  const off: Record<string, boolean> = {};
  if (run.keepRunFiles === false) off.retain_files = false;
  if (run.saveAppOutput === false) off.save_app_output = false;
  if (!Object.keys(off).length) return config;
  return { ...config, global_options: { ...config.global_options, ...off } };
}

/** config.json text, with numeric-position placeholders unquoted. */
function configJson(group: SbatchmanGroup, run: RunFilesFlags = {}): string {
  const config = withRunFiles(withRunName(group), run);
  return JSON.stringify(markNumericTokens(config), null, 2).replace(SENTINEL_QUOTED, "{$1}");
}

/** A shell variable the group wants bash to expand: `$NAME` or `${NAME}`. A `{var}`
 * placeholder has no `$` and is SbatchMan's, not the shell's. */
const SHELL_VARIABLE = /\$(?:[A-Za-z_][A-Za-z0-9_]*|\{[A-Za-z_][A-Za-z0-9_]*\})/;

/** True when the config.json text holds a shell variable, so its heredoc must be
 * unquoted (`<<JSON`) for bash to expand it, as in examples/sbatchman/qe-alone.yaml. */
export function needsShellExpansion(configText: string): boolean {
  return SHELL_VARIABLE.test(configText);
}

/** What an unquoted heredoc would change in the JSON text. A literal backslash is the
 * two characters `\\` in JSON text (a quote or newline is `\"` or `\n`, which an unquoted
 * heredoc leaves alone), so this finds only real backslashes. */
const UNQUOTED_HAZARDS: Array<[string, RegExp]> = [
  ["a backtick", /`/],
  ["a backslash", /\\\\/],
  ["$(", /\$\(/],
  ["a $ before a digit or one of @ * # ? ! $ -", /\$[0-9@*#?!$-]/],
];

/** The bash heredoc lines (at column 0) that write config.json. They become one
 * YAML block scalar, so the heredoc body and its `JSON` terminator reach bash at
 * column 0. The heredoc is quoted (`<<'JSON'`, no expansion) unless the config uses a
 * shell variable such as $CRAB_ROOT. environment.json is NOT written here (ADR-045):
 * the job environment comes from the SbatchMan config, which `crab worker` inherits. */
function preprocessLines(campaign: SbatchmanCampaign, group: SbatchmanGroup): string[] {
  const json = configJson(group, campaign);
  const opener = needsShellExpansion(json) ? "<<JSON" : "<<'JSON'";
  return [
    `mkdir -p "${WORKDIR}"`,
    `cat > "${WORKDIR}/config.json" ${opener}`,
    ...json.split("\n"),
    "JSON",
  ];
}

/** The file name the jobs file is written under: the backend's `campaign_slug` (lower-case,
 * runs of non-alphanumerics become `-`, at most 60 characters, `jobs` when nothing is left)
 * plus `.yaml`. */
export function campaignFileName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return `${slug || "jobs"}.yaml`;
}

/** Compose the full SbatchMan jobs YAML for a campaign. */
export function composeCampaignYaml(campaign: SbatchmanCampaign): string {
  const doc: Record<string, unknown> = {};
  const configsFile = campaign.configsFile?.trim();
  if (configsFile) doc.configs = configsFile;
  const campaignVars = varsObject(campaign.variables);
  if (Object.keys(campaignVars).length) doc.variables = campaignVars;
  doc.jobs = campaign.groups.map((group) => {
    const job: Record<string, unknown> = { config: group.configName, tag: group.tag };
    const groupVars = varsObject(group.variables);
    if (Object.keys(groupVars).length) job.variables = groupVars;
    // Trailing newline so the heredoc's `JSON` terminator line is newline-ended.
    job.preprocess = preprocessLines(campaign, group).join("\n") + "\n";
    job.command = `crab worker --workdir "${WORKDIR}"`;
    return job;
  });
  // lineWidth -1: never fold long lines (the preprocess script must stay verbatim).
  return yaml.dump(doc, { lineWidth: -1, noRefs: true });
}

// -- Validation ---------------------------------------------------------------

function varIssues(vars: SbatchmanVar[], where: string): string[] {
  const issues: string[] = [];
  const seen = new Set<string>();
  for (const v of vars) {
    const name = varName(v);
    if (!name) {
      issues.push(`${where}: a variable has no name.`);
      continue;
    }
    if (!IDENTIFIER_RE.test(name)) {
      issues.push(`${where}: variable "${name}" can only use letters, digits and underscores.`);
      continue;
    }
    if (seen.has(name)) issues.push(`${where}: "${name}" is defined twice.`);
    seen.add(name);
    if (!v.values.length) issues.push(`${where}: variable "${name}" has no values.`);
  }
  return issues;
}

/** The catalog as validateDraft should see it for one group: a wrapper path written with a
 * {var} placeholder is resolved by SbatchMan at launch, so its first-combination form must not
 * be flagged (validateDraft only skips paths that still hold a placeholder). */
function catalogForGroup(
  group: SbatchmanGroup,
  combo: Record<string, string>,
  catalog: WrapperCatalog | undefined,
): WrapperCatalog | undefined {
  if (!catalog) return undefined;
  const wrappers = new Set(catalog.wrappers);
  for (const exp of Object.values(group.config.experiments ?? {}))
    for (const app of Object.values(exp.apps ?? {}))
      if (typeof app.path === "string" && app.path.includes("{"))
        wrappers.add(substitute(app.path, combo).trim());
  return { cluster: catalog.cluster, wrappers };
}

/** How many variable combinations of one group are checked (and expanded for the tag check). */
const COMBO_CAP = 200;

/** Keys the CRAB worker refuses in an app when SbatchMan provides the environment
 * (cli/orchestrator.py `_SBATCHMAN_LIMITS`); the text says what to do instead. */
const WORKER_REFUSED: Record<string, string> = {
  cpus: "the worker takes the cores from the SbatchMan allocation",
  bind: "the worker has no node topology to bind to",
};

/** The worker's "not set": None, "", [] or {}. */
function isEmptyValue(v: unknown): boolean {
  if (v == null || v === "") return true;
  if (Array.isArray(v)) return v.length === 0;
  return typeof v === "object" && Object.keys(v).length === 0;
}

/** One problem per app key the worker would refuse. The worker reads these keys off the app
 * dict (`bind` only ever lives among the editor's extra options) and ignores empty values. */
function workerRefusals(group: SbatchmanGroup, where: string): string[] {
  const out: string[] = [];
  for (const [expName, exp] of Object.entries(group.config.experiments ?? {}))
    for (const [appKey, app] of Object.entries(exp.apps ?? {}))
      for (const [key, reason] of Object.entries(WORKER_REFUSED)) {
        if (!isEmptyValue(app[key]))
          out.push(
            `${where}: experiment "${expName}", app ${appKey} sets ${key}: ${reason}; remove it.`,
          );
      }
  return out;
}

/** An unquoted heredoc lets bash rewrite backticks, `$(`, and backslashes: refuse them in a
 * group that uses a shell variable, where the quoted form is not available. */
function unquotedHeredocIssues(group: SbatchmanGroup, where: string): string[] {
  const json = configJson(group);
  if (!needsShellExpansion(json)) return [];
  return UNQUOTED_HAZARDS.filter(([, pattern]) => pattern.test(json)).map(
    ([what]) =>
      `${where}: this group uses a shell variable such as $CRAB_ROOT, so bash expands its config text and it may not contain ${what}; remove it, or remove the variable.`,
  );
}

/** What a variable VALUE adds to an unquoted heredoc: the template check cannot see it, because
 * the template holds `{var}` where the value goes. Hazards the template already has are reported
 * once, by unquotedHeredocIssues. */
function valueHazards(template: string, text: string): string[] {
  if (!needsShellExpansion(template)) return [];
  return UNQUOTED_HAZARDS.filter(
    ([, pattern]) => pattern.test(text) && !pattern.test(template),
  ).map(([what]) => what);
}

/** The problems of ONE variable combination: config.json with it substituted, then validateDraft. */
function comboIssues(
  group: SbatchmanGroup,
  template: string,
  combo: Record<string, string>,
  catalog: WrapperCatalog | undefined,
): string[] {
  const text = substitute(template, combo);
  const hazards = valueHazards(template, text);
  if (hazards.length)
    return [
      `a variable value puts ${hazards.join(", ")} in a config that bash expands (the group uses a shell variable such as $CRAB_ROOT); change the value.`,
    ];
  let config: unknown;
  try {
    config = JSON.parse(text);
  } catch {
    return ["a variable value makes config.json invalid (a text value in a numeric field?)."];
  }
  return validateDraft(fromConfig(config as CrabConfig), catalogForGroup(group, combo, catalog));
}

/** Problems of the first bad combination (up to COMBO_CAP), prefixed by the values that cause
 * them. Only the variables with several values are named; the first combination keeps its
 * plain messages. */
function groupExperimentIssues(
  campaign: SbatchmanCampaign,
  group: SbatchmanGroup,
  where: string,
  catalog: WrapperCatalog | undefined,
): string[] {
  const vars = usedVars(campaign, group);
  const template = configJson(group);
  const combos = cartesian(vars, COMBO_CAP);
  for (const [k, combo] of (combos.length ? combos : [{}]).entries()) {
    const found = comboIssues(group, template, combo, catalog);
    if (!found.length) continue;
    const values = vars.filter((v) => v.values.length > 1).map((v) => `${v.name}=${combo[v.name]}`);
    const prefix = k === 0 || !values.length ? "" : `with ${values.join(", ")}: `;
    return found.map((m) => `${where}: ${prefix}${m}`);
  }
  return [];
}

/** Everything that would make the generated YAML fail at `sbatchman launch` or give the
 * CRAB worker a bad config. Each group's experiment is checked the way the engine gets
 * it: config.json with each variable combination substituted (the first 200), then
 * validateDraft; only the first bad combination is reported. Also: keys the worker refuses,
 * empty tags, and (config, tag) pairs two groups share after expansion, which SbatchMan
 * skips without a message (ADR-045). With a catalog (the write target's wrappers) a wrapper
 * path the cluster lacks is a problem too. */
export function validateCampaign(campaign: SbatchmanCampaign, catalog?: WrapperCatalog): string[] {
  const issues = varIssues(campaign.variables, "Jobs file variables");
  const firstGroupOfPair = new Map<string, number>();
  const reported = new Set<string>();
  campaign.groups.forEach((group, i) => {
    const where = group.tag.trim() ? `Group "${group.tag.trim()}"` : `Group #${i + 1}`;
    issues.push(...varIssues(group.variables, where));
    if (!group.configName.trim()) issues.push(`${where}: set the SbatchMan config it runs with.`);
    if (!group.tag.trim())
      issues.push(`Group #${i + 1} has no tag: give it one, for example run_{nodes}.`);
    issues.push(...workerRefusals(group, where));
    issues.push(...unquotedHeredocIssues(group, where));

    // Same (config, tag) in two groups after expansion: SbatchMan skips the later jobs.
    if (group.tag.trim() && group.configName.trim()) {
      const names = tokenNames([group.tag, group.configName]);
      const tagVars = effectiveVars(campaign, group).filter((v) => names.has(v.name));
      const pairs = new Set(
        cartesian(tagVars, COMBO_CAP).map((combo) =>
          JSON.stringify([substitute(group.configName, combo), substitute(group.tag, combo)]),
        ),
      );
      for (const pair of pairs) {
        const first = firstGroupOfPair.get(pair);
        if (first === undefined) firstGroupOfPair.set(pair, i);
        else if (!reported.has(`${first}:${i}`)) {
          reported.add(`${first}:${i}`);
          const [config, tag] = JSON.parse(pair) as [string, string];
          issues.push(
            `Groups #${first + 1} and #${i + 1} both run config "${config}" with tag "${tag}": SbatchMan skips the second one without a message. Give each group its own tag.`,
          );
        }
      }
    }

    const defined = new Set(effectiveVars(campaign, group).map(varName));
    const referenced = tokenNames([group.tag, group.configName, JSON.stringify(group.config)]);
    const unknown = [...referenced].filter(([n, plain]) => plain && !defined.has(n));
    for (const [n] of unknown) issues.push(`${where}: {${n}} is not a defined variable.`);
    if (unknown.length) return; // the experiment can't be checked with unresolved tokens

    issues.push(...groupExperimentIssues(campaign, group, where, catalog));
  });
  return issues;
}

// -- Reading a jobs file back (Open) --------------------------------------------
//
// parseJobsFile is the inverse of composeCampaignYaml for the files that function writes. It
// accepts nothing else: any key, line or value the editor would not write back is refused with
// the cause, so a file is never opened lossy. The last step proves it: the parsed state is
// composed again and must equal the file in every key and in the whole config.json.

/** One group as the editor holds it: its own `Draft` with exactly one experiment. */
export interface ParsedJobsGroup {
  tag: string;
  configName: string;
  variables: SbatchmanVar[];
  draft: Draft;
}

/** The editor state a jobs file stands for. */
export interface ParsedJobsFile {
  configsFile: string;
  keepRunFiles: boolean;
  saveAppOutput: boolean;
  variables: SbatchmanVar[];
  groups: ParsedJobsGroup[];
}

export type ParseJobsFileResult =
  { ok: true; state: ParsedJobsFile } | { ok: false; reason: string };

class Refusal extends Error {}

function refuse(reason: string): never {
  throw new Refusal(reason);
}

const WORKER_COMMAND = `crab worker --workdir "${WORKDIR}"`;
const MKDIR_LINE = `mkdir -p "${WORKDIR}"`;
const CAT_PREFIX = `cat > "${WORKDIR}/config.json" `;
const SENTINEL_VALUE = /^@@crab-num:(\w+)@@$/;
const BARE_TOKEN = /\{([A-Za-z_][A-Za-z0-9_]*)\}/y;

/** The config.json text with each `{var}` outside a JSON string written as the sentinel string
 * markNumericTokens uses, so JSON.parse can read it and a quoted `"{var}"` stays distinct. */
function sentinelizeBareTokens(text: string): string {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === "\\") {
        out += text[i + 1] ?? "";
        i++;
      } else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === "{") {
      BARE_TOKEN.lastIndex = i;
      const m = BARE_TOKEN.exec(text);
      if (m) {
        out += `"${SENTINEL(m[1])}"`;
        i += m[0].length - 1;
        continue;
      }
    }
    out += c;
  }
  return out;
}

/** The sentinel strings turned back into the `{var}` text they stand for. */
function restoreTokens(node: unknown): unknown {
  if (typeof node === "string") {
    const m = SENTINEL_VALUE.exec(node);
    return m ? `{${m[1]}}` : node;
  }
  if (Array.isArray(node)) return node.map(restoreTokens);
  if (node && typeof node === "object")
    return Object.fromEntries(
      Object.entries(node as Record<string, unknown>).map(([k, v]) => [k, restoreTokens(v)]),
    );
  return node;
}

interface JobParts {
  config: unknown;
  tag: unknown;
  variables: unknown;
  opener: string;
  /** config.json parsed with unquoted placeholders as sentinel strings. */
  body: unknown;
}

interface DocParts {
  configs: unknown;
  variables: unknown;
  jobs: JobParts[];
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** Split a preprocess script into the heredoc opener and the parsed config.json. */
function readPreprocess(preprocess: string, where: string): { opener: string; body: unknown } {
  const lines = preprocess.split("\n");
  if (lines.pop() !== "") refuse(`${where}: preprocess must end with a newline.`);
  if (lines[0] !== MKDIR_LINE)
    refuse(
      `${where}: preprocess does not start with ${MKDIR_LINE} (found: ${lines[0] ?? "nothing"}).`,
    );
  const opener = lines[1] ?? "";
  if (opener !== `${CAT_PREFIX}<<'JSON'` && opener !== `${CAT_PREFIX}<<JSON`)
    refuse(
      `${where}: the second preprocess line is not the config.json heredoc the editor writes.`,
    );
  const end = lines.indexOf("JSON", 2);
  if (end < 0) refuse(`${where}: the config.json heredoc has no JSON terminator line.`);
  if (end !== lines.length - 1)
    refuse(
      `${where}: preprocess has an extra line after the config.json heredoc (${lines[end + 1]}).`,
    );
  const text = lines.slice(2, end).join("\n");
  try {
    return { opener, body: JSON.parse(sentinelizeBareTokens(text)) };
  } catch (e) {
    return refuse(
      `${where}: config.json in preprocess is not valid JSON (${(e as Error).message}).`,
    );
  }
}

const DOC_KEYS = ["configs", "variables", "jobs"];
const JOB_KEYS = ["config", "tag", "variables", "preprocess", "command"];

/** The pieces of a jobs file the editor models, with a refusal for everything it does not. */
function readDoc(text: string): DocParts {
  let doc: unknown;
  try {
    doc = yaml.load(text);
  } catch (e) {
    return refuse(`This is not valid YAML (${(e as Error).message.split("\n")[0]}).`);
  }
  if (!isRecord(doc))
    return refuse("The file is not a YAML mapping with configs, variables and jobs.");
  for (const key of Object.keys(doc))
    if (!DOC_KEYS.includes(key))
      refuse(`The file has a "${key}" key; the editor only knows configs, variables and jobs.`);
  if (!Array.isArray(doc.jobs) || !doc.jobs.length) refuse("The file has no jobs.");
  const jobs = (doc.jobs as unknown[]).map((raw, i): JobParts => {
    const where = `Job #${i + 1}`;
    if (!isRecord(raw)) return refuse(`${where} is not a mapping.`);
    for (const key of Object.keys(raw))
      if (!JOB_KEYS.includes(key))
        refuse(
          `${where} has a "${key}" key; the editor only knows config, tag, variables, preprocess and command.`,
        );
    if (typeof raw.preprocess !== "string") return refuse(`${where} has no preprocess script.`);
    if (raw.command !== WORKER_COMMAND)
      refuse(`${where} runs a command other than ${WORKER_COMMAND}.`);
    const { opener, body } = readPreprocess(raw.preprocess, where);
    return { config: raw.config, tag: raw.tag, variables: raw.variables, opener, body };
  });
  return { configs: doc.configs, variables: doc.variables, jobs };
}

/** The first place two values differ, as a path, or null when they are equal. Key order is ignored. */
function firstDifference(a: unknown, b: unknown, path: string): string | null {
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return path;
    for (let i = 0; i < a.length; i++) {
      const d = firstDifference(a[i], b[i], `${path}[${i}]`);
      if (d) return d;
    }
    return null;
  }
  if (isRecord(a) || isRecord(b)) {
    if (!isRecord(a) || !isRecord(b)) return path;
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const d = firstDifference(a[k], b[k], `${path}.${k}`);
      if (d) return d;
    }
    return null;
  }
  return Object.is(a, b) ? null : path;
}

/** `variables` as the editor holds them: lists of text or numbers under plain names. */
function readVariables(raw: unknown, where: string): SbatchmanVar[] {
  if (raw === undefined) return [];
  if (!isRecord(raw)) return refuse(`${where}: "variables" is not a mapping of lists.`);
  return Object.entries(raw).map(([name, values]) => {
    if (name.startsWith("__"))
      return refuse(
        `${where}: variable "${name}" is a SbatchMan special (such as __map__) the editor does not model.`,
      );
    if (!IDENTIFIER_RE.test(name))
      return refuse(
        `${where}: variable name "${name}" can only use letters, digits and underscores.`,
      );
    if (!Array.isArray(values))
      return refuse(`${where}: variable "${name}" is not a list of values (a glob or a mapping?).`);
    for (const v of values)
      if (typeof v !== "string" && typeof v !== "number")
        refuse(`${where}: variable "${name}" has a value that is not text or a number.`);
    return { name, values: values as Array<string | number> };
  });
}

/** Read a jobs file into the editor's state, or say why the editor cannot hold it. */
export function parseJobsFile(text: string): ParseJobsFileResult {
  try {
    const parts = readDoc(text);
    if (parts.configs !== undefined && typeof parts.configs !== "string")
      refuse('The "configs" key is not a path.');
    const variables = readVariables(parts.variables, "Jobs file variables");

    const configs = parts.jobs.map((job, i) => {
      const where = `Job #${i + 1}`;
      if (typeof job.config !== "string" || typeof job.tag !== "string")
        refuse(`${where} needs a text config and a text tag.`);
      const config = restoreTokens(job.body);
      const experiments = isRecord(config) ? config.experiments : undefined;
      const count = isRecord(experiments) ? Object.keys(experiments).length : 0;
      if (count !== 1)
        refuse(
          `${where} (${String(job.tag)}) has ${count} experiments in its config.json; the editor holds exactly one per job.`,
        );
      return config as Record<string, unknown>;
    });

    // A "Run files" checkbox is the same flag written into every job: lift it back out.
    const lift = (key: "retain_files" | "save_app_output"): boolean => {
      const all = configs.every(
        (c) => isRecord(c.global_options) && c.global_options[key] === false,
      );
      if (all) for (const c of configs) delete (c.global_options as Record<string, unknown>)[key];
      return !all;
    };
    const keepRunFiles = lift("retain_files");
    const saveAppOutput = lift("save_app_output");

    const groups = parts.jobs.map((job, i): ParsedJobsGroup => {
      const where = `Job #${i + 1}`;
      const tag = job.tag as string;
      const config = configs[i];
      // The editor names a run after its tag when the config sets no name, so a name equal to
      // the tag is not part of the model.
      const options = isRecord(config.global_options) ? config.global_options : {};
      if (options.name === tag) delete options.name;
      else if ((options.name === undefined || options.name === "") && tag.trim())
        refuse(
          `${where} (${tag}): its config.json sets no global_options.name; the editor names each run after its tag.`,
        );
      return {
        tag,
        configName: job.config as string,
        variables: readVariables(job.variables, `${where} (${tag})`),
        draft: fromConfig(config as unknown as CrabConfig),
      };
    });

    const state: ParsedJobsFile = {
      configsFile: (parts.configs as string | undefined) ?? "",
      keepRunFiles,
      saveAppOutput,
      variables,
      groups,
    };

    // Proof that nothing is lost: what the editor writes for this state is this file.
    const written = readDoc(
      composeCampaignYaml({
        configsFile: state.configsFile,
        keepRunFiles: state.keepRunFiles,
        saveAppOutput: state.saveAppOutput,
        variables: state.variables,
        groups: state.groups.map((g) => ({
          tag: g.tag,
          configName: g.configName,
          variables: g.variables,
          config: toConfig(g.draft),
        })),
      }),
    );
    const where = firstDifference(parts, written, "file");
    if (where)
      refuse(
        `The editor would not write this file back unchanged (first difference at ${where.replace(/^file\.?/, "")}), so it is not opened.`,
      );
    return { ok: true, state };
  } catch (e) {
    if (e instanceof Refusal) return { ok: false, reason: e.message };
    throw e;
  }
}

/** The "SbatchMan config" field's placeholder and hint: what name goes there and where it
 * comes from. The names in the cluster's configs file are offered as suggestions. */
export const CONFIG_PLACEHOLDER = "crab_run";
export const CONFIG_HINT =
  "Name of a config in the umbrella's configs file; names found there are suggested.";

/** Every word of the shared and group variable editors. A rename is an edit here only. */
export const VARIABLES_COPY = {
  /** Where the shared variables are edited. */
  settingsName: "Jobs file settings",
  sharedTitle: "Shared variables",
  replaceButton: "Replace for this group",
  used: "used",
  unused: "not used here",
  replacedHere: "replaced here",
  replacesShared: "replaces the shared one",
} as const;

/**
 * The first sentence of a longer reason, for a line that shows only that much (the whole text
 * goes in a tooltip). A sentence ends at a dot, "!" or "?" followed by a space or the end of the
 * text, so the dots inside a path or a file name do not end it. Without such an end the trimmed
 * text is returned whole.
 */
export function firstSentence(text: string): string {
  const t = text.trim();
  const end = t.search(/[.!?](\s|$)/);
  return end === -1 ? t : t.slice(0, end + 1);
}
