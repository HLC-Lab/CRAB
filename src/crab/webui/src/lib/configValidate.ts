// Shape validation of the editor's draft model: the structural checks that make a
// config well-formed enough to submit, mirroring the engine's pre-submit checks.
// Pure (no Vue/IO). Only types are imported from config.ts, so there is no runtime
// cycle; config.ts re-exports the public names below.

import type { Draft, EnvRow, LayoutDraft, OptionsDraft, SbatchDraft } from "@/lib/config";
import {
  CORES_MODES,
  LAYOUT_ORDERS,
  LAUNCHER_KINDS,
  PLACEHOLDER,
  hasLayout,
  hostsList,
  isNumeric as _numeric,
} from "@/lib/configShared";

// -- Shape validation --------------------------------------------------------
// Structural checks only (not engine semantics): the things that make a config
// well-formed enough to submit. Returns a list of human-readable issues.

const _posInt = (s: string) => /^[0-9]+$/.test(s.trim()) && parseInt(s, 10) > 0;
// A {name} placeholder, kept as text by toLayout for SbatchMan to substitute.
const _token = (s: string) => PLACEHOLDER.test(s.trim());

/** Validate the tunable option fields. `where` prefixes messages (e.g. an experiment name). */
export function validateOptions(o: OptionsDraft, where = ""): string[] {
  const issues: string[] = [];
  const at = where ? `${where}: ` : "";
  if (o.minruns.trim() && !_posInt(o.minruns))
    issues.push(`${at}min runs must be a positive integer.`);
  if (o.maxruns.trim() && !_posInt(o.maxruns))
    issues.push(`${at}max runs must be a positive integer.`);
  if (
    o.minruns.trim() &&
    o.maxruns.trim() &&
    _posInt(o.minruns) &&
    _posInt(o.maxruns) &&
    parseInt(o.maxruns, 10) < parseInt(o.minruns, 10)
  )
    issues.push(`${at}max runs must be ≥ min runs.`);
  if (o.timeout.trim() && !_numeric(o.timeout))
    issues.push(`${at}timeout must be a number (seconds).`);
  if (o.alpha.trim() && !_numeric(o.alpha)) issues.push(`${at}alpha must be a number.`);
  if (o.beta.trim() && !_numeric(o.beta)) issues.push(`${at}beta must be a number.`);
  issues.push(...validateLauncher(o, at));
  return issues;
}

// Mirrors has_token in core/execution/tokens.py: a "{" anywhere means SbatchMan substitutes later.
function hasBrace(v: unknown): boolean {
  if (typeof v === "string") return v.includes("{");
  if (Array.isArray(v)) return v.some(hasBrace);
  if (v !== null && typeof v === "object") return Object.values(v).some(hasBrace);
  return false;
}

/** Mirrors check_launcher_options in core/execution/launch_checks.py. */
function validateLauncher(o: OptionsDraft, at: string): string[] {
  const issues: string[] = [];
  if (o.launcher.trim() && !hasBrace(o.launcher) && !LAUNCHER_KINDS.includes(o.launcher.trim()))
    issues.push(
      `${at}launcher '${o.launcher.trim()}' must be one of ${LAUNCHER_KINDS.join(", ")}.`,
    );
  const raw = o.launcherFlagsRaw;
  if (raw !== undefined && !hasBrace(raw)) {
    if (!Array.isArray(raw) || !raw.every((f) => typeof f === "string"))
      issues.push(`${at}launcher_flags must be a list of strings.`);
  }
  return issues;
}

/**
 * Mirror of parse_layout in core/allocation/layout.py plus the experiment-layout
 * rules in core/config_checks.py: group names unique, exactly one of nodes
 * (integer >= 1) or share (0 < x <= 100), shares <= 100, order/seed/stride/cores
 * consistent, and an experiment layout without the job-only fields. Returns the
 * defined group names for the per-app `on` checks.
 */
export function validateLayout(
  l: LayoutDraft,
  where = "",
  experiment = false,
  force = false,
): { issues: string[]; groups: Set<string> } {
  const issues: string[] = [];
  const groups = new Set<string>();
  const at = where ? `${where}: ` : "";
  if (!force && !hasLayout(l)) return { issues, groups };

  if (experiment) {
    if (l.switches !== undefined)
      issues.push(
        `${at}layout.switches is only allowed in global_options; an experiment layout re-splits the job's nodes.`,
      );
    if (l.idleWait !== undefined)
      issues.push(
        `${at}layout.idle_wait is only allowed in global_options; an experiment layout re-splits the job's nodes.`,
      );
  }

  const seen = new Set<string>();
  const shares: number[] = [];
  let named = 0;
  l.groups.forEach((g) => {
    const name = g.name.trim();
    const path = name ? `layout.groups.${name}` : "layout.groups";
    if (!name) {
      issues.push(`${at}layout.groups: group names must be non-empty strings.`);
    } else {
      named += 1;
      if (seen.has(name)) issues.push(`${at}layout.groups: duplicate group name "${name}".`);
      else seen.add(name);
      groups.add(name);
    }

    if (experiment) {
      if (g.switch.trim())
        issues.push(
          `${at}${path}.switch is only allowed in global_options; nodes are picked before submit.`,
        );
      if (g.within.trim())
        issues.push(
          `${at}${path}.within is only allowed in global_options; nodes are picked before submit.`,
        );
      if (g.hosts.trim())
        issues.push(
          `${at}${path}.hosts is only allowed in global_options; an experiment layout re-splits the job's nodes.`,
        );
    }

    const nodes = g.nodes.trim();
    const share = g.share.trim();
    if (!!nodes === !!share) {
      issues.push(`${at}${path}: give exactly one of nodes or share.`);
    } else if (nodes) {
      if (!_token(nodes) && !_posInt(nodes))
        issues.push(`${at}${path}.nodes must be an integer of at least 1.`);
    } else {
      const numeric = _numeric(share);
      const amount = Number(share);
      const validShare = numeric && Number.isFinite(amount) && amount > 0 && amount <= 100;
      if (!_token(share) && !validShare)
        issues.push(`${at}${path}.share must be a number above 0 and at most 100.`);
      if (validShare) shares.push(amount);
    }

    if (!experiment) {
      if (g.switch !== "" && !g.switch.trim())
        issues.push(`${at}${path}.switch must be a non-empty switch label.`);
      const hosts = hostsList(g.hosts);
      const within = g.within.trim();
      if (within) {
        if (within !== "near") issues.push(`${at}${path}.within must be near.`);
        else if (g.switch.trim())
          issues.push(
            `${at}${path}.within cannot be combined with switch: a switch label already keeps the group on one leaf.`,
          );
        else if (hosts.length) issues.push(`${at}${path}.within cannot be combined with hosts.`);
      }
      if (hosts.length) {
        if (share) issues.push(`${at}${path}.hosts cannot be combined with share.`);
        const dup = hosts.find((host, index) => hosts.indexOf(host) !== index);
        if (dup) issues.push(`${at}${path}.hosts: host "${dup}" is listed twice.`);
        if (nodes && _posInt(nodes) && !_token(nodes) && hosts.length !== Number(nodes))
          issues.push(`${at}${path}.hosts has ${hosts.length} hosts but nodes is ${nodes}.`);
      }
    }
  });

  if (named === 0 && l.groups.length === 0)
    issues.push(`${at}layout.groups must name at least one group.`);
  const shareSum = shares.reduce((sum, value) => sum + value, 0);
  if (shareSum > 100.1)
    issues.push(
      `${at}layout.groups shares sum to ${Number(shareSum.toFixed(4))}, must not exceed 100.`,
    );

  if (!LAYOUT_ORDERS.includes(l.order))
    issues.push(`${at}layout.order must be one of ${LAYOUT_ORDERS.join(", ")}.`);

  const seed = l.seed.trim();
  if (seed) {
    if (l.order !== "random") issues.push(`${at}layout.seed is only allowed with order random.`);
    else if (!_token(seed) && !/^-?[0-9]+$/.test(seed))
      issues.push(`${at}layout.seed must be an integer.`);
  }
  const stride = l.stride.trim();
  if (stride) {
    if (l.order !== "interleaved")
      issues.push(`${at}layout.stride is only allowed with order interleaved.`);
    else if (!_token(stride) && !_posInt(stride))
      issues.push(`${at}layout.stride must be an integer of at least 1.`);
  }
  const cores = l.cores.trim();
  if (cores && !CORES_MODES.includes(cores))
    issues.push(`${at}layout.cores must be one of ${CORES_MODES.join(", ")}.`);
  return { issues, groups };
}

// Slurm directive keys CRAB writes itself, with what to say instead
// (core/execution/launch_checks.py MANAGED_DIRECTIVES). The engine refuses them.
const TASKS_TAIL = "CRAB sets the task count from numnodes and ppn";
const MANAGED_SBATCH: Record<string, string> = {
  nodes: "use numnodes",
  N: "use numnodes",
  "ntasks-per-node": "use ppn",
  ntasks: TASKS_TAIL,
  n: TASKS_TAIL,
};
const LOG_SBATCH = new Set(["output", "error", "o", "e"]);

// CRAB_* launch variables the engine no longer reads, with their replacement
// (core/execution/settings.py DROPPED_KEYS).
const DROPPED_ENV_KEYS: Record<string, string> = {
  CRAB_WL_MANAGER: "launcher",
  CRAB_SCHEDULER: "scheduler",
  CRAB_MPIRUN: "launchers.mpirun.command",
  CRAB_MPIRUN_ADDITIONAL_FLAGS: "launchers.mpirun.flags",
  CRAB_MPIRUN_MAP_BY_NODE_FLAG: "launchers.mpirun.flags",
  CRAB_MPIRUN_HOSTNAMES_FLAG: "nothing: delete it (mpirun finds the job's nodes itself)",
  CRAB_PINNING_FLAGS: "launchers.srun.flags",
};

/** A directive's key as the engine's merge reads it: leading dashes off, up to "=" or a space. */
function engineDirectiveKey(line: string): string {
  const clean = line.trim().replace(/^-+/, "");
  return clean.includes("=") ? clean.split("=")[0] : clean.split(/\s+/)[0];
}

export function validateSbatch(s: SbatchDraft): string[] {
  const issues: string[] = [];
  for (const line of s.lines.map((l) => l.trim()).filter(Boolean)) {
    const key = engineDirectiveKey(line);
    if (!key) continue;
    const flag = `${key.length === 1 ? "-" : "--"}${key}`;
    if (key in MANAGED_SBATCH)
      issues.push(
        `sbatch_directives: '${line}' sets '${key}', which CRAB manages itself: ${MANAGED_SBATCH[key]}`,
      );
    else if (LOG_SBATCH.has(key))
      issues.push(
        `Slurm directive "${flag}" overrides CRAB's log redirection (allowed, but be aware).`,
      );
  }
  return issues;
}

/** Mirror of placement.parse_cpus: the problem with a core list, or "" when it parses. */
function cpusProblem(text: string): string {
  const cores: number[] = [];
  for (const raw of text.split(",")) {
    const item = raw.trim();
    const span = /^([0-9]+)-([0-9]+)$/.exec(item);
    if (/^[0-9]+$/.test(item)) cores.push(parseInt(item, 10));
    else if (span && parseInt(span[1], 10) <= parseInt(span[2], 10))
      for (let c = parseInt(span[1], 10); c <= parseInt(span[2], 10); c++) cores.push(c);
    else
      return `cpus '${text}' has the invalid item '${item}'; use N or A-B (A <= B), comma-separated`;
  }
  if (new Set(cores).size !== cores.length) return `cpus '${text}' lists a core more than once`;
  return "";
}

/** Mirror of placement.parse_app_env, plus the editor's own row checks. */
function envProblems(rows: EnvRow[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const key = r.key.trim();
    if (!key) {
      if (r.value.trim()) out.push("env: a value needs a variable name");
    } else if (key in DROPPED_ENV_KEYS) {
      out.push(`env: ${key} is no longer read; use ${DROPPED_ENV_KEYS[key]}`);
    } else if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      out.push(`env: key '${key}' is not a valid shell variable name`);
    } else if (seen.has(key)) {
      out.push(`env: '${key}' is listed twice`);
    }
    if (key) seen.add(key);
  }
  return out;
}

/** The target cluster's wrapper catalog: relpaths as the wrappers list holds them. */
export interface WrapperCatalog {
  wrappers: ReadonlySet<string>;
  cluster: string;
}

/**
 * With a catalog, an app path outside it is a problem. A path the catalog cannot judge is never
 * flagged: a {name} placeholder (resolved at run time) or an absolute path. An EMPTY catalog is
 * treated as unknown (the listing may have failed or the clone may be missing), so no check runs
 * rather than flagging every app.
 */
export function validateDraft(d: Draft, catalog?: WrapperCatalog): string[] {
  const issues: string[] = [];
  const numeric = _numeric;

  if (!d.numnodes.trim()) issues.push("Number of nodes is required.");
  else if (!_posInt(d.numnodes)) issues.push("Number of nodes must be a positive integer.");
  if (d.ppn.trim() && !_posInt(d.ppn)) issues.push("Procs per node must be a positive integer.");
  if (!d.experiments.length) issues.push("Add at least one experiment.");
  issues.push(...validateOptions(d.options));
  issues.push(...validateSbatch(d.sbatch));

  const global = validateLayout(d.layout);
  issues.push(...global.issues);
  const globalActive = hasLayout(d.layout);

  const names = new Set<string>();
  d.experiments.forEach((e, ei) => {
    const nm = e.name.trim();
    const label = nm || `#${ei}`;
    if (!nm) issues.push(`Experiment ${label} needs a name.`);
    else if (names.has(nm)) issues.push(`Duplicate experiment name "${nm}".`);
    else names.add(nm);

    issues.push(...validateOptions(e.options, `Experiment "${label}"`));
    if (e.ppn.trim() && !_posInt(e.ppn))
      issues.push(`Experiment "${label}": processes per node must be a positive integer.`);
    // An override REPLACES the global layout entirely, so an app may only use the local groups.
    let groups = global.groups;
    let layoutActive = globalActive;
    if (e.overrideLayout) {
      const local = validateLayout(e.layout, `Experiment "${label}"`, true, true);
      issues.push(...local.issues);
      groups = local.groups;
      layoutActive = true;
    }

    if (!e.apps.length) issues.push(`Experiment "${label}" has no apps.`);
    e.apps.forEach((a, ai) => {
      const wrapperPath = a.path.trim();
      if (!wrapperPath) issues.push(`${label} · app #${ai}: wrapper path is required.`);
      else if (
        catalog &&
        catalog.wrappers.size > 0 &&
        !wrapperPath.includes("{") &&
        !wrapperPath.startsWith("/") &&
        !catalog.wrappers.has(wrapperPath)
      )
        issues.push(`${label} · app #${ai}: wrapper ${wrapperPath} is not on ${catalog.cluster}.`);
      if (a.startKind === "delay" && !numeric(a.startDelay))
        issues.push(`${label} · app #${ai}: start delay must be a number.`);
      if (a.endKind === "timed" && !numeric(a.endTimed))
        issues.push(`${label} · app #${ai}: timed duration must be a number.`);
      if (a.startKind === "after") {
        const ref = parseInt(a.startAfter, 10);
        if (!(ref >= 0 && ref < e.apps.length && ref !== ai))
          issues.push(`${label} · app #${ai}: "after" must reference another app.`);
      }
      if (a.ppn.trim() && !_posInt(a.ppn))
        issues.push(`${label} · app #${ai}: processes per node must be a positive integer.`);
      // The engine skips its placement checks for an app that holds a {name} placeholder.
      const hasToken = a.cpus.includes("{") || a.env.some((r) => (r.key + r.value).includes("{"));
      if (!hasToken) {
        if (a.cpus.trim()) {
          const problem = cpusProblem(a.cpus.trim());
          if (problem) issues.push(`${label} · app #${ai}: ${problem}`);
        }
        for (const problem of envProblems(a.env)) issues.push(`${label} · app #${ai}: ${problem}`);
      }
      if (a.on.length) {
        if (!layoutActive) {
          issues.push(`${label} · app #${ai}: on needs a layout.`);
        } else {
          if (a.startKind === "after")
            issues.push(
              `${label} · app #${ai}: on cannot be set on an app that starts after another; it runs on that app's nodes.`,
            );
          const seenOn = new Set<string>();
          for (const name of a.on) {
            if (!name) {
              issues.push(`${label} · app #${ai}: on group names must be non-empty strings.`);
              continue;
            }
            if (seenOn.has(name)) {
              issues.push(`${label} · app #${ai}: on names group "${name}" twice.`);
              continue;
            }
            seenOn.add(name);
            if (!groups.has(name)) {
              const available = groups.size ? `: ${[...groups].join(", ")}` : "";
              issues.push(
                `${label} · app #${ai}: on names group "${name}", which is not in the layout's groups${available}.`,
              );
            }
          }
        }
      }
    });
  });
  return issues;
}
