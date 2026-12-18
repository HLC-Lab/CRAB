/**
 * Config round-trip suite: engine JSON -> Draft -> engine JSON must be lossless
 * over every field the editor handles.
 *
 * project() strips keys the editor does NOT yet round-trip, via explicit
 * allow-sets (GLOBAL_KEYS / LOCAL_KEYS). When a new field becomes lossless,
 * ADD IT to the allow-set in the same change — that is what makes a future
 * accidental drop FAIL here instead of being silently projected away.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  emptyApp,
  emptyDraft,
  emptyExperiment,
  fromConfig,
  fromLayout,
  toConfig,
  toLayout,
  validateDraft,
} from "@/lib/config";

const REPO_ROOT = fileURLToPath(new URL("../../../../..", import.meta.url));

// ---------------------------------------------------------------------------
// Projection: carry ONLY the handled keys through the comparison.
// ---------------------------------------------------------------------------
const OPTION_KEYS = [
  "minruns",
  "maxruns",
  "timeout",
  "convergeall",
  "alpha",
  "beta",
  "outformat",
  "retain_files",
  "save_app_output",
  "tags",
  "extrainfo",
  "walltime",
  "datapath",
  "launcher",
  "launcher_flags",
];
const GLOBAL_KEYS = new Set([
  "name",
  "numnodes",
  "ppn",
  "layout",
  "sbatch_directives",
  ...OPTION_KEYS,
]);
// numnodes/name are job-level only and never valid in local_options; ppn may be overridden there.
const LOCAL_KEYS = new Set(["layout", "ppn", ...OPTION_KEYS]);

// Fixtures are raw engine-JSON shapes; typing them defeats the point of
// exercising untyped hand-written configs.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObj = Record<string, any>;

function pick(obj: AnyObj | undefined, keys: Set<string>): AnyObj {
  const out: AnyObj = {};
  for (const [k, v] of Object.entries(obj ?? {})) if (keys.has(k)) out[k] = v;
  return out;
}

function project(config: AnyObj): AnyObj {
  const exps: AnyObj = {};
  for (const [k, e] of Object.entries((config.experiments ?? {}) as AnyObj)) {
    const apps: AnyObj = {};
    for (const [ak, app] of Object.entries((e.apps ?? {}) as AnyObj)) {
      // Carry ALL app keys (incl. wrapper-attribute extras) so a dropped key
      // FAILS; normalize only the reserved fields to the editor's canonical values.
      const a: AnyObj = { ...app };
      a.path = app.path ?? "";
      a.args = app.args ?? "";
      a.collect = app.collect === true; // doc default is false
      a.start = app.start ?? "0";
      a.end = app.end ?? "";
      apps[ak] = a;
    }
    const ex: AnyObj = { apps };
    if (e.description) ex.description = e.description;
    const lo = pick(e.local_options, LOCAL_KEYS);
    if (Object.keys(lo).length) ex.local_options = lo;
    exps[k] = ex;
  }
  return { global_options: pick(config.global_options, GLOBAL_KEYS), experiments: exps };
}

// ---------------------------------------------------------------------------
// Synthetic fixtures
// ---------------------------------------------------------------------------
const baseExp = {
  experiments: {
    ex1: {
      apps: {
        0: {
          path: "blink/a2a.py",
          args: "-n 1",
          collect: true,
          start: "0",
          end: "",
          on: ["victim"],
        },
        1: {
          path: "others/g500.py",
          args: "",
          collect: false,
          start: "0",
          end: "f",
          on: ["aggressor"],
        },
      },
    },
  },
};

const sharedExp = {
  ex1: {
    apps: {
      0: { path: "blink/a2a.py", args: "", collect: true, start: "0", end: "" },
      1: { path: "others/g500.py", args: "", collect: false, start: "0", end: "f" },
    },
  },
};

const fixtures: { name: string; config: AnyObj }[] = [
  {
    name: "layout with one group (all apps)",
    config: {
      global_options: { numnodes: "4", layout: { groups: { all: { nodes: 4 } } } },
      experiments: sharedExp,
    },
  },
  {
    name: "layout with shared cores",
    config: {
      global_options: {
        numnodes: "4",
        layout: { groups: { all: { nodes: 4 } }, cores: "shared" },
      },
      experiments: sharedExp,
    },
  },
  {
    name: "layout with cores disjoint kept as loaded",
    config: {
      global_options: {
        numnodes: "4",
        layout: { groups: { all: { nodes: 4 } }, cores: "disjoint" },
      },
      experiments: sharedExp,
    },
  },
  {
    name: "job layout (switch labels, switches, idle_wait), experiment layout and apps on",
    config: {
      global_options: {
        numnodes: "8",
        ppn: "1",
        layout: {
          groups: {
            victim: { nodes: 4, switch: "leaf-a", hosts: ["n0", "n1", "n2", "n3"] },
            aggressor: { share: 50, switch: "leaf-b" },
          },
          switches: { "leaf-b": { from: "leaf-a", distance: "far" } },
          order: "linear",
          strict: true,
          cores: "shared",
          idle_wait: 5,
        },
      },
      experiments: {
        ex1: {
          apps: {
            0: {
              path: "blink/a2a.py",
              args: "-n 1",
              collect: true,
              start: "0",
              end: "",
              on: ["victim", "aggressor"],
            },
            1: {
              path: "others/g500.py",
              args: "",
              collect: false,
              start: "0",
              end: "f",
              on: ["aggressor"],
            },
          },
          local_options: {
            layout: {
              groups: { part_a: { nodes: 2 }, part_b: { share: 75 } },
              order: "random",
              seed: 7,
              strict: false,
            },
            minruns: "3",
          },
        },
      },
    },
  },
  {
    name: "experiment layout override + minruns",
    config: {
      global_options: {
        numnodes: "8",
        ppn: "1",
        layout: { groups: { victim: { share: 50 }, aggressor: { share: 50 } } },
      },
      experiments: {
        ex1: {
          apps: { 0: { path: "a.py", args: "", collect: true, start: "0", end: "" } },
          local_options: {
            layout: {
              groups: { victim: { share: 50 }, aggressor: { share: 50 } },
              order: "interleaved",
              stride: 2,
            },
            minruns: "5",
          },
        },
      },
    },
  },
  {
    name: "random layout + seed",
    config: {
      global_options: {
        numnodes: "8",
        ppn: "1",
        layout: {
          groups: { victim: { share: 50 }, aggressor: { share: 50 } },
          order: "random",
          seed: 42,
        },
      },
      ...baseExp,
    },
  },
  {
    // A blank seed means "draw one at run time": no seed key, in and out.
    name: "random layout without seed",
    config: {
      global_options: {
        numnodes: "8",
        ppn: "1",
        layout: {
          groups: { victim: { share: 50 }, aggressor: { share: 50 } },
          order: "random",
        },
      },
      ...baseExp,
    },
  },
  {
    // SbatchMan campaigns: an exact {name} token in a numeric
    // layout field must survive as-is, not become NaN -> null.
    name: "layout numerics: {var} placeholders in nodes, stride, seed, share",
    config: {
      global_options: {
        numnodes: "{nodes}",
        layout: {
          groups: { g1: { share: "{s1}" }, g2: { share: "{s2}" } },
          order: "interleaved",
          stride: "{stride}",
        },
      },
      experiments: {
        ex1: {
          local_options: {
            layout: {
              groups: { g1: { nodes: "{n}" } },
              order: "random",
              seed: "{seed}",
            },
          },
          apps: { 0: { path: "a.py", args: "", start: "0", end: "", on: ["g1"] } },
        },
      },
    },
  },
  {
    name: "no layout key emits none",
    config: { global_options: { numnodes: "8", ppn: "1" }, ...baseExp },
  },
  {
    name: "tunable options (convergence/output/advanced)",
    config: {
      global_options: {
        numnodes: "8",
        ppn: "1",
        minruns: "5",
        maxruns: "30",
        timeout: "3600.0",
        convergeall: true,
        alpha: "0.05",
        beta: "0.1",
        outformat: "csv",
        retain_files: false,
        save_app_output: false,
        tags: "study",
        extrainfo: "noise_study",
        walltime: "00:20:00",
        datapath: "/scratch/d",
      },
      ...baseExp,
    },
  },
  {
    name: "convergeall:false / retain_files:true are explicit (not dropped)",
    config: {
      global_options: { numnodes: "8", ppn: "1", convergeall: false, retain_files: true },
      ...baseExp,
    },
  },
  {
    name: "save_app_output:true is explicit (not dropped)",
    config: {
      global_options: { numnodes: "8", ppn: "1", save_app_output: true },
      ...baseExp,
    },
  },
  {
    name: "save_app_output:false is explicit (not dropped)",
    config: {
      global_options: { numnodes: "8", ppn: "1", save_app_output: false },
      ...baseExp,
    },
  },
  {
    name: "sbatch_directives: dict form (time + job-name + exclusive:true)",
    config: {
      global_options: {
        numnodes: "8",
        ppn: "1",
        sbatch_directives: { time: "00:30:00", "job-name": "crab_x", exclusive: true },
      },
      ...baseExp,
    },
  },
  {
    name: "sbatch_directives: list form",
    config: {
      global_options: {
        numnodes: "8",
        ppn: "1",
        sbatch_directives: ["--exclusive", "--time=00:20:00"],
      },
      ...baseExp,
    },
  },
  {
    name: "app extra keys (wrapper attrs) preserved + omitted collect means false",
    config: {
      global_options: { numnodes: "4" },
      experiments: {
        ex1: {
          apps: {
            0: { path: "a.py", args: "-x 1", start: "0", end: "", msgsize: 8192, warmup: true }, // no collect
            1: { path: "b.py", args: "", collect: true, start: "0", end: "", custom: "v" },
          },
        },
      },
    },
  },
  {
    name: "launcher in global options",
    config: {
      global_options: { numnodes: "2", launcher: "mpirun" },
      experiments: { ex1: { apps: { 0: { path: "a.py", args: "", start: "0", end: "" } } } },
    },
  },
  {
    name: "empty launcher_flags (no extra flags)",
    config: {
      global_options: { numnodes: "2", launcher_flags: [] },
      experiments: { ex1: { apps: { 0: { path: "a.py", args: "", start: "0", end: "" } } } },
    },
  },
  {
    name: "launcher_flags with one flag",
    config: {
      global_options: { numnodes: "2", launcher_flags: ["--cpu-bind=socket"] },
      experiments: { ex1: { apps: { 0: { path: "a.py", args: "", start: "0", end: "" } } } },
    },
  },
  {
    name: "launcher_flags with a flag that holds a space",
    config: {
      global_options: { numnodes: "2", launcher_flags: ["--bind-to core", "-v"] },
      experiments: { ex1: { apps: { 0: { path: "a.py", args: "", start: "0", end: "" } } } },
    },
  },
  {
    name: "launcher and launcher_flags in an experiment's local_options",
    config: {
      global_options: { numnodes: "2", launcher: "srun" },
      experiments: {
        ex1: {
          local_options: { launcher: "direct", launcher_flags: ["--exact", "-v"] },
          apps: { 0: { path: "a.py", args: "", start: "0", end: "" } },
        },
      },
    },
  },
  {
    name: "ppn per app and per experiment, next to the global one",
    config: {
      global_options: { numnodes: "2", ppn: "1" },
      experiments: {
        ex1: {
          local_options: { ppn: "2" },
          apps: {
            0: { path: "a.py", args: "", collect: true, start: "0", end: "", ppn: "4" },
            1: { path: "b.py", args: "", collect: false, start: "0", end: "f" },
          },
        },
      },
    },
  },
];

describe("config round-trip (synthetic fixtures)", () => {
  it.each(fixtures)("$name", ({ config }) => {
    const round = toConfig(fromConfig(config));
    expect(project(round)).toEqual(project(config));
    // No layout key may appear or vanish across the round-trip.
    expect("layout" in (round.global_options || {})).toBe(
      "layout" in (config.global_options || {}),
    );
    for (const [name, exp] of Object.entries(round.experiments)) {
      const before = (config.experiments[name]?.local_options ?? {}) as AnyObj;
      expect("layout" in (exp.local_options || {})).toBe("layout" in before);
    }
  });
});

describe("random layout with a blank seed", () => {
  it("reads back as a blank seed and serialises without a seed key", () => {
    const draft = fromLayout({
      groups: { a: { share: 50 }, b: { share: 50 } },
      order: "random",
    });
    expect(draft.order).toBe("random");
    expect(draft.seed).toBe("");
    const out = toLayout(draft);
    expect(out?.order).toBe("random");
    expect(out).not.toHaveProperty("seed");
    expect(toLayout({ ...draft, seed: "42" })).toHaveProperty("seed", 42);
  });
});

describe("output format (csv only)", () => {
  it("does not re-emit hdf, which the engine refuses", () => {
    const d = fromConfig({ global_options: { numnodes: "2", outformat: "hdf" }, experiments: {} });
    expect("outformat" in toConfig(d).global_options).toBe(false);
  });
});

describe("config format version", () => {
  it("every emitted config carries schema_version 2, even from an untouched editor", () => {
    expect(toConfig(emptyDraft()).schema_version).toBe(2);
  });

  it("re-emits schema_version 2 for an imported config that had none", () => {
    const old = fromConfig({ global_options: { numnodes: "2" }, experiments: {} });
    expect(toConfig(old).schema_version).toBe(2);
  });
});

describe("validation and emit-on-set invariants (ADR-005)", () => {
  it("flags an app whose on references no defined group", () => {
    const orphan = fromConfig({
      global_options: { numnodes: "8", ppn: "1", layout: { groups: { victim: { nodes: 8 } } } },
      experiments: { ex1: { apps: { 0: { path: "a.py", on: ["orphan"], collect: true } } } },
    });
    const issues = validateDraft(orphan).filter((m: string) =>
      /not in the layout's groups/.test(m),
    );
    expect(issues).toHaveLength(1);
  });

  it("an untouched editor emits no layout key, and a loaded layout keeps its groups", () => {
    const untouched = emptyDraft();
    untouched.numnodes = "8";
    const ex = emptyExperiment("ex1");
    ex.apps.push(emptyApp());
    ex.apps[0].path = "a.py";
    untouched.experiments = [ex];

    const loaded = fromConfig({
      global_options: { numnodes: "8", layout: { groups: { victim: { nodes: 8 } } } },
      experiments: { ex1: { apps: { 0: { path: "a.py" } } } },
    });

    expect("layout" in (toConfig(untouched).global_options || {})).toBe(false);
    expect(toConfig(loaded).global_options.layout).toEqual({
      groups: { victim: { nodes: 8 } },
    });
  });

  it("an experiment layout replaces the global groups (orphan flagged)", () => {
    const overridden = fromConfig({
      global_options: {
        numnodes: "8",
        layout: { groups: { victim: { nodes: 8 } } },
      },
      experiments: {
        ex1: {
          apps: { 0: { path: "a.py", on: ["victim"], collect: true } },
          local_options: { layout: { groups: { other: { nodes: 8 } } } },
        },
      },
    });
    const issues = validateDraft(overridden).filter((m: string) =>
      /not in the layout's groups/.test(m),
    );
    expect(issues).toHaveLength(1);
  });

  it("an experiment with no overrides emits no local_options key", () => {
    const noOv = fromConfig({
      global_options: { numnodes: "8" },
      experiments: { ex1: { apps: { 0: { path: "a.py" } } } },
    });
    expect("local_options" in toConfig(noOv).experiments.ex1).toBe(false);
  });
});

describe("real example configs (handled-fields projection)", () => {
  const realFiles = [
    "examples/leonardo/congestion/layout_effect.json", // job layout + app on
    "examples/leonardo/congestion/co_scheduling.json", // layout + per-experiment layout overrides
    "examples/leonardo/congestion/noise_heatmap.json", // layout + local_options.minruns
    "examples/leonardo/scale/comprehensive_64_nodes.json", // layout with three groups
  ];
  it.each(realFiles.map((rel) => ({ rel })))("$rel", ({ rel }) => {
    const cfg = JSON.parse(readFileSync(`${REPO_ROOT}/${rel}`, "utf8"));
    const round = toConfig(fromConfig(cfg));
    expect(project(round)).toEqual(project(cfg));
  });
});
