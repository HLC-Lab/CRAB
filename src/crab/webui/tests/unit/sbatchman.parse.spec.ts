/**
 * parseJobsFile: the inverse of composeCampaignYaml, for the files the dashboard writes.
 *
 * Every file under examples/sbatchman reads back, and what the editor writes for it is the same
 * file (same keys, same config.json). Everything the editor cannot hold is refused with the cause.
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { describe, expect, it } from "vitest";
import { toConfig } from "@/lib/config";
import {
  composeCampaignYaml,
  parseJobsFile,
  type ParsedJobsFile,
  type SbatchmanCampaign,
} from "@/lib/sbatchman";

const examplesDir = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../examples/sbatchman",
);
const files = readdirSync(examplesDir)
  .filter((f) => f.endsWith(".yaml") && !f.startsWith("configs."))
  .sort();

function toCampaign(state: ParsedJobsFile): SbatchmanCampaign {
  return {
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
  };
}

function parseOk(text: string): ParsedJobsFile {
  const r = parseJobsFile(text);
  if (!r.ok) throw new Error(`refused: ${r.reason}`);
  return r.state;
}

function reason(text: string): string {
  const r = parseJobsFile(text);
  if (r.ok) throw new Error("expected a refusal");
  return r.reason;
}

/** The whole file the editor writes for a one-group campaign (config.json lines given as text). */
function jobsFile(
  body: string,
  opts: { opener?: string; extra?: string; tag?: string; top?: string } = {},
): string {
  const lines = body.split("\n").map((l) => `      ${l}`);
  return [
    "configs: ../../configs/clusters.yaml",
    opts.top ?? "",
    "variables:",
    "  nodes:",
    "    - 2",
    "jobs:",
    "  - config: crab_run_{nodes}",
    `    tag: ${opts.tag ?? "run_{nodes}"}`,
    "    preprocess: |",
    '      mkdir -p "$SBATCHMAN_JOB_DIR"',
    `      cat > "$SBATCHMAN_JOB_DIR/config.json" ${opts.opener ?? "<<'JSON'"}`,
    ...lines,
    "      JSON",
    ...(opts.extra ? [`      ${opts.extra}`] : []),
    '    command: crab worker --workdir "$SBATCHMAN_JOB_DIR"',
    "",
  ]
    .filter((l, i) => !(l === "" && i === 1))
    .join("\n");
}

const CONFIG = (alloc = "", name = '"name": "run_{nodes}",') =>
  `{
  "schema_version": 2,
  "global_options": {
    "numnodes": "{nodes}",
    ${name}
    "ppn": "4"${alloc}
  },
  "experiments": {
    "run": {
      "apps": {
        "0": {
          "path": "blink/alltoall/alltoall_b.py",
          "args": "-iter 100",
          "collect": true,
          "start": "0",
          "end": ""
        }
      }
    }
  }
}`;

// These examples hold six experiments in each job (baseline and noise cases in one allocation).
// The editor holds one experiment per job, so Open refuses them and says how many it found.
const SEVERAL_EXPERIMENTS = [
  "a2a-vs-a2a.yaml",
  "a2a-vs-incast.yaml",
  "blink-noise.yaml",
  "qe-noise.yaml",
];

describe("parseJobsFile: the shipped examples", () => {
  it("lists the six examples", () => {
    expect(files).toHaveLength(6);
  });

  for (const file of SEVERAL_EXPERIMENTS) {
    it(`${file} is refused, naming its experiments`, () => {
      expect(reason(readFileSync(join(examplesDir, file), "utf8"))).toMatch(
        /has 6 experiments in its config.json; the editor holds exactly one per job/,
      );
    });
  }

  for (const file of files.filter((f) => !SEVERAL_EXPERIMENTS.includes(f))) {
    it(`${file} reads back and is written back unchanged`, () => {
      const text = readFileSync(join(examplesDir, file), "utf8");
      const state = parseOk(text);
      const original = yaml.load(text) as {
        configs?: string;
        variables?: Record<string, unknown[]>;
        jobs: Array<{ config: string; tag: string; command: string; variables?: unknown }>;
      };
      expect(state.configsFile).toBe(original.configs ?? "");
      expect(Object.fromEntries(state.variables.map((v) => [v.name, v.values]))).toEqual(
        original.variables ?? {},
      );
      expect(state.groups.map((g) => [g.configName, g.tag])).toEqual(
        original.jobs.map((j) => [j.config, j.tag]),
      );
      const written = yaml.load(composeCampaignYaml(toCampaign(state))) as typeof original;
      expect(written.jobs.map((j) => [j.config, j.tag, j.command, j.variables])).toEqual(
        original.jobs.map((j) => [j.config, j.tag, j.command, j.variables]),
      );
    });
  }
});

describe("parseJobsFile: what the composer writes", () => {
  const draftState = (): SbatchmanCampaign => ({
    configsFile: "../../configs/clusters.yaml",
    variables: [{ name: "nodes", values: [2, 4] }],
    groups: [
      {
        tag: "run_{nodes}",
        configName: "crab_run_{nodes}",
        variables: [{ name: "stride", values: [1, 2] }],
        config: JSON.parse(
          CONFIG(`,
    "allocation": { "mode": "interleaved", "stride": "{stride}" }`),
        ),
      },
    ],
  });

  it("round-trips a composed file, with an unquoted numeric placeholder", () => {
    const text = composeCampaignYaml(draftState());
    expect(text).toContain('"stride": {stride}');
    const state = parseOk(text);
    expectFixedPoint(state);
  });

  it("reads an unquoted <<JSON heredoc", () => {
    const state = parseOk(jobsFile(CONFIG().replace('"4"', '"$CRAB_ROOT"'), { opener: "<<JSON" }));
    expect(state.groups).toHaveLength(1);
  });

  it("takes the run-files checkboxes back out of every group", () => {
    const campaign = draftState();
    campaign.keepRunFiles = false;
    campaign.saveAppOutput = false;
    const text = composeCampaignYaml(campaign);
    const state = parseOk(text);
    expect(state.keepRunFiles).toBe(false);
    expect(state.saveAppOutput).toBe(false);
    expectFixedPoint(state);
  });

  it("leaves a flag set in only some groups in that group", () => {
    const campaign = draftState();
    const second = JSON.parse(JSON.stringify(campaign.groups[0]));
    second.tag = "other_{nodes}";
    second.config.global_options.retain_files = false;
    campaign.groups.push(second);
    const text = composeCampaignYaml(campaign);
    const state = parseOk(text);
    expect(state.keepRunFiles).toBe(true);
    expectFixedPoint(state);
  });

  it("keeps a run name that differs from the tag", () => {
    const text = jobsFile(CONFIG("", '"name": "my-own-name",'));
    const state = parseOk(text);
    expect(state.groups[0].draft.name).toBe("my-own-name");
  });
});

describe("parseJobsFile: refusals name the cause", () => {
  it("an extra preprocess line", () => {
    expect(reason(jobsFile(CONFIG(), { extra: "module load foo" }))).toMatch(
      /extra line after the config.json heredoc \(module load foo\)/,
    );
  });

  it("two experiments", () => {
    const two = JSON.parse(CONFIG());
    two.experiments.second = two.experiments.run;
    expect(reason(jobsFile(JSON.stringify(two, null, 2)))).toMatch(/2 experiments/);
  });

  it("a __map__ variable", () => {
    const text = jobsFile(CONFIG(), { top: "" }).replace(
      "  nodes:\n    - 2",
      "  nodes:\n    - 2\n  __map__:\n    - a",
    );
    expect(reason(text)).toMatch(/__map__/);
  });

  it("a glob variable", () => {
    const text = jobsFile(CONFIG()).replace("  nodes:\n    - 2", "  nodes: data/*.txt");
    expect(reason(text)).toMatch(/not a list of values/);
  });

  it("an unknown top-level key", () => {
    expect(reason(`${jobsFile(CONFIG())}extra: 1\n`)).toMatch(/"extra" key/);
  });

  it("an unknown key in a job", () => {
    const text = jobsFile(CONFIG()).replace("    tag:", "    partition: x\n    tag:");
    expect(reason(text)).toMatch(/"partition" key/);
  });

  it("a command other than the CRAB worker", () => {
    const text = jobsFile(CONFIG()).replace("crab worker", "srun crab worker");
    expect(reason(text)).toMatch(/command other than/);
  });

  it("a hand-written umbrella file (blink, no heredoc)", () => {
    const text = [
      "configs: ../../configs/clusters.yaml",
      "jobs:",
      "  - config: crab_run",
      "    tag: blink",
      "    command: blink --nodes 2",
      "",
    ].join("\n");
    expect(reason(text)).toMatch(/has no preprocess script/);
  });

  it("a hand edit of config.json the editor would not keep (an unquoted placeholder outside a numeric slot)", () => {
    const text = jobsFile(CONFIG().replace('"numnodes": "{nodes}"', '"numnodes": {nodes}'));
    expect(reason(text)).toMatch(/would not write this file back unchanged/);
  });

  it("a config.json without a run name", () => {
    const text = jobsFile(CONFIG("", ""));
    expect(reason(text)).toMatch(/sets no global_options.name/);
  });

  it("invalid YAML", () => {
    expect(reason("jobs: [")).toMatch(/not valid YAML/);
  });

  it("invalid JSON in the heredoc", () => {
    expect(reason(jobsFile("{ nope"))).toMatch(/not valid JSON/);
  });
});

/** The editor writes the state, and reading that file gives the state back (same text again). */
function expectFixedPoint(state: ParsedJobsFile): void {
  const first = composeCampaignYaml(toCampaign(state));
  expect(composeCampaignYaml(toCampaign(parseOk(first)))).toBe(first);
}
