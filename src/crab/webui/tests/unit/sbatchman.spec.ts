/**
 * SbatchMan campaign composer.
 *
 * The load-bearing property: the emitted `preprocess` is a YAML block scalar
 * whose heredoc bodies must reach bash at column 0 after YAML dedents the block.
 * We verify that with a REAL YAML parser (js-yaml), then simulate SbatchMan's
 * `{var}` substitution and confirm the embedded config.json is still valid JSON
 * (object braces survive; only `{token}` placeholders are replaced).
 */
import yaml from "js-yaml";
import { describe, expect, it } from "vitest";
import {
  campaignFileName,
  campaignJobCount,
  composeCampaignYaml,
  groupJobCount,
  needsShellExpansion,
  sampleTags,
  usedWrapperPaths,
  CONFIG_HINT,
  CONFIG_PLACEHOLDER,
  type SbatchmanCampaign,
  type SbatchmanGroup,
  validateCampaign,
  variableRows,
} from "@/lib/sbatchman";

function campaign(): SbatchmanCampaign {
  return {
    variables: [
      { name: "scale", values: [20, 24] },
      { name: "ef", values: [8, 16] },
    ],
    groups: [
      {
        tag: "g500_baseline_{scale}_{ef}_{nodes}",
        configName: "{nodes}_nodes",
        variables: [{ name: "nodes", values: [8, 16, 32] }],
        config: {
          global_options: { numnodes: "{nodes}" },
          experiments: {
            "g500_baseline_{scale}_{ef}_{nodes}": {
              apps: {
                "0": {
                  path: "graph500/g500.py",
                  args: "-scale {scale} -ef {ef}",
                  collect: true,
                  start: "0",
                  end: "",
                },
              },
            },
          },
        },
      },
    ],
  };
}

/** The parts of a parsed jobs YAML the robustness tests read. */
interface ParsedDoc {
  variables: Record<string, unknown[]>;
  jobs: Array<{ tag: string; preprocess: string }>;
}

/** Replace `{name}` tokens the way SbatchMan does (object braces are untouched). */
function substituteAll(text: string, vars: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/g, (m, name) => (name in vars ? vars[name] : m));
}

/** Pull the body of a `cat > ".../<file>" <<'JSON' ... JSON` heredoc out of a
 * (already YAML-dedented) preprocess script. */
function heredocBody(preprocess: string, file: string): string {
  const lines = preprocess.split("\n");
  const start = lines.findIndex((l) => l.startsWith(`cat > "$SBATCHMAN_JOB_DIR/${file}" <<'JSON'`));
  expect(start).toBeGreaterThanOrEqual(0);
  const body: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i] === "JSON") return body.join("\n");
    body.push(lines[i]);
  }
  throw new Error("unterminated heredoc");
}

describe("job-count preview", () => {
  it("is the product of used variables' value counts", () => {
    const c = campaign();
    expect(groupJobCount(c, c.groups[0])).toBe(2 * 2 * 3);
    expect(campaignJobCount(c)).toBe(12);
  });

  it("ignores variables the group does not reference", () => {
    const c = campaign();
    c.variables.push({ name: "unused", values: [1, 2, 3, 4, 5] });
    expect(groupJobCount(c, c.groups[0])).toBe(12); // unchanged
  });

  it("is 1 for a group with no variables", () => {
    const c = campaign();
    c.variables = [];
    c.groups[0].variables = [];
    c.groups[0].tag = "static_tag";
    expect(groupJobCount(c, c.groups[0])).toBe(1);
  });
});

describe("sampleTags", () => {
  it("substitutes the tag template over the cartesian product", () => {
    const c = campaign();
    const tags = sampleTags(c, c.groups[0], 100);
    expect(tags.length).toBe(12);
    expect(tags[0]).toBe("g500_baseline_20_8_8");
    expect(tags).toContain("g500_baseline_24_16_32");
    expect(tags.every((t) => !t.includes("{"))).toBe(true);
  });

  it("respects the limit", () => {
    const c = campaign();
    expect(sampleTags(c, c.groups[0], 3).length).toBe(3);
  });
});

describe("composeCampaignYaml configs key", () => {
  it("writes the configs file first in the document", () => {
    const c = { ...campaign(), configsFile: "../../.local/configs.leonardo.yaml" };
    const text = composeCampaignYaml(c);
    expect(text.startsWith("configs: ../../.local/configs.leonardo.yaml\n")).toBe(true);
    const doc = yaml.load(text) as any;
    expect(Object.keys(doc)[0]).toBe("configs");
    expect(doc.configs).toBe("../../.local/configs.leonardo.yaml");
  });

  it.each([undefined, "", "   "])("omits the key when the file is %j", (configsFile) => {
    const doc = yaml.load(composeCampaignYaml({ ...campaign(), configsFile })) as any;
    expect(Object.keys(doc)).not.toContain("configs");
  });
});

/** Every group's parsed config.json, read out of the composed jobs YAML. */
function groupConfigs(c: SbatchmanCampaign): any[] {
  const doc = yaml.load(composeCampaignYaml(c)) as ParsedDoc;
  return doc.jobs.map((j) => JSON.parse(heredocBody(j.preprocess, "config.json")));
}

describe("composeCampaignYaml run files options", () => {
  it.each([
    ["absent", {}],
    ["both true", { keepRunFiles: true, saveAppOutput: true }],
  ])("writes nothing for the options when they are %s", (_label, flags) => {
    const base = composeCampaignYaml(campaign());
    expect(composeCampaignYaml({ ...campaign(), ...flags })).toBe(base);
    expect(base).not.toMatch(/retain_files|save_app_output/);
  });

  it("keepRunFiles false writes retain_files false in every group's global_options only", () => {
    const c = campaign();
    c.groups.push({ ...c.groups[0], tag: "second" });
    const text = composeCampaignYaml({ ...c, keepRunFiles: false });
    expect(text).not.toMatch(/save_app_output/);
    expect(text.match(/retain_files/g)).toHaveLength(2);
    for (const cfg of groupConfigs({ ...c, keepRunFiles: false })) {
      expect(cfg.global_options.retain_files).toBe(false);
      expect(cfg.experiments).not.toHaveProperty("retain_files");
    }
  });

  it("saveAppOutput false writes save_app_output false in every group's global_options only", () => {
    const c = campaign();
    c.groups.push({ ...c.groups[0], tag: "second" });
    const text = composeCampaignYaml({ ...c, saveAppOutput: false });
    expect(text).not.toMatch(/retain_files/);
    expect(text.match(/save_app_output/g)).toHaveLength(2);
    for (const cfg of groupConfigs({ ...c, saveAppOutput: false })) {
      expect(cfg.global_options.save_app_output).toBe(false);
    }
  });

  it("leaves a group's own values alone while the boxes are checked", () => {
    const c = campaign();
    c.groups[0].config.global_options.retain_files = false;
    c.groups[0].config.global_options.save_app_output = false;
    for (const flags of [{}, { keepRunFiles: true, saveAppOutput: true }]) {
      const [cfg] = groupConfigs({ ...c, ...flags });
      expect(cfg.global_options.retain_files).toBe(false);
      expect(cfg.global_options.save_app_output).toBe(false);
    }
  });

  it("does not modify the group it reads", () => {
    const c = campaign();
    composeCampaignYaml({ ...c, keepRunFiles: false, saveAppOutput: false });
    expect(c.groups[0].config.global_options).toEqual({ numnodes: "{nodes}" });
  });
});

describe("composeCampaignYaml", () => {
  it("emits YAML that parses to the expected structure", () => {
    const doc = yaml.load(composeCampaignYaml(campaign())) as any;
    // The key is optional: with no configs file set the writer omits it.
    expect(Object.keys(doc)).not.toContain("configs");
    expect(doc.variables.scale).toEqual([20, 24]);
    expect(doc.variables.ef).toEqual([8, 16]);
    expect(doc.jobs).toHaveLength(1);
    expect(doc.jobs[0].config).toBe("{nodes}_nodes");
    expect(doc.jobs[0].tag).toBe("g500_baseline_{scale}_{ef}_{nodes}");
    expect(doc.jobs[0].variables.nodes).toEqual([8, 16, 32]);
    expect(doc.jobs[0].command).toBe('crab worker --workdir "$SBATCHMAN_JOB_DIR"');
  });

  it("pins the exact YAML bytes for the fixture campaign", () => {
    const expected = [
      "variables:",
      "  scale:",
      "    - 20",
      "    - 24",
      "  ef:",
      "    - 8",
      "    - 16",
      "jobs:",
      "  - config: '{nodes}_nodes'",
      "    tag: g500_baseline_{scale}_{ef}_{nodes}",
      "    variables:",
      "      nodes:",
      "        - 8",
      "        - 16",
      "        - 32",
      "    preprocess: |",
      '      mkdir -p "$SBATCHMAN_JOB_DIR"',
      "      cat > \"$SBATCHMAN_JOB_DIR/config.json\" <<'JSON'",
      "      {",
      '        "global_options": {',
      '          "numnodes": "{nodes}",',
      '          "name": "g500_baseline_{scale}_{ef}_{nodes}"',
      "        },",
      '        "experiments": {',
      '          "g500_baseline_{scale}_{ef}_{nodes}": {',
      '            "apps": {',
      '              "0": {',
      '                "path": "graph500/g500.py",',
      '                "args": "-scale {scale} -ef {ef}",',
      '                "collect": true,',
      '                "start": "0",',
      '                "end": ""',
      "              }",
      "            }",
      "          }",
      "        }",
      "      }",
      "      JSON",
      '    command: crab worker --workdir "$SBATCHMAN_JOB_DIR"',
      "",
    ].join("\n");
    expect(composeCampaignYaml(campaign())).toBe(expected);
  });

  it("ignores the dropped reference fields on an object that still carries them", () => {
    const stale = {
      ...campaign(),
      crabRoot: "/leonardo/home/user/CRAB",
      system: "leonardo",
      env: { NCCL_DEBUG: "INFO" },
    };
    expect(composeCampaignYaml(stale)).toBe(composeCampaignYaml(campaign()));
  });

  it("never writes `configs:`, even for an object that still carries a configsPath", () => {
    const stale = { ...campaign(), configsPath: "graph500/configs.yaml" };
    const text = composeCampaignYaml(stale);
    expect(text).not.toMatch(/configs/);
    expect(Object.keys(yaml.load(text) as object)).toEqual(["variables", "jobs"]);
  });

  it("dedents the heredoc bodies to column 0 for bash", () => {
    const doc = yaml.load(composeCampaignYaml(campaign())) as any;
    const pre: string = doc.jobs[0].preprocess;
    // After YAML strips the block indent, these must start at column 0.
    expect(pre).toMatch(/^mkdir -p "\$SBATCHMAN_JOB_DIR"$/m);
    expect(pre).toMatch(/^cat > "\$SBATCHMAN_JOB_DIR\/config.json" <<'JSON'$/m);
    expect(pre).toMatch(/^JSON$/m);
  });

  it("keeps {var} placeholders literal, and the config survives substitution", () => {
    const doc = yaml.load(composeCampaignYaml(campaign())) as any;
    const pre: string = doc.jobs[0].preprocess;

    // Placeholders are literal in the emitted (unsubstituted) config.json body.
    const rawConfig = heredocBody(pre, "config.json");
    expect(rawConfig).toContain("-scale {scale} -ef {ef}");
    expect(rawConfig).toContain("g500_baseline_{scale}_{ef}_{nodes}");

    // Simulate SbatchMan expanding one combination, then bash running the heredoc.
    const vars = { scale: "20", ef: "8", nodes: "8" };
    const expanded = substituteAll(pre, vars);
    const cfg = JSON.parse(heredocBody(expanded, "config.json"));
    expect(cfg.experiments["g500_baseline_20_8_8"]).toBeDefined();
    expect(cfg.experiments["g500_baseline_20_8_8"].apps["0"].args).toBe("-scale 20 -ef 8");
    expect(cfg.global_options.numnodes).toBe("8");
  });

  it("never writes environment.json (ADR-045: env comes from the partner's SbatchMan config)", () => {
    const doc = yaml.load(composeCampaignYaml(campaign())) as any;
    const pre: string = doc.jobs[0].preprocess;
    expect(pre).not.toContain("environment.json");
    // Only one heredoc (config.json) -- exactly two "JSON" terminator lines would mean two files.
    expect(pre.match(/^JSON$/gm)?.length).toBe(1);
  });

  it("stays valid YAML whatever the user types in names and values", () => {
    const c = campaign();
    c.variables.push({ name: "", values: [1] });
    c.variables.push({ name: "odd", values: ["a: b #c", "x: y", "it's", '"q"', "- dash"] });
    c.groups[0].tag = "tag: with # specials";
    const doc = yaml.load(composeCampaignYaml(c)) as ParsedDoc;
    expect(doc.variables.odd).toEqual(["a: b #c", "x: y", "it's", '"q"', "- dash"]);
    expect(Object.keys(doc.variables)).toEqual(["scale", "ef", "odd"]); // the blank name is not written
    expect(doc.jobs[0].tag).toBe("tag: with # specials");
  });

  it("keeps numeric strings as numbers in variable lists, like the old emitter", () => {
    const c = campaign();
    c.variables = [{ name: "n", values: ["8", 16, "abc"] }];
    const doc = yaml.load(composeCampaignYaml(c)) as ParsedDoc;
    expect(doc.variables.n).toEqual([8, 16, "abc"]);
  });

  it("keeps text that is not canonical numeric form as a string, quoted so YAML reads it back", () => {
    const c = campaign();
    const texts = [
      "08",
      "007",
      "1.10",
      "1e3",
      " 8 ",
      "+8",
      "0x10",
      "-0",
      "Infinity",
      "true",
      "null",
    ];
    c.variables = [{ name: "v", values: texts }];
    c.groups[0].variables = [{ name: "w", values: ["08"] }];
    const doc = yaml.load(composeCampaignYaml(c)) as any;
    expect(doc.variables.v).toEqual(texts);
    expect(doc.jobs[0].variables.w).toEqual(["08"]);
  });

  it("turns canonical numeric text into numbers, and leaves numbers alone", () => {
    const c = campaign();
    c.variables = [{ name: "v", values: ["8", "1.5", "-3", "0", 7, 2.5, 0] }];
    const doc = yaml.load(composeCampaignYaml(c)) as any;
    expect(doc.variables.v).toEqual([8, 1.5, -3, 0, 7, 2.5, 0]);
  });

  it("numeric allocation placeholders reach the engine as numbers", () => {
    // The engine uses stride/seed/share/split raw (core/allocation/allocator.py
    // compares `stride < 1`), so "{stride}" must not substitute into the string "4".
    const c = campaign();
    c.groups[0].config.global_options.allocation = {
      mode: "interleaved",
      stride: "{stride}",
      split: ["{left}", 50],
      partitions: { g1: { share: "{s1}" } },
    };
    c.groups[0].config.experiments["g500_baseline_{scale}_{ef}_{nodes}"].local_options = {
      allocation: { mode: "random", seed: "{seed}" },
    };
    const pre = (yaml.load(composeCampaignYaml(c)) as ParsedDoc).jobs[0].preprocess;
    const vars = {
      scale: "20",
      ef: "8",
      nodes: "8",
      stride: "4",
      left: "50",
      s1: "100",
      seed: "7",
    };
    const cfg = JSON.parse(heredocBody(substituteAll(pre, vars), "config.json"));
    const alloc = cfg.global_options.allocation;
    expect(alloc.stride).toBe(4);
    expect(alloc.split).toEqual([50, 50]);
    expect(alloc.partitions.g1.share).toBe(100);
    expect(cfg.experiments["g500_baseline_20_8_8"].local_options.allocation.seed).toBe(7);
    // Other string fields keep their quotes (numnodes stays a string, as in every config).
    expect(cfg.global_options.numnodes).toBe("8");
  });

  it("names the run after the group tag, placeholders kept literal", () => {
    const c = campaign();
    c.groups[0].tag = "pilot_a2a_{size}";
    const pre = (yaml.load(composeCampaignYaml(c)) as ParsedDoc).jobs[0].preprocess;
    const raw = JSON.parse(heredocBody(pre, "config.json"));
    expect(raw.global_options.name).toBe("pilot_a2a_{size}");
    // SbatchMan's substitution turns it into the real job tag.
    const expanded = JSON.parse(heredocBody(substituteAll(pre, { size: "1024" }), "config.json"));
    expect(expanded.global_options.name).toBe("pilot_a2a_1024");
  });

  it("fills a blank run name from the tag too", () => {
    const c = campaign();
    c.groups[0].tag = "blank_name";
    c.groups[0].config.global_options.name = "  ";
    const pre = (yaml.load(composeCampaignYaml(c)) as ParsedDoc).jobs[0].preprocess;
    expect(JSON.parse(heredocBody(pre, "config.json")).global_options.name).toBe("blank_name");
  });

  it("keeps a run name the experiment already sets", () => {
    const c = campaign();
    c.groups[0].config.global_options.name = "my_run";
    const pre = (yaml.load(composeCampaignYaml(c)) as ParsedDoc).jobs[0].preprocess;
    expect(JSON.parse(heredocBody(pre, "config.json")).global_options.name).toBe("my_run");
  });

  it("does not mutate the group's config when it fills the run name", () => {
    const c = campaign();
    composeCampaignYaml(c);
    expect(c.groups[0].config.global_options).toEqual({ numnodes: "{nodes}" });
  });
});

type ParsedWithJobVars = ParsedDoc & { jobs: Array<{ variables: Record<string, unknown[]> }> };

describe("variable names", () => {
  it('trims a name: "nodes " is written as nodes and {nodes} expands and counts as used', () => {
    const c = campaign();
    c.groups[0].variables = [{ name: "nodes ", values: [8, 16, 32] }];
    const doc = yaml.load(composeCampaignYaml(c)) as ParsedWithJobVars;
    expect(Object.keys(doc.jobs[0].variables)).toEqual(["nodes"]);
    expect(doc.jobs[0].variables.nodes).toEqual([8, 16, 32]);
    expect(groupJobCount(c, c.groups[0])).toBe(2 * 2 * 3);
    expect(sampleTags(c, c.groups[0], 1)).toEqual(["g500_baseline_20_8_8"]);
    expect(validateCampaign(c)).toEqual([]);
  });

  it("trims a campaign-wide name too, and a group's trimmed name overrides it", () => {
    const c = campaign();
    c.variables.push({ name: " nodes", values: [1] });
    const doc = yaml.load(composeCampaignYaml(c)) as ParsedDoc;
    expect(Object.keys(doc.variables)).toEqual(["scale", "ef", "nodes"]);
    expect(groupJobCount(c, c.groups[0])).toBe(2 * 2 * 3); // the group's `nodes` wins
    expect(validateCampaign(c)).toEqual([]);
  });

  it("compares trimmed names for duplicates", () => {
    const c = campaign();
    c.variables.push({ name: "scale ", values: [28] });
    expect(validateCampaign(c)).toContain('Jobs file variables: "scale" is defined twice.');
  });

  it.each(["a-b", "a.b", "1x", "a b"])("refuses the name %j and never writes it", (name) => {
    const c = campaign();
    c.variables.push({ name, values: [1, 2] });
    expect(validateCampaign(c)).toContain(
      `Jobs file variables: variable "${name}" can only use letters, digits and underscores.`,
    );
    c.groups[0].variables.push({ name, values: [1, 2] });
    expect(validateCampaign(c)).toContain(
      `Group "g500_baseline_{scale}_{ef}_{nodes}": variable "${name}" can only use letters, digits and underscores.`,
    );
    const doc = yaml.load(composeCampaignYaml(c)) as ParsedWithJobVars;
    expect(Object.keys(doc.variables)).toEqual(["scale", "ef"]);
    expect(Object.keys(doc.jobs[0].variables)).toEqual(["nodes"]);
    expect(groupJobCount(c, c.groups[0])).toBe(2 * 2 * 3); // the bad name sweeps nothing
  });

  it("omits the variables key when no valid name is left", () => {
    const c = campaign();
    c.variables = [{ name: "a-b", values: [1] }];
    c.groups[0].variables = [];
    const doc = yaml.load(composeCampaignYaml(c)) as Record<string, unknown>;
    expect("variables" in doc).toBe(false);
  });

  it.each(["nodes", "node_2", "_x"])("accepts the name %j", (name) => {
    const c = campaign();
    c.variables.push({ name, values: [1] });
    expect(validateCampaign(c)).toEqual([]);
  });
});

describe("variableRows", () => {
  // `campaign()` gives shared scale + ef (both used by the group's tag) and own nodes (used).
  it("marks a shared variable the group references as used", () => {
    const c = campaign();
    const { shared } = variableRows(c, c.groups[0]);
    expect(shared).toEqual([
      { name: "scale", values: [20, 24], state: "used" },
      { name: "ef", values: [8, 16], state: "used" },
    ]);
  });

  it("marks a shared variable nothing in the group references as unused", () => {
    const c = campaign();
    c.variables.push({ name: "iters", values: [1, 2] });
    const { shared } = variableRows(c, c.groups[0]);
    expect(shared.find((r) => r.name === "iters")?.state).toBe("unused");
  });

  it("marks a shared variable the group's own list shadows as replaced, even if unused", () => {
    const c = campaign();
    c.variables.push({ name: "nodes", values: [1] }, { name: "iters", values: [1] });
    c.groups[0].variables.push({ name: "iters", values: [3] });
    const { shared } = variableRows(c, c.groups[0]);
    expect(shared.find((r) => r.name === "nodes")?.state).toBe("replaced");
    expect(shared.find((r) => r.name === "iters")?.state).toBe("replaced");
  });

  it("marks an own variable the group references as used, and one it does not as unused", () => {
    const c = campaign();
    c.groups[0].variables.push({ name: "extra", values: [1] });
    const { own } = variableRows(c, c.groups[0]);
    expect(own).toEqual([
      { name: "nodes", values: [8, 16, 32], state: "used", replaces: false },
      { name: "extra", values: [1], state: "unused", replaces: false },
    ]);
  });

  it("flags an own variable that has the same name as a shared one", () => {
    const c = campaign();
    c.groups[0].variables.push({ name: "scale", values: [1] });
    const { own } = variableRows(c, c.groups[0]);
    expect(own.map((r) => [r.name, r.replaces])).toEqual([
      ["nodes", false],
      ["scale", true],
    ]);
  });

  it("returns empty lists for empty lists", () => {
    const c = campaign();
    c.variables = [];
    c.groups[0].variables = [];
    expect(variableRows(c, c.groups[0])).toEqual({ shared: [], own: [] });
  });

  it("compares trimmed names, as varName does", () => {
    const c = campaign();
    c.variables = [{ name: " scale ", values: [20] }];
    c.groups[0].variables = [
      { name: "scale", values: [1] },
      { name: "nodes ", values: [2] },
    ];
    const { shared, own } = variableRows(c, c.groups[0]);
    expect(shared).toEqual([{ name: "scale", values: [20], state: "replaced" }]);
    expect(own).toEqual([
      { name: "scale", values: [1], state: "used", replaces: true },
      { name: "nodes", values: [2], state: "used", replaces: false },
    ]);
  });

  it("never lists a shared row without a usable name, and counts such an own row as unused", () => {
    const c = campaign();
    c.variables = [
      { name: "", values: [1] },
      { name: "a-b", values: [1] },
    ];
    c.groups[0].variables = [{ name: "a-b", values: [1] }];
    const { shared, own } = variableRows(c, c.groups[0]);
    expect(shared).toEqual([]);
    expect(own).toEqual([{ name: "a-b", values: [1], state: "unused", replaces: false }]);
  });

  it("copies the values: editing a row never reaches the campaign", () => {
    const c = campaign();
    const { shared } = variableRows(c, c.groups[0]);
    shared[0].values.push(99);
    expect(c.variables[0].values).toEqual([20, 24]);
  });
});

describe("campaignFileName", () => {
  it("is the backend's slug plus .yaml", () => {
    expect(campaignFileName("My Campaign")).toBe("my-campaign.yaml");
    expect(campaignFileName("  A2A / baseline #1!  ")).toBe("a2a-baseline-1.yaml");
    expect(campaignFileName("already-slugged_ok")).toBe("already-slugged-ok.yaml");
  });

  it("falls back to jobs.yaml for an empty or symbol-only name", () => {
    expect(campaignFileName("")).toBe("jobs.yaml");
    expect(campaignFileName("   ")).toBe("jobs.yaml");
    expect(campaignFileName("!!!")).toBe("jobs.yaml");
  });

  it("caps the slug at 60 characters without a trailing dash", () => {
    expect(campaignFileName("a".repeat(100))).toBe("a".repeat(60) + ".yaml");
    // The cut falls right after a separator: no trailing dash.
    expect(campaignFileName("a".repeat(59) + " bbbb")).toBe("a".repeat(59) + ".yaml");
  });
});

describe("validateCampaign", () => {
  it("a well-formed campaign has no issues", () => {
    expect(validateCampaign(campaign())).toEqual([]);
  });

  it("flags blank, duplicate and empty variables", () => {
    const c = campaign();
    c.variables.push({ name: " ", values: [1] });
    c.variables.push({ name: "scale", values: [28] });
    c.groups[0].variables.push({ name: "empty", values: [] });
    const issues = validateCampaign(c);
    expect(issues).toContain("Jobs file variables: a variable has no name.");
    expect(issues).toContain('Jobs file variables: "scale" is defined twice.');
    expect(issues).toContain(
      'Group "g500_baseline_{scale}_{ef}_{nodes}": variable "empty" has no values.',
    );
  });

  it("flags a {token} that no variable defines", () => {
    const c = campaign();
    c.groups[0].tag = "run_{typo}";
    expect(validateCampaign(c)).toContain('Group "run_{typo}": {typo} is not a defined variable.');
  });

  it("flags a group with no SbatchMan config name", () => {
    const c = campaign();
    c.groups[0].configName = " ";
    expect(validateCampaign(c)).toContain(
      'Group "g500_baseline_{scale}_{ef}_{nodes}": set the SbatchMan config it runs with.',
    );
  });

  it("validates the CRAB experiment as the engine receives it, after substitution", () => {
    const c = campaign();
    const app = c.groups[0].config.experiments["g500_baseline_{scale}_{ef}_{nodes}"].apps["0"];
    app.path = "";
    const issues = validateCampaign(c);
    expect(issues.some((i) => i.includes("wrapper path is required"))).toBe(true);
  });

  it("flags a variable value that breaks a numeric field", () => {
    const c = campaign();
    c.groups[0].config.global_options.allocation = { mode: "interleaved", stride: "{stride}" };
    c.groups[0].variables.push({ name: "stride", values: ["wide"] });
    expect(validateCampaign(c)).toContain(
      'Group "g500_baseline_{scale}_{ef}_{nodes}": a variable value makes config.json invalid (a text value in a numeric field?).',
    );
  });

  it("names an untagged group by position, without quotes", () => {
    const c = campaign();
    c.groups[0].tag = "";
    c.groups[0].configName = "";
    expect(validateCampaign(c)).toContain("Group #1: set the SbatchMan config it runs with.");
  });
});

describe("validateCampaign: what the worker refuses and what the user must fix before writing", () => {
  const EXP = "g500_baseline_{scale}_{ef}_{nodes}";
  const app0 = (c: SbatchmanCampaign) => c.groups[0].config.experiments[EXP].apps["0"];
  const second = (): SbatchmanGroup => {
    const g = campaign().groups[0];
    g.variables = [{ name: "nodes", values: [8, 16, 32] }];
    return g;
  };

  describe("cpus and bind", () => {
    it("flags an app that sets cpus, naming the group and the app", () => {
      const c = campaign();
      app0(c).cpus = "0-3";
      const hits = validateCampaign(c).filter((i) => i.includes("cpus"));
      expect(hits).toHaveLength(1);
      expect(hits[0]).toContain('Group "g500_baseline_{scale}_{ef}_{nodes}"');
      expect(hits[0]).toContain("app 0");
      expect(hits[0]).toContain("remove it");
    });

    it("flags bind, which only lives in the app's extra options", () => {
      const c = campaign();
      app0(c).bind = "numa";
      const hits = validateCampaign(c).filter((i) => i.includes("bind"));
      expect(hits).toHaveLength(1);
      expect(hits[0]).toContain("app 0");
    });

    it("names every offending app and both keys", () => {
      const c = campaign();
      app0(c).cpus = "0-3";
      app0(c).bind = "numa";
      c.groups[0].config.experiments[EXP].apps["1"] = { path: "a.py", cpus: "4" };
      const issues = validateCampaign(c);
      expect(issues.filter((i) => i.includes("cpus"))).toHaveLength(2);
      expect(issues.filter((i) => i.includes("bind"))).toHaveLength(1);
    });

    it("ignores empty values, as the worker does", () => {
      const c = campaign();
      app0(c).cpus = "";
      app0(c).bind = [];
      expect(validateCampaign(c)).toEqual([]);
    });
  });

  describe("every variable combination", () => {
    it("flags a later combination that is invalid, naming the values", () => {
      const c = campaign();
      c.groups[0].variables = [{ name: "nodes", values: [4, 0] }];
      const issues = validateCampaign(c);
      const hits = issues.filter((i) => i.includes("nodes=0"));
      expect(hits.length).toBeGreaterThan(0);
      expect(hits[0].startsWith('Group "g500_baseline_{scale}_{ef}_{nodes}": with ')).toBe(true);
      // only the FIRST bad combination is reported
      expect(issues.filter((i) => i.includes("with "))).toHaveLength(hits.length);
    });

    it("stays clean when every combination is valid", () => {
      const c = campaign();
      c.groups[0].variables = [{ name: "nodes", values: [4, 8] }];
      expect(validateCampaign(c)).toEqual([]);
    });

    it("keeps the unprefixed message when the first combination is the bad one", () => {
      const c = campaign();
      c.groups[0].variables = [{ name: "nodes", values: [0, 4] }];
      const issues = validateCampaign(c);
      expect(issues.some((i) => i.includes("Number of nodes must be a positive integer"))).toBe(
        true,
      );
      expect(issues.some((i) => i.includes("with "))).toBe(false);
    });

    it("validates only the first 200 combinations of a huge product, quickly", () => {
      const c = campaign();
      c.variables = [];
      // 10 variables x 10 values = 10^10 combinations; only the first 200 may be touched.
      c.groups[0].variables = Array.from({ length: 10 }, (_, i) => ({
        name: `v${i}`,
        values: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
      }));
      c.groups[0].tag = Array.from({ length: 10 }, (_, i) => `{v${i}}`).join("_");
      c.groups[0].configName = "p";
      c.groups[0].config.global_options.numnodes = "{v9}";
      c.groups[0].config.experiments = { e: { apps: { "0": { path: "g500.py" } } } };
      const started = Date.now();
      const issues = validateCampaign(c);
      expect(Date.now() - started).toBeLessThan(5000);
      // v9 cycles fastest: combination 0 has numnodes 0, which is bad and reported once.
      expect(issues.filter((i) => i.includes("Number of nodes"))).toHaveLength(1);
    });

    it("does not look past the 200th combination", () => {
      const c = campaign();
      c.variables = [];
      c.groups[0].variables = [
        { name: "a", values: Array.from({ length: 201 }, (_, i) => i + 1) },
        { name: "nodes", values: [4] },
      ];
      c.groups[0].tag = "t_{a}_{nodes}";
      c.groups[0].config.global_options.numnodes = "{a}";
      c.groups[0].config.experiments = {
        e: { apps: { "0": { path: "g500.py", args: "{nodes}" } } },
      };
      expect(validateCampaign(c)).toEqual([]);
      // the 201st value is out of reach: making only it bad changes nothing
      c.groups[0].variables[0].values[200] = 0;
      expect(validateCampaign(c)).toEqual([]);
      c.groups[0].variables[0].values[199] = 0;
      expect(validateCampaign(c).some((i) => i.includes("a=0"))).toBe(true);
    });
  });

  describe("group tags", () => {
    it("flags an empty tag and a whitespace tag", () => {
      for (const tag of ["", "   "]) {
        const c = campaign();
        c.groups.push({ ...second(), tag });
        expect(validateCampaign(c)).toContain(
          "Group #2 has no tag: give it one, for example run_{nodes}.",
        );
      }
    });

    it("flags two groups with the same config and tag, naming both", () => {
      const c = campaign();
      c.groups.push({ ...second(), tag: c.groups[0].tag });
      const hits = validateCampaign(c).filter((i) => i.includes("#1") && i.includes("#2"));
      expect(hits).toHaveLength(1);
      // the message names the first colliding expanded pair, not the templates
      expect(hits[0]).toContain('"8_nodes"');
      expect(hits[0]).toContain('"g500_baseline_20_8_8"');
      expect(hits[0]).toContain("skips");
    });

    it("accepts the same config with different tags", () => {
      const c = campaign();
      c.groups.push({ ...second(), tag: "other_{scale}_{ef}_{nodes}" });
      expect(validateCampaign(c)).toEqual([]);
    });

    it("accepts the same tag with different configs", () => {
      const c = campaign();
      c.groups.push({ ...second(), configName: "other_config" });
      expect(validateCampaign(c)).toEqual([]);
    });

    it("flags tags that collide only after variable expansion", () => {
      const c = campaign();
      c.groups[0].variables = [{ name: "n", values: [1, 2] }];
      c.groups[0].tag = "t_{n}";
      c.groups[0].configName = "p";
      c.groups[0].config = {
        global_options: { numnodes: "2" },
        experiments: { e: { apps: { "0": { path: "g500.py" } } } },
      };
      c.groups.push({
        tag: "t_1",
        configName: "p",
        variables: [],
        config: {
          global_options: { numnodes: "2" },
          experiments: { e: { apps: { "0": { path: "g500.py" } } } },
        },
      });
      const hits = validateCampaign(c).filter((i) => i.includes("#1") && i.includes("#2"));
      expect(hits).toHaveLength(1);
      expect(hits[0]).toContain('"t_1"');
    });
  });

  describe("{word} in text", () => {
    const withArgs = (args: string): SbatchmanCampaign => {
      const c = campaign();
      app0(c).args = args;
      return c;
    };
    const undefinedVar = (c: SbatchmanCampaign) =>
      validateCampaign(c).filter((i) => i.includes("not a defined variable"));

    it("does not flag a ${HOME} shell expansion in a path field", () => {
      const c = withArgs("--out ${HOME}/data");
      app0(c).path = "${HOME}/data/g500.py";
      expect(undefinedVar(c)).toEqual([]);
    });

    it("does not flag JSON-looking braces or quantifiers", () => {
      expect(undefinedVar(withArgs('--cfg {"a": 1} --re x{3} --empty {} --sp { x }'))).toEqual([]);
    });

    it("accepts a defined {nodes}", () => {
      expect(validateCampaign(withArgs("-n {nodes}"))).toEqual([]);
    });

    it("still flags an undefined {nodez}", () => {
      expect(validateCampaign(withArgs("-n {nodez}"))).toContain(
        'Group "g500_baseline_{scale}_{ef}_{nodes}": {nodez} is not a defined variable.',
      );
    });

    it("flags {nodez} even next to a ${HOME}", () => {
      expect(undefinedVar(withArgs("${HOME} {nodez}"))).toHaveLength(1);
    });
  });
});

describe("validateCampaign with a wrapper catalog", () => {
  const catalog = { wrappers: new Set(["blink/alltoall/alltoall_b.py"]), cluster: "leonardo" };
  const withPath = (path: string): SbatchmanCampaign => {
    const c = campaign();
    c.groups[0].config.experiments["g500_baseline_{scale}_{ef}_{nodes}"].apps["0"].path = path;
    return c;
  };

  it("is unchanged without a catalog", () => {
    expect(validateCampaign(withPath("blink/a2a_b.py"))).toEqual([]);
  });

  it("names a wrapper path the cluster does not have", () => {
    const issues = validateCampaign(withPath("blink/a2a_b.py"), catalog);
    const hits = issues.filter((i) => i.includes("blink/a2a_b.py"));
    expect(hits).toHaveLength(1);
    expect(hits[0]).toContain("leonardo");
  });

  it("accepts a wrapper path the cluster has", () => {
    expect(validateCampaign(withPath("blink/alltoall/alltoall_b.py"), catalog)).toEqual([]);
  });

  it("does not flag a {var} wrapper path", () => {
    expect(validateCampaign(withPath("blink/{nodes}/a2a_b.py"), catalog)).toEqual([]);
  });
});

describe("config field copy", () => {
  it("tells the user which name to put and where it comes from", () => {
    expect(CONFIG_PLACEHOLDER).toBe("crab_run");
    expect(CONFIG_HINT).toContain("configs file");
    expect(CONFIG_HINT).toContain("suggested");
    expect(CONFIG_HINT).not.toContain("docs/using");
    expect(CONFIG_HINT).not.toContain("sbatchman-preset");
    expect(CONFIG_HINT).not.toContain("step 5");
    expect(CONFIG_HINT).not.toContain("—");
  });
});

// -- Unquoted heredoc (a group that uses a shell variable such as $CRAB_ROOT) --

function withArgs(args: string): SbatchmanCampaign {
  const c = campaign();
  c.groups[0].config.experiments["g500_baseline_{scale}_{ef}_{nodes}"].apps["0"].args = args;
  return c;
}

function heredocLine(text: string): string {
  const doc = yaml.load(text) as any;
  const line = String(doc.jobs[0].preprocess)
    .split("\n")
    .find((l) => l.startsWith('cat > "$SBATCHMAN_JOB_DIR/config.json"'));
  return line ?? "";
}

describe("needsShellExpansion", () => {
  it.each(["$CRAB_ROOT/data", "${CRAB_ROOT}/data", "x $HOME y", "$_a1"])("is true for %j", (t) => {
    expect(needsShellExpansion(t)).toBe(true);
  });
  it.each(["{nodes}", "-scale {scale}", "cost $5", "a $ b", "$", "${}", "{HOME}", ""])(
    "is false for %j",
    (t) => {
      expect(needsShellExpansion(t)).toBe(false);
    },
  );
});

describe("heredoc quoting", () => {
  it("keeps the heredoc quoted for {var} placeholders only", () => {
    expect(heredocLine(composeCampaignYaml(campaign()))).toMatch(/<<'JSON'$/);
    expect(heredocLine(composeCampaignYaml(withArgs("cost $5")))).toMatch(/<<'JSON'$/);
  });

  it("leaves the heredoc unquoted when the config holds $NAME", () => {
    const text = composeCampaignYaml(withArgs("--in $CRAB_ROOT/data -scale {scale}"));
    expect(heredocLine(text)).toMatch(/<<JSON$/);
    const doc = yaml.load(text) as any;
    const lines: string[] = doc.jobs[0].preprocess.split("\n");
    const start = lines.findIndex((l) => l.endsWith("<<JSON"));
    const end = lines.indexOf("JSON", start);
    expect(end).toBeGreaterThan(start);
    const body = JSON.parse(
      substituteAll(lines.slice(start + 1, end).join("\n"), { scale: "20", ef: "8", nodes: "4" }),
    );
    expect(body.experiments["g500_baseline_20_8_4"].apps["0"].args).toBe(
      "--in $CRAB_ROOT/data -scale 20",
    );
  });

  it("leaves the heredoc unquoted for ${NAME}", () => {
    expect(heredocLine(composeCampaignYaml(withArgs("--in ${CRAB_ROOT}/data")))).toMatch(/<<JSON$/);
  });

  it("decides per group", () => {
    const c = withArgs("--in $CRAB_ROOT/data");
    const second = structuredClone(campaign().groups[0]);
    second.tag = "other_{nodes}";
    c.groups.push(second);
    const doc = yaml.load(composeCampaignYaml(c)) as any;
    expect(doc.jobs[0].preprocess).toContain("<<JSON\n");
    expect(doc.jobs[1].preprocess).toContain("<<'JSON'\n");
  });
});

describe("validateCampaign: unquoted heredoc limits", () => {
  it("accepts a plain $NAME group", () => {
    expect(validateCampaign(withArgs("--in $CRAB_ROOT/data"))).toEqual([]);
  });

  it.each([
    ["a backtick", "--in `date` $CRAB_ROOT"],
    ["a backslash", "--in a\\b $CRAB_ROOT"],
    ["$(", "--in $(date) $CRAB_ROOT"],
  ])("refuses %s in an unquoted group", (what, args) => {
    const found = validateCampaign(withArgs(args));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(what);
    expect(found[0]).toContain("$CRAB_ROOT");
    expect(found[0]).not.toMatch(/—|–/);
  });

  it.each(["--in `date`", "--in a\\b", "--in $(date)"])(
    "does not refuse %j in a quoted group",
    (args) => {
      expect(validateCampaign(withArgs(args))).toEqual([]);
    },
  );

  it.each(["$(touch PWN)", "`touch PWN`", "cost$5", "pid$$"])(
    "refuses a variable value %j in an unquoted group (it would run or be rewritten on the cluster)",
    (value) => {
      const c = withArgs("--in $CRAB_ROOT/data -tag {tag}");
      c.variables = [...c.variables, { name: "tag", values: [value] }];
      const found = validateCampaign(c);
      expect(found).toHaveLength(1);
      expect(found[0]).toContain("a variable value puts");
    },
  );

  it("accepts a plain variable value in an unquoted group", () => {
    const c = withArgs("--in $CRAB_ROOT/data -tag {tag}");
    c.variables = [...c.variables, { name: "tag", values: ["plain"] }];
    expect(validateCampaign(c)).toEqual([]);
  });

  it.each(["$5", "$$", "$?"])("refuses %s written in an unquoted group", (token) => {
    const found = validateCampaign(withArgs(`--in $CRAB_ROOT/data -tag cost${token}`));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("a $ before a digit");
  });

  it("does not mistake a quote in an unquoted group for a backslash", () => {
    expect(validateCampaign(withArgs('--name "x" $CRAB_ROOT'))).toEqual([]);
  });
});

describe("usedWrapperPaths", () => {
  const group = (...paths: string[][]) => ({
    draft: { experiments: paths.map((apps) => ({ apps: apps.map((path) => ({ path })) })) },
  });

  it("lists each wrapper path the groups use once, in first-use order, trimmed", () => {
    expect(
      usedWrapperPaths([
        group(["blink/a.py", " qe/pw.py "], ["blink/a.py"]),
        group(["qe/pw.py", "blink/b.py"]),
      ]),
    ).toEqual(["blink/a.py", "qe/pw.py", "blink/b.py"]);
  });

  it("skips an app with no path yet", () => {
    expect(usedWrapperPaths([group(["", "  ", "blink/a.py"])])).toEqual(["blink/a.py"]);
    expect(usedWrapperPaths([])).toEqual([]);
  });
});
