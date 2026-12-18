/**
 * Values the engine accepts that the editor must keep meaning-for-meaning. Expected values come
 * from the engine source cited in each describe, not from config.ts.
 */
import { describe, expect, it } from "vitest";

import {
  cloneLayout,
  fromConfig,
  fromLayout,
  fromSbatch,
  toConfig,
  toLayout,
  toSbatch,
  validateDraft,
  validateLayout,
  validateSbatch,
} from "@/lib/config";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- engine JSON is untyped here
type AnyObj = Record<string, any>;

const oneApp = (app: AnyObj, global: AnyObj = {}): AnyObj => ({
  global_options: { numnodes: "4", ...global },
  experiments: { ex1: { apps: { 0: { path: "a.py", ...app } } } },
});

describe("text booleans (core/config_checks.py parse_bool: 'true'/'false' in any case)", () => {
  it("keeps convergeall, retain_files and save_app_output false when they arrive as text", () => {
    const round = toConfig(
      fromConfig(
        oneApp({}, { convergeall: "false", retain_files: "False", save_app_output: "False" }),
      ),
    );
    expect(round.global_options.convergeall).toBe(false);
    expect(round.global_options.retain_files).toBe(false);
    expect(round.global_options.save_app_output).toBe(false);
  });

  it("keeps text true as true", () => {
    const round = toConfig(
      fromConfig(
        oneApp({}, { convergeall: "TRUE", retain_files: "true", save_app_output: "true" }),
      ),
    );
    expect(round.global_options.convergeall).toBe(true);
    expect(round.global_options.retain_files).toBe(true);
    expect(round.global_options.save_app_output).toBe(true);
  });
});

describe("text collect (core/experiment/apps.py reads collect with parse_bool)", () => {
  it("keeps an app measured when collect arrives as text", () => {
    const round = toConfig(fromConfig(oneApp({ collect: "True" })));
    expect(round.experiments.ex1.apps[0].collect).toBe(true);
  });
});

describe("placeholder tokens in layout numerics (SbatchMan substitutes {name} before the engine)", () => {
  it("keeps tokens as declared values, in group order, next to numbers", () => {
    const config = oneApp(
      { on: ["g1"] },
      {
        layout: {
          groups: { g1: { share: "{a}" }, g2: { share: 50 } },
          order: "interleaved",
          stride: "{k}",
        },
      },
    );
    config.experiments.ex1.apps[1] = { path: "b.py", on: ["g2"] };
    const round = toConfig(fromConfig(config));
    expect(round.global_options.layout).toEqual({
      groups: { g1: { share: "{a}" }, g2: { share: 50 } },
      order: "interleaved",
      stride: "{k}",
    });
  });
});

describe("placeholder tokens pass validation where they are saved (toLayout keeps them)", () => {
  const issues = (layout: AnyObj): string[] => validateLayout(fromLayout(layout)).issues;

  it("accepts {name} tokens in group shares and nodes", () => {
    expect(issues({ groups: { v: { share: "{s}" }, x: { share: "{t}" } } })).toEqual([]);
    expect(issues({ groups: { v: { nodes: "{n}" } } })).toEqual([]);
  });

  it("accepts {name} tokens in stride and seed", () => {
    expect(issues({ groups: { g: { nodes: 1 } }, order: "interleaved", stride: "{k}" })).toEqual(
      [],
    );
    expect(issues({ groups: { g: { nodes: 1 } }, order: "random", seed: "{r}" })).toEqual([]);
  });

  it("still rejects text that is neither a number nor a token", () => {
    expect(issues({ groups: { v: { share: "half" } } })).toEqual([
      "layout.groups.v.share must be a number above 0 and at most 100.",
    ]);
  });
});

describe("sbatch directives follow the engine (core/execution/launch_checks.py MANAGED_DIRECTIVES)", () => {
  const warn = (lines: string[]) => validateSbatch(fromSbatch(lines));
  const useNumnodes = (text: string, key: string) =>
    `sbatch_directives: '${text}' sets '${key}', which CRAB manages itself: use numnodes`;
  const tasks = "CRAB sets the task count from numnodes and ppn";

  // The engine refuses these (the editor used to only warn that they would be ignored).
  it("refuses nodes, N, ntasks-per-node, ntasks and n with the engine's message", () => {
    expect(warn(["--nodes=2"])).toEqual([useNumnodes("--nodes=2", "nodes")]);
    expect(warn(["-N 2"])).toEqual([useNumnodes("-N 2", "N")]);
    expect(warn(["--ntasks-per-node=4"])).toEqual([
      "sbatch_directives: '--ntasks-per-node=4' sets 'ntasks-per-node', which CRAB manages itself: use ppn",
    ]);
    expect(warn(["--ntasks=8"])).toEqual([
      `sbatch_directives: '--ntasks=8' sets 'ntasks', which CRAB manages itself: ${tasks}`,
    ]);
    expect(warn(["-n 8"])).toEqual([
      `sbatch_directives: '-n 8' sets 'n', which CRAB manages itself: ${tasks}`,
    ]);
  });

  it("refuses a managed directive written in the dict form too", () => {
    const d = fromSbatch({ nodes: "2", exclusive: true });
    expect(validateSbatch(d)).toHaveLength(1);
  });

  it("warns on the short log flags -o and -e like --output and --error", () => {
    expect(warn(["-o out.log", "-e err.log"])).toEqual([
      'Slurm directive "-o" overrides CRAB\'s log redirection (allowed, but be aware).',
      'Slurm directive "-e" overrides CRAB\'s log redirection (allowed, but be aware).',
    ]);
    expect(warn(["--output=o.log", "--error=e.log"])).toHaveLength(2);
  });

  it("leaves directives the engine passes through alone", () => {
    expect(warn(["--exclusive", "-J myjob", "--time=00:10:00"])).toEqual([]);
  });
});

describe("sbatch list form keeps short flags as written (Slurm takes -J name, -o file)", () => {
  it("does not add dashes to a directive that already has one", () => {
    expect(toSbatch(fromSbatch(["-J myjob", "--exclusive", "time=00:10:00"]))).toEqual([
      "-J myjob",
      "--exclusive",
      "--time=00:10:00",
    ]);
  });
});

describe("launcher options (core/execution/launch_checks.py check_launcher_options)", () => {
  const withOptions = (global: AnyObj, local?: AnyObj): AnyObj => ({
    global_options: { numnodes: "4", ...global },
    experiments: {
      ex1: { apps: { 0: { path: "a.py" } }, ...(local ? { local_options: local } : {}) },
    },
  });
  const launcherIssues = (config: AnyObj) =>
    validateDraft(fromConfig(config)).filter((m) => /launcher/.test(m));

  it("refuses a launcher outside srun, mpirun, direct", () => {
    expect(launcherIssues(withOptions({ launcher: "pbs" }))).toEqual([
      "launcher 'pbs' must be one of srun, mpirun, direct.",
    ]);
  });

  it("names the experiment when the bad launcher is a local override", () => {
    expect(launcherIssues(withOptions({}, { launcher: "pbs" }))).toEqual([
      "Experiment \"ex1\": launcher 'pbs' must be one of srun, mpirun, direct.",
    ]);
  });

  it("refuses launcher_flags that are not a list of strings", () => {
    const msg = "launcher_flags must be a list of strings.";
    expect(launcherIssues(withOptions({ launcher_flags: ["-v", 3] }))).toEqual([msg]);
    expect(launcherIssues(withOptions({ launcher_flags: "-v" }))).toEqual([msg]);
  });

  it("keeps a non-string flag in the config until the user edits it", () => {
    const round = toConfig(fromConfig(withOptions({ launcher_flags: ["-v", 3] })));
    expect(round.global_options.launcher_flags).toEqual(["-v", 3]);
  });

  it("skips both checks on {name} placeholders, like the engine", () => {
    expect(launcherIssues(withOptions({ launcher: "{l}", launcher_flags: "{f}" }))).toEqual([]);
    const round = toConfig(fromConfig(withOptions({ launcher: "{l}", launcher_flags: "{f}" })));
    expect(round.global_options.launcher).toBe("{l}");
    expect(round.global_options.launcher_flags).toBe("{f}");
  });
});

describe("layout rules (core/allocation/layout.py parse_layout, core/config_checks.py)", () => {
  const layoutIssues = (layout: AnyObj, experiment = false): string[] =>
    validateLayout(fromLayout(layout), "", experiment).issues;

  it("keeps the layout fields as loaded", () => {
    const l = fromLayout({
      groups: { a: { nodes: 2, switch: "s1" }, b: { share: 50 } },
      switches: { s1: { from: "s2", distance: "near" } },
      order: "random",
      seed: 7,
      cores: "shared",
      strict: false,
      idle_wait: 5,
    });
    expect(l.groups.map((g) => g.name)).toEqual(["a", "b"]);
    expect(l.order).toBe("random");
    expect(l.seed).toBe("7");
    expect(l.cores).toBe("shared");
    expect(l.strict).toBe("false");
    expect(l.switches).toEqual({ s1: { from: "s2", distance: "near" } });
    expect(l.idleWait).toBe(5);
    expect(
      layoutIssues({ groups: { a: { nodes: 2 }, b: { share: 50 } }, cores: "shared" }),
    ).toEqual([]);
  });

  it("accepts order, stride, seed, cores and strict combinations", () => {
    expect(
      layoutIssues({
        groups: { a: { nodes: 1 }, b: { share: 50 } },
        order: "interleaved",
        stride: 2,
        cores: "shared",
        strict: false,
      }),
    ).toEqual([]);
    expect(
      layoutIssues({ groups: { a: { share: 50 }, b: { share: 50 } }, order: "random", seed: -7 }),
    ).toEqual([]);
  });

  it("requires exactly one of nodes or share per group", () => {
    const msg = (name: string) => `layout.groups.${name}: give exactly one of nodes or share.`;
    expect(layoutIssues({ groups: { a: {} } })).toEqual([msg("a")]);
    expect(layoutIssues({ groups: { a: { nodes: 1, share: 50 } } })).toEqual([msg("a")]);
  });

  it("requires nodes to be an integer of at least 1", () => {
    const msg = "layout.groups.a.nodes must be an integer of at least 1.";
    expect(layoutIssues({ groups: { a: { nodes: 0 } } })).toEqual([msg]);
    expect(layoutIssues({ groups: { a: { nodes: 1.5 } } })).toEqual([msg]);
    expect(layoutIssues({ groups: { a: { nodes: "abc" } } })).toEqual([msg]);
  });

  it("requires share to be above 0 and at most 100", () => {
    const msg = "layout.groups.a.share must be a number above 0 and at most 100.";
    expect(layoutIssues({ groups: { a: { share: 0 } } })).toEqual([msg]);
    expect(layoutIssues({ groups: { a: { share: 120 } } })).toEqual([msg]);
    expect(layoutIssues({ groups: { a: { share: "half" } } })).toEqual([msg]);
  });

  it("refuses shares summing above 100", () => {
    expect(layoutIssues({ groups: { a: { share: 60 }, b: { share: 50 } } })).toEqual([
      "layout.groups shares sum to 110, must not exceed 100.",
    ]);
  });

  it("refuses duplicate group names", () => {
    const l = fromLayout({ groups: { a: { nodes: 1 } } });
    l.groups.push({ ...l.groups[0] });
    expect(validateLayout(l).issues).toEqual(['layout.groups: duplicate group name "a".']);
  });

  it("refuses an unknown order", () => {
    expect(layoutIssues({ groups: { a: { nodes: 1 } }, order: "shuffled" })).toEqual([
      "layout.order must be one of linear, interleaved, random.",
    ]);
  });

  it("refuses seed without random or non-integer", () => {
    expect(layoutIssues({ groups: { a: { nodes: 1 } }, seed: 7 })).toEqual([
      "layout.seed is only allowed with order random.",
    ]);
    expect(layoutIssues({ groups: { a: { nodes: 1 } }, order: "random", seed: "x" })).toEqual([
      "layout.seed must be an integer.",
    ]);
  });

  it("refuses stride without interleaved or below 1", () => {
    expect(layoutIssues({ groups: { a: { nodes: 1 } }, stride: 2 })).toEqual([
      "layout.stride is only allowed with order interleaved.",
    ]);
    expect(layoutIssues({ groups: { a: { nodes: 1 } }, order: "interleaved", stride: 0 })).toEqual([
      "layout.stride must be an integer of at least 1.",
    ]);
  });

  it("keeps a group's within key and writes it back", () => {
    const raw = { groups: { a: { nodes: 4, within: "near" } } };
    expect(fromLayout(raw).groups[0].within).toBe("near");
    expect(fromLayout(raw).groups[0].rest).toEqual({});
    expect(toLayout(fromLayout(raw))).toEqual(raw);
  });

  it("checks within like parse_layout: it must be near and stands alone", () => {
    expect(layoutIssues({ groups: { a: { nodes: 2, within: "near" } } })).toEqual([]);
    expect(layoutIssues({ groups: { a: { nodes: 2, within: "far" } } })).toEqual([
      "layout.groups.a.within must be near.",
    ]);
    expect(layoutIssues({ groups: { a: { nodes: 2, within: "near", switch: "s1" } } })).toEqual([
      "layout.groups.a.within cannot be combined with switch: a switch label already keeps the group on one leaf.",
    ]);
    expect(layoutIssues({ groups: { a: { nodes: 1, within: "near", hosts: ["n1"] } } })).toEqual([
      "layout.groups.a.within cannot be combined with hosts.",
    ]);
  });

  it("refuses within in an experiment layout", () => {
    expect(layoutIssues({ groups: { a: { nodes: 2, within: "near" } } }, true)).toEqual([
      "layout.groups.a.within is only allowed in global_options; nodes are picked before submit.",
    ]);
  });

  it("drops within from a layout copied into an experiment", () => {
    const copy = cloneLayout(fromLayout({ groups: { a: { nodes: 2, within: "near" } } }), true);
    expect(toLayout(copy)).toEqual({ groups: { a: { nodes: 2 } } });
  });

  it("refuses a cores value outside disjoint and shared", () => {
    expect(layoutIssues({ groups: { a: { nodes: 1 } }, cores: "pinned" })).toEqual([
      "layout.cores must be one of disjoint, shared.",
    ]);
  });

  it("refuses job-only fields in an experiment layout", () => {
    const l = fromLayout({
      groups: { a: { nodes: 1, switch: "s1", hosts: ["n1"] } },
      switches: { s1: { from: "s2", distance: "near" } },
      idle_wait: 5,
    });
    expect(validateLayout(l, "", true).issues).toEqual([
      "layout.switches is only allowed in global_options; an experiment layout re-splits the job's nodes.",
      "layout.idle_wait is only allowed in global_options; an experiment layout re-splits the job's nodes.",
      "layout.groups.a.switch is only allowed in global_options; nodes are picked before submit.",
      "layout.groups.a.hosts is only allowed in global_options; an experiment layout re-splits the job's nodes.",
    ]);
  });

  it("names the experiment when the layout is a local override", () => {
    const issues = validateDraft(
      fromConfig({
        global_options: { numnodes: "4" },
        experiments: {
          ex1: {
            apps: { 0: { path: "a.py" } },
            local_options: { layout: { groups: { a: { nodes: 1 } }, cores: "pinned" } },
          },
        },
      }),
    ).filter((m) => /layout/.test(m));
    expect(issues).toEqual(['Experiment "ex1": layout.cores must be one of disjoint, shared.']);
  });

  it("checks app on against the effective layout groups", () => {
    const onIssues = (on: AnyObj, layout?: AnyObj, start = "0"): string[] =>
      validateDraft(
        fromConfig({
          global_options: {
            numnodes: "2",
            ...(layout !== undefined ? { layout } : {}),
          },
          experiments: { ex1: { apps: { 0: { path: "a.py", on, start } } } },
        }),
      ).filter((m) => /\bon\b/.test(m));
    const layout = { groups: { A: { nodes: 1 }, B: { nodes: 1 } } };

    expect(onIssues(["A", "B"], layout)).toEqual([]);
    expect(onIssues([], layout)).toEqual([]);
    expect(onIssues(["D"], layout)).toEqual([
      'ex1 · app #0: on names group "D", which is not in the layout\'s groups: A, B.',
    ]);
    expect(onIssues(["A", "A"], layout)).toEqual(['ex1 · app #0: on names group "A" twice.']);
    expect(onIssues(["A"])).toEqual(["ex1 · app #0: on needs a layout."]);
    const chained = validateDraft(
      fromConfig({
        global_options: { numnodes: "2", layout },
        experiments: {
          ex1: {
            apps: {
              0: { path: "a.py" },
              1: { path: "b.py", start: "s0", on: ["B"] },
            },
          },
        },
      }),
    ).filter((m) => /starts after another/.test(m));
    expect(chained).toEqual([
      "ex1 · app #1: on cannot be set on an app that starts after another; it runs on that app's nodes.",
    ]);
  });
});

describe("ppn per app and per experiment (ADR-036; same rule as the global ppn)", () => {
  const ppnIssues = (app: AnyObj, local: AnyObj = {}): string[] => {
    const config = oneApp(app);
    config.experiments.ex1.local_options = local;
    return validateDraft(fromConfig(config)).filter((m) => /processes per node/.test(m));
  };

  it("accepts a positive integer or nothing", () => {
    expect(ppnIssues({ ppn: "4" }, { ppn: "2" })).toEqual([]);
    expect(ppnIssues({}, {})).toEqual([]);
    expect(ppnIssues({ ppn: "" }, { ppn: "" })).toEqual([]);
  });

  it("refuses a non-positive-integer app ppn, naming the app", () => {
    const msg = "ex1 · app #0: processes per node must be a positive integer.";
    expect(ppnIssues({ ppn: "0" })).toEqual([msg]);
    expect(ppnIssues({ ppn: "x" })).toEqual([msg]);
  });

  it("refuses a non-positive-integer experiment ppn, naming the experiment", () => {
    const msg = 'Experiment "ex1": processes per node must be a positive integer.';
    expect(ppnIssues({}, { ppn: "-1" })).toEqual([msg]);
    expect(ppnIssues({}, { ppn: "0" })).toEqual([msg]);
  });
});

describe("per-app cpus (core/execution/placement.py parse_cpus)", () => {
  const cpusIssues = (cpus: string): string[] =>
    validateDraft(fromConfig(oneApp({ cpus }))).filter((m) => /cpus/.test(m));

  it("accepts N, A-B and comma lists", () => {
    expect(cpusIssues("0-3,8")).toEqual([]);
    expect(cpusIssues("5")).toEqual([]);
    expect(cpusIssues("0-15, 32")).toEqual([]);
    expect(cpusIssues("2-2")).toEqual([]);
  });

  it("refuses a reversed span, text, a negative number and a repeated core", () => {
    const at = "ex1 · app #0: cpus";
    expect(cpusIssues("3-1")).toEqual([
      `${at} '3-1' has the invalid item '3-1'; use N or A-B (A <= B), comma-separated`,
    ]);
    expect(cpusIssues("a")).toEqual([
      `${at} 'a' has the invalid item 'a'; use N or A-B (A <= B), comma-separated`,
    ]);
    expect(cpusIssues("-1")).toEqual([
      `${at} '-1' has the invalid item '-1'; use N or A-B (A <= B), comma-separated`,
    ]);
    expect(cpusIssues("1,1")).toEqual([`${at} '1,1' lists a core more than once`]);
    expect(cpusIssues("0-3,2")).toEqual([`${at} '0-3,2' lists a core more than once`]);
  });

  it("refuses an empty item between commas", () => {
    expect(cpusIssues("1,,2")).toHaveLength(1);
  });

  it("skips a {name} placeholder, like the engine", () => {
    expect(cpusIssues("0-{n}")).toEqual([]);
  });
});

describe("per-app env (core/execution/placement.py parse_app_env, settings.py DROPPED_KEYS)", () => {
  const envIssues = (env: AnyObj): string[] =>
    validateDraft(fromConfig(oneApp({ env }))).filter((m) => /env/.test(m));

  it("accepts shell variable names", () => {
    expect(envIssues({ NCCL_IB_HCA: "mlx5_0", _x1: "", UCX_TLS: "rc" })).toEqual([]);
  });

  it("refuses a key that is not a shell variable name", () => {
    expect(envIssues({ "A B": "1" })).toEqual([
      "ex1 · app #0: env: key 'A B' is not a valid shell variable name",
    ]);
    expect(envIssues({ "1A": "1" })).toHaveLength(1);
  });

  it("refuses a dropped CRAB_* key and names what replaces it", () => {
    expect(envIssues({ CRAB_MPIRUN: "mpirun" })).toEqual([
      "ex1 · app #0: env: CRAB_MPIRUN is no longer read; use launchers.mpirun.command",
    ]);
    expect(envIssues({ CRAB_WL_MANAGER: "srun" })).toEqual([
      "ex1 · app #0: env: CRAB_WL_MANAGER is no longer read; use launcher",
    ]);
    expect(envIssues({ CRAB_PINNING_FLAGS: "x" })[0]).toMatch(/launchers\.srun\.flags/);
  });

  it("does not refuse other CRAB_ variables", () => {
    expect(envIssues({ CRAB_MINE: "1" })).toEqual([]);
  });

  it("skips a {name} placeholder, like the engine", () => {
    expect(envIssues({ "A B": "{v}" })).toEqual([]);
  });
});
