/**
 * The Configs tab's form model (`lib/configs.ts`): form <-> backend shapes, the client-side
 * checks that mirror the backend's, node counts, and the link from a jobs file group.
 * Expected values are literals, never recomputed by the code under test.
 */
import { describe, expect, it } from "vitest";
import type { ConfigEntry } from "@/api/types";
import {
  type ConfigForm,
  checkClusterName,
  checkForm,
  checkSiteValue,
  configsLink,
  countProblems,
  formatCounts,
  formsChanged,
  newForm,
  parseCounts,
  parseLines,
  pickCluster,
  toForm,
  toUpdate,
} from "@/lib/configs";

const QE: ConfigEntry = {
  index: 1,
  name: "crab_qe_{nodes}",
  nodes: "{nodes}",
  gpus: "4",
  time: null,
  exclusive: true,
  modules: ["profile/chem-phys", "quantum-espresso"],
  env: [],
  partition: null,
  qos: null,
  locked: [],
  other_keys: ["mem"],
};

function form(over: Partial<ConfigForm> = {}): ConfigForm {
  return { ...toForm(QE), ...over };
}

describe("form <-> backend shapes", () => {
  it("shows a config as text fields", () => {
    expect(toForm(QE)).toEqual({
      index: 1,
      name: "crab_qe_{nodes}",
      nodes: "{nodes}",
      gpus: "4",
      time: "",
      partition: "",
      qos: "",
      exclusive: true,
      modules: "profile/chem-phys\nquantum-espresso",
      env: "",
      locked: [],
      otherKeys: ["mem"],
    });
  });

  it("sends empty fields as null and lists as trimmed lines", () => {
    const update = toUpdate(
      form({ name: " crab_qe_{nodes} ", gpus: "", time: " 01:00:00 ", env: " A=1 \n\n B=2 " }),
    );
    expect(update).toEqual({
      index: 1,
      name: "crab_qe_{nodes}",
      nodes: "{nodes}",
      gpus: null,
      time: "01:00:00",
      partition: null,
      qos: null,
      exclusive: true,
      modules: ["profile/chem-phys", "quantum-espresso"],
      env: ["A=1", "B=2"],
    });
  });

  it("a config added in the form has no index", () => {
    expect(toUpdate(newForm("extra")).index).toBeNull();
    expect(toUpdate(newForm("extra")).modules).toEqual([]);
  });

  it("parseLines drops blank lines", () => {
    expect(parseLines("a\n\n  b  \n")).toEqual(["a", "b"]);
    expect(parseLines("")).toEqual([]);
  });
});

describe("what counts as a change", () => {
  const original = [toForm(QE)];
  it("is false for the same configs, even with spacing around values", () => {
    expect(formsChanged([form()], original)).toBe(false);
    expect(formsChanged([form({ time: "  " })], original)).toBe(false);
  });
  it("is true for an edit, an added config and a removed one", () => {
    expect(formsChanged([form({ gpus: "8" })], original)).toBe(true);
    expect(formsChanged([form(), newForm("x")], original)).toBe(true);
    expect(formsChanged([], original)).toBe(true);
  });
});

describe("node counts", () => {
  it("round-trips", () => {
    expect(formatCounts([1, 2, 4])).toBe("1, 2, 4");
    expect(formatCounts(null)).toBe("");
    expect(parseCounts("1, 2  4,8")).toEqual({ ok: true, values: [1, 2, 4, 8] });
  });
  it.each([
    ["", "at least one"],
    ["1, x", '"x"'],
    ["0", "1 to 100000"],
    ["2, 2", "twice"],
    ["100001", "1 to 100000"],
  ])("refuses %j", (value, reason) => {
    const r = parseCounts(value);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain(reason);
  });
});

describe("checkForm", () => {
  const was = toForm(QE);

  it("accepts the config as the file has it", () => {
    expect(checkForm(form(), [], true, was)).toEqual({});
  });

  it.each([
    [{ name: "" }, "name"],
    [{ name: "has space" }, "name"],
    [{ time: "soon" }, "time"],
    [{ time: "1:2" }, "time"],
    [{ nodes: "many" }, "nodes"],
    [{ gpus: "-1" }, "gpus"],
    [{ partition: "a b" }, "partition"],
    [{ qos: "x;y" }, "qos"],
  ] as const)("flags %j on %s", (change, field) => {
    expect(checkForm(form(change), [], true, was)[field]).toBeTruthy();
  });

  it("accepts days in time and a variable in nodes", () => {
    expect(checkForm(form({ time: "1-12:00:00", nodes: "{n}" }), [], true, was)).toEqual({});
  });

  it("flags a name another config of the block has", () => {
    const other = form({ index: 0, name: "dup" });
    expect(checkForm(form({ name: "dup" }), [other], true, was).name).toContain("Another config");
  });

  it("refuses a typed site placeholder but not a locked one", () => {
    expect(checkForm(form({ partition: "{account}" }), [], true, was).partition).toContain(
      ".local/site.yaml",
    );
    expect(checkForm(form({ env: "X={crab_dir}" }), [], true, was).env).toContain(
      ".local/site.yaml",
    );
    const locked = form({ partition: "{account}", locked: ["partition"] });
    expect(checkForm(locked, [], true, toForm({ ...QE, partition: "{account}" }))).toEqual({});
    const lockedEnv = form({ env: "PATH={crab_dir}/bin", locked: ["env"] });
    expect(checkForm(lockedEnv, [], true, toForm({ ...QE, env: ["PATH={crab_dir}/bin"] }))).toEqual(
      {},
    );
  });

  it("does not check a value the user left as the file has it", () => {
    const odd = toForm({ ...QE, time: "soon" });
    expect(checkForm(odd, [], true, odd)).toEqual({});
    expect(checkForm({ ...odd, time: "later" }, [], true, odd).time).toBeTruthy();
  });

  it("a {nodes} name needs the node counts", () => {
    expect(checkForm(form(), [], false, was).name).toContain("node counts");
    expect(checkForm(form({ name: "run_{nodes}" }), [], false, was).name).toContain("node counts");
    expect(checkForm(newForm("x_{nodes}"), [], false, null).name).toContain("node counts");
    expect(checkForm(newForm("x_{nodes}"), [], true, null)).toEqual({});
  });

  it("countProblems counts configs, not fields", () => {
    const drafts = [form({ time: "soon", gpus: "-1" }), form({ index: 5, name: "ok" })];
    expect(countProblems(drafts, [was], true)).toBe(1);
  });
});

describe("a new cluster", () => {
  it("checks the name", () => {
    expect(checkClusterName("beta", ["alpha"])).toBe("");
    expect(checkClusterName("", [])).toContain("name");
    expect(checkClusterName("1x", [])).toContain("letter");
    expect(checkClusterName("a b", [])).toContain("letter");
    expect(checkClusterName("Yes", [])).toContain("YAML");
    expect(checkClusterName("variables", [])).toContain("YAML");
    expect(checkClusterName("alpha", ["alpha"])).toContain("already");
  });
  it("checks the partition and the QOS", () => {
    expect(checkSiteValue("partition", "gpu_prod")).toBe("");
    expect(checkSiteValue("partition", "")).toContain("partition");
    expect(checkSiteValue("QOS", "$(id)")).toContain("QOS");
  });
});

describe("which cluster the tab shows", () => {
  const info = {
    clusters: [
      { name: "alpha", scheduler: "slurm", defaults: [], configs: [{ ...QE, name: "a_run" }] },
      { name: "beta", scheduler: "slurm", defaults: [], configs: [{ ...QE, name: "b_run" }] },
    ],
  };
  it("the asked one, else the owner of the config, else the first", () => {
    expect(pickCluster(info, "beta", "")).toBe("beta");
    expect(pickCluster(info, "gone", "b_run")).toBe("beta");
    expect(pickCluster(info, "", "")).toBe("alpha");
    expect(pickCluster({ clusters: [] }, "", "")).toBe("");
  });
});

describe("the link from a jobs file group", () => {
  const clusters = [
    { name: "alpha", configs: ["a_run"] },
    { name: "beta", configs: ["b_run", "shared"] },
  ];
  it("names the cluster and the config", () => {
    expect(configsLink(clusters, "b_run")).toEqual({
      path: "/configs",
      query: { cluster: "beta", config: "b_run" },
    });
    expect(configsLink(clusters, " a_run ").query.cluster).toBe("alpha");
  });
  it("opens the tab alone for a name no cluster defines", () => {
    expect(configsLink(clusters, "typo")).toEqual({ path: "/configs", query: {} });
    expect(configsLink(clusters, "")).toEqual({ path: "/configs", query: {} });
  });
});
