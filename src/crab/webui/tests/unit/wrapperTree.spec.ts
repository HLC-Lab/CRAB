/**
 * Wrappers library view helpers (src/lib/wrapperTree.ts): sections, summary text, visible files
 * and the summary link.
 */
import { describe, expect, it } from "vitest";

import type { WrapperSummary, WrapperTestResult } from "@/api/types";
import {
  binaryLine,
  descriptionNote,
  filterRegistered,
  filterSections,
  firstWrapper,
  librarySections,
  pickerFilter,
  pickerGroups,
  pickerView,
  pickerSuite,
  sampleLine,
  startsOpen,
  testApp,
  testView,
  summaryPath,
  summaryTitle,
  visibleFiles,
  wrapperSummaryLink,
} from "@/lib/wrapperTree";
import { buildTree } from "@/lib/wrappers";

import { entry } from "./wrapperFixtures";

describe("library sections", () => {
  const local = "/h/CRAB/local/wrappers";
  const shipped = "/h/CRAB/wrappers";
  const searched = (relpath: string, folder: string) =>
    entry(relpath, "path", { folder, path: `${folder}/${relpath}` });

  it("splits the wrappers of the first search folder into a local section on top", () => {
    const sections = librarySections({
      schema: 2,
      search_path: [local, shipped],
      wrappers: [
        searched("blink/a.py", shipped),
        searched("mybench/mybench.py", local),
        searched("others/amg.py", shipped),
      ],
    });
    expect(sections.map((s) => [s.label, s.local, s.tree.count])).toEqual([
      ["local", true, 1],
      [null, false, 2],
    ]);
    expect(sections[0].tree.folders[0].wrappers[0].relpath).toBe("mybench/mybench.py");
    expect(sections[1].tree.folders.map((f) => f.name)).toEqual(["blink", "others"]);
  });

  it("leaves out a section with no wrappers", () => {
    const onlyShipped = librarySections({
      schema: 2,
      search_path: [local, shipped],
      wrappers: [searched("blink/a.py", shipped)],
    });
    expect(onlyShipped.map((s) => s.local)).toEqual([false]);
    const onlyLocal = librarySections({
      schema: 2,
      search_path: [local, shipped],
      wrappers: [searched("mybench/mybench.py", local)],
    });
    expect(onlyLocal.map((s) => s.local)).toEqual([true]);
    expect(librarySections({ schema: 2, search_path: [local], wrappers: [] })).toEqual([]);
  });

  it("names the first wrapper the tree lists: subfolders before files, local first", () => {
    const sections = librarySections({
      schema: 2,
      search_path: [local, shipped],
      wrappers: [
        searched("top.py", shipped),
        searched("others/amg.py", shipped),
        searched("blink/a.py", shipped),
      ],
    });
    expect(firstWrapper(sections)).toBe("blink/a.py");
    const withLocal = librarySections({
      schema: 2,
      search_path: [local, shipped],
      wrappers: [searched("blink/a.py", shipped), searched("mybench/m.py", local)],
    });
    expect(firstWrapper(withLocal)).toBe("mybench/m.py");
    expect(firstWrapper([])).toBe("");
  });

  it("filters every section and drops the ones left empty", () => {
    const sections = librarySections({
      schema: 2,
      search_path: [local, shipped],
      wrappers: [searched("blink/a.py", shipped), searched("mybench/mybench.py", local)],
    });
    const out = filterSections(sections, "MYB");
    expect(out.map((s) => [s.local, s.tree.count])).toEqual([[true, 1]]);
    expect(filterSections(sections, "")).toBe(sections);
  });
});

describe("summary text helpers", () => {
  function summary(extra: Partial<WrapperSummary> = {}): WrapperSummary {
    return {
      relpath: "blink/alltoall/alltoall_b.py",
      path: "/h/CRAB/wrappers/blink/alltoall/alltoall_b.py",
      folder: "/h/CRAB/wrappers",
      moved_from: null,
      loadable: true,
      error: null,
      benchmark_id: "blink",
      executable: "alltoall_b",
      keys: [],
      description: { text: "Blink is a suite.", source: "readme", path: "blink/README.md" },
      metrics: [],
      binary: { status: "receipt", path: "/opt/blink/alltoall_b" },
      source: { commit: "d380eb5ffff", url: "https://github.com/x/y" },
      ...extra,
    };
  }

  it("titles a wrapper by its file stem", () => {
    expect(summaryTitle("blink/alltoall/alltoall_b.py")).toBe("alltoall_b");
    expect(summaryTitle("top.py")).toBe("top");
  });

  it("shows the path under the search folder's name, local ones under local/", () => {
    const s = summary();
    expect(summaryPath(s, false)).toBe("wrappers/blink/alltoall/alltoall_b.py");
    const mine = summary({ relpath: "mybench/mybench.py", folder: "/h/CRAB/local/wrappers" });
    expect(summaryPath(mine, true)).toBe("local/wrappers/mybench/mybench.py");
  });

  it("says where a README description came from", () => {
    expect(descriptionNote(summary())).toBe(
      "From the first paragraph of blink/README.md: alltoall_b.py has no docstring.",
    );
  });

  it("adds no note to a docstring description", () => {
    const docstring = summary({
      description: { text: "t", source: "docstring", path: "blink/alltoall/alltoall_b.py" },
    });
    expect(descriptionNote(docstring)).toBeNull();
  });

  it("explains a missing description by its folder", () => {
    const none = { text: "", source: null, path: null } as WrapperSummary["description"];
    const nested = summary({ relpath: "others/amg.py", description: none });
    expect(descriptionNote(nested)).toBe(
      "No description: amg.py has no docstring and others/ has no README.",
    );
    const top = summary({ relpath: "top.py", description: none });
    expect(descriptionNote(top)).toBe(
      "No description: top.py has no docstring and the wrappers folder has no README.",
    );
  });

  it("words a found binary with where it was found and its path", () => {
    expect(binaryLine(summary(), "leo")).toEqual({
      tone: "ok",
      text: "found, receipt → /opt/blink/alltoall_b",
    });
    const config = summary({ binary: { status: "config", path: "/c/b" } });
    expect(binaryLine(config, "leo").text).toBe("found, set in config → /c/b");
    const onPath = summary({ binary: { status: "path", path: "/usr/bin/b" } });
    expect(binaryLine(onPath, "leo")).toEqual({ tone: "ok", text: "found on PATH → /usr/bin/b" });
  });

  it("words a binary that is not registered calmly, with the target and the reason", () => {
    const missing = summary({
      executable: "amg",
      binary: { status: "missing", path: null },
    });
    expect(binaryLine(missing, "leonardo")).toEqual({
      tone: "muted",
      text: "not registered on leonardo: program amg not found (not built with crab setup, not imported, not set in the config, not on PATH)",
    });
  });

  it("mutes a failed lookup and keeps its reason", () => {
    const failed = summary({
      binary: { status: "error", path: null, detail: "CRAB_SYSTEM is not set" },
    });
    expect(binaryLine(failed, "This laptop")).toEqual({
      tone: "muted",
      text: "could not look up the binary here (CRAB_SYSTEM is not set)",
    });
    const noDetail = summary({ binary: { status: "error", path: null } });
    expect(binaryLine(noDetail, "x").text).toBe("could not look up the binary here");
  });

  it("warns about a wrapper that cannot load, with its error's first line", () => {
    const broken = summary({
      loadable: false,
      error: "ImportError: no module\nTraceback...",
      binary: { status: "missing", path: null },
    });
    expect(binaryLine(broken, "leo")).toEqual({
      tone: "warn",
      text: "the wrapper does not load: ImportError: no module",
    });
  });

  it("never uses em or en dashes", () => {
    const lines = [
      binaryLine(summary(), "t"),
      binaryLine(summary({ binary: { status: "missing", path: null } }), "t"),
      binaryLine(summary({ binary: { status: "error", path: null, detail: "d" } }), "t"),
      binaryLine(summary({ loadable: false, error: "e" }), "t"),
    ];
    for (const l of lines) expect(l.text).not.toMatch(/[–—]/);
    const none = summary({ description: { text: "", source: null, path: null } });
    expect(descriptionNote(none)).not.toMatch(/[–—]/);
  });
});

describe("wrapperSummaryLink", () => {
  const rel = "blink/alltoall/alltoall_b.py";

  it("opens the Library on the source cluster when its catalog has the wrapper", () => {
    expect(wrapperSummaryLink(rel, "leo", [rel, "other.py"], [])).toBe(
      "/wrappers?tab=library&target=leo&wrapper=blink%2Falltoall%2Falltoall_b.py",
    );
  });

  it("prefers the cluster over This laptop when both list the wrapper", () => {
    expect(wrapperSummaryLink(rel, "leo", [rel], [rel])).toContain("target=leo&");
  });

  it("falls back to This laptop when only its catalog lists the wrapper", () => {
    const expected = "/wrappers?tab=library&target=local&wrapper=blink%2Falltoall%2Falltoall_b.py";
    expect(wrapperSummaryLink(rel, "", [], [rel])).toBe(expected);
    expect(wrapperSummaryLink(rel, "", [rel], [rel])).toBe(expected);
    expect(wrapperSummaryLink(rel, "leo", ["other.py"], [rel])).toBe(expected);
    expect(wrapperSummaryLink(rel, "leo", [], [rel])).toBe(expected);
  });

  it("has no link for a path no catalog lists", () => {
    expect(wrapperSummaryLink("nope/x.py", "leo", [rel], [rel])).toBeNull();
    expect(wrapperSummaryLink("nope/x.py", "", [], [])).toBeNull();
    expect(wrapperSummaryLink("/abs/path/w.py", "leo", [rel], [rel])).toBeNull();
    expect(wrapperSummaryLink(rel, "", [rel], [])).toBeNull();
  });

  it("encodes the target and the relpath", () => {
    expect(wrapperSummaryLink("a b/c&d.py", "my cl", ["a b/c&d.py"], [])).toBe(
      "/wrappers?tab=library&target=my+cl&wrapper=a+b%2Fc%26d.py",
    );
  });

  it("has no link for an empty path", () => {
    expect(wrapperSummaryLink("", "leo", [""], [""])).toBeNull();
    expect(wrapperSummaryLink("   ", "", [], ["   "])).toBeNull();
  });
});

describe("visibleFiles", () => {
  const files = Array.from({ length: 10 }, (_, i) => entry(`others/f${i}.py`, "path"));
  const folder = buildTree(files).folders[0];

  it("shows the first six files and counts the rest", () => {
    const out = visibleFiles(folder, false);
    expect(out.files.map((w) => w.relpath)).toEqual(files.slice(0, 6).map((w) => w.relpath));
    expect(out.more).toBe(4);
  });

  it("shows everything once expanded", () => {
    expect(visibleFiles(folder, true)).toEqual({ files: folder.wrappers, more: 0 });
  });

  it("has no more link for a short folder, and honours a custom limit", () => {
    const short = buildTree(files.slice(0, 3)).folders[0];
    expect(visibleFiles(short, false)).toEqual({ files: short.wrappers, more: 0 });
    expect(visibleFiles(folder, false, 8).more).toBe(2);
  });
});

describe("registered only", () => {
  const tree = buildTree([
    entry("blink/a.py", "receipt"),
    entry("blink/b.py", "missing"),
    entry("blink/c.py", "unknown"),
    entry("blink/d.py", "error"),
    entry("others/amg.py", "missing"),
    entry("others/hpl.py", "missing"),
    entry("top.py", "missing"),
    entry("top2.py", "path"),
  ]);
  const sections = [{ label: null, local: false, tree }];

  it("hides the wrappers with no registered binary inside a suite that has one", () => {
    const [out] = filterRegistered(sections, "");
    const blink = out.tree.folders.find((f) => f.name === "blink")!;
    // Kept: registered, cannot load (red) and lookup failed (unknown). Hidden: missing.
    expect(blink.wrappers.map((w) => w.relpath)).toEqual([
      "blink/a.py",
      "blink/c.py",
      "blink/d.py",
    ]);
    expect(blink.count).toBe(3);
    expect(out.tree.wrappers.map((w) => w.relpath)).toEqual(["top2.py"]);
  });

  it("keeps a suite with no registered wrapper whole, so it can still be found", () => {
    const [out] = filterRegistered(sections, "");
    const others = out.tree.folders.find((f) => f.name === "others")!;
    expect(others.wrappers.map((w) => w.relpath)).toEqual(["others/amg.py", "others/hpl.py"]);
    expect(others.count).toBe(2);
    expect(others.registered).toBe(0);
  });

  it("keeps the selected wrapper listed even when it is not registered", () => {
    const [out] = filterRegistered(sections, "blink/b.py");
    const blink = out.tree.folders.find((f) => f.name === "blink")!;
    expect(blink.wrappers.map((w) => w.relpath)).toContain("blink/b.py");
    const [top] = filterRegistered(sections, "top.py");
    expect(top.tree.wrappers.map((w) => w.relpath)).toEqual(["top.py", "top2.py"]);
  });

  it("does not change the tree it is given, and leaves local sections alone in shape", () => {
    filterRegistered(sections, "");
    expect(tree.count).toBe(8);
    const mine = [{ label: "local", local: true, tree: buildTree([entry("m/x.py", "missing")]) }];
    const [out] = filterRegistered(mine, "");
    expect(out.label).toBe("local");
    expect(out.tree.count).toBe(1);
  });

  it("starts a suite open unless the filter is on and nothing in it is registered", () => {
    const blink = tree.folders.find((f) => f.name === "blink")!;
    const others = tree.folders.find((f) => f.name === "others")!;
    expect(startsOpen(blink, 0, true)).toBe(true);
    expect(startsOpen(others, 0, true)).toBe(false);
    expect(startsOpen(others, 0, false)).toBe(true);
    // Below the suites a folder starts closed, as before.
    expect(startsOpen(blink, 1, true)).toBe(false);
  });

  it("names a registered wrapper first when asked, else the first listed", () => {
    const [out] = filterRegistered(sections, "");
    expect(firstWrapper([out])).toBe("blink/a.py");
    const none = [{ label: null, local: false, tree: buildTree([entry("x/y.py", "missing")]) }];
    expect(firstWrapper(none, true)).toBe("x/y.py");
    const second = [
      {
        label: null,
        local: false,
        tree: buildTree([entry("a/m.py", "missing"), entry("b/r.py", "receipt")]),
      },
    ];
    expect(firstWrapper(second)).toBe("a/m.py");
    expect(firstWrapper(second, true)).toBe("b/r.py");
  });
});

describe("wrapper tests and samples", () => {
  const row = (status: string, label: string, wrapper: string, detail = "") => ({
    status,
    label,
    detail,
    wrapper,
  });

  it("tests the app folder a wrapper sits in, and nothing for a top-level file", () => {
    expect(testApp("blink/alltoall/a.py")).toBe("blink");
    expect(testApp("fixture/path_app.py")).toBe("fixture");
    expect(testApp("top.py")).toBeNull();
  });

  it("says N ok when every case passes", () => {
    const result: WrapperTestResult = {
      schema: 2,
      failed: 0,
      results: [row("PASS", "blink/one", "blink/a.py"), row("PASS", "blink/two", "blink/b.py")],
    };
    expect(testView(result, "blink/a.py")).toEqual({ tone: "ok", text: "2 ok", failures: [] });
  });

  it("lists the failing rows, this wrapper's own cases first", () => {
    const result: WrapperTestResult = {
      schema: 2,
      failed: 2,
      results: [
        row("FAIL", "blink/other", "blink/b.py", "t: 1 != 2"),
        row("PASS", "blink/ok", "blink/a.py"),
        row("ERROR", "blink/own", "blink/a.py", "ValueError: x"),
      ],
    };
    const view = testView(result, "blink/a.py");
    expect(view.tone).toBe("bad");
    expect(view.text).toBe("1 ok, 2 failed");
    expect(view.failures.map((f) => f.label)).toEqual(["blink/own", "blink/other"]);
  });

  it("explains an app with no sample cases instead of saying 0 ok", () => {
    const view = testView({ schema: 2, failed: 0, results: [] }, "blink/a.py");
    expect(view).toEqual({ tone: "muted", text: "No sample cases for blink.", failures: [] });
  });

  it("words a sample by its name, arguments and what it expects", () => {
    expect(sampleLine({ name: "two", args: "-n 2", kind: "rows" })).toEqual({
      name: "two",
      args: "-n 2",
      expects: "parsed rows",
    });
    expect(sampleLine({ name: "x", args: "", kind: "error" }).expects).toBe("a parse error");
    expect(sampleLine({ name: "x", args: "", kind: "invalid" }).expects).toBe(
      "nothing usable: it needs exactly one of expected.json and expected_error.txt",
    );
  });
});

describe("wrapper picker groups", () => {
  const list = [
    entry("blink/v7/a2a.py", "path", { benchmark_id: "a2a" }),
    entry("blink/alltoall/alltoall_b.py", "missing", { benchmark_id: "alltoall" }),
    entry("qe/pw.py", "receipt", { benchmark_id: "pw" }),
    entry("top.py", "missing", { benchmark_id: null }),
  ];

  it("the suite is the first path segment, and a file at the top is 'other'", () => {
    expect(pickerSuite("blink/v7/a2a.py")).toBe("blink");
    expect(pickerSuite("qe/pw.py")).toBe("qe");
    expect(pickerSuite("top.py")).toBe("other");
  });

  it("groups by suite, suites and files in path order", () => {
    expect(pickerGroups(list, "").map(([g, items]) => [g, items.map((w) => w.relpath)])).toEqual([
      ["blink", ["blink/alltoall/alltoall_b.py", "blink/v7/a2a.py"]],
      ["other", ["top.py"]],
      ["qe", ["qe/pw.py"]],
    ]);
  });

  it("the search matches the path, the benchmark id and the suite, ignoring case", () => {
    const names = (q: string) =>
      pickerGroups(list, q).flatMap(([, items]) => items.map((w) => w.relpath));
    expect(names("A2A")).toEqual(["blink/v7/a2a.py"]);
    expect(names("alltoall")).toEqual(["blink/alltoall/alltoall_b.py"]);
    expect(names("qe")).toEqual(["qe/pw.py"]);
    expect(names("nothing")).toEqual([]);
  });
});

describe("wrapper picker, registered only", () => {
  const list = [
    entry("blink/a.py", "receipt"),
    entry("blink/b.py", "missing"),
    entry("blink/c.py", "path"),
    entry("qe/pw.py", "missing"),
    entry("qe/cp.py", "missing"),
    entry("odd/x.py", "error"),
    entry("odd/y.py", "unknown"),
  ];
  const shown = (v: ReturnType<typeof pickerView>) =>
    v.groups.flatMap(([, items]) => items.map((w) => w.relpath));

  it("shows everything when the filter is off", () => {
    const v = pickerView(list, { query: "", registeredOnly: false, keep: [] });
    expect(shown(v)).toHaveLength(7);
    expect(v.hidden).toBe(0);
  });

  it("hides the unregistered wrappers of a suite that has registered ones, and counts them", () => {
    const v = pickerView(list, { query: "", registeredOnly: true, keep: [] });
    expect(shown(v)).toEqual([
      "blink/a.py",
      "blink/c.py",
      "odd/x.py",
      "odd/y.py",
      "qe/cp.py",
      "qe/pw.py",
    ]);
    expect(v.hidden).toBe(1);
  });

  it("keeps a suite with no registered wrapper whole, so it can still be found", () => {
    const v = pickerView(list, { query: "qe", registeredOnly: true, keep: [] });
    expect(shown(v)).toEqual(["qe/cp.py", "qe/pw.py"]);
    expect(v.hidden).toBe(0);
  });

  it("keeps a wrapper the jobs file uses listed", () => {
    const v = pickerView(list, { query: "", registeredOnly: true, keep: ["blink/b.py"] });
    expect(shown(v)).toContain("blink/b.py");
    expect(v.hidden).toBe(0);
  });

  it("counts only hidden wrappers that match the search", () => {
    const v = pickerView(list, { query: "b.py", registeredOnly: true, keep: [] });
    expect(shown(v)).toEqual([]);
    expect(v.hidden).toBe(1);
  });
});

describe("wrapper picker, filter on a fresh laptop", () => {
  const unregistered = [
    entry("blink/a.py", "missing"),
    entry("blink/b.py", "missing"),
    entry("qe/pw.py", "missing"),
  ];
  const mixed = [entry("blink/a.py", "receipt"), entry("blink/b.py", "missing")];

  it("turns the filter off, with a note, when no wrapper is registered", () => {
    expect(pickerFilter(unregistered, true)).toEqual({ registeredOnly: false, none: true });
  });

  it("lists every wrapper with the box ticked and nothing registered", () => {
    const f = pickerFilter(unregistered, true);
    const v = pickerView(unregistered, { query: "", registeredOnly: f.registeredOnly, keep: [] });
    expect(v.groups.flatMap(([, items]) => items.map((w) => w.relpath))).toEqual([
      "blink/a.py",
      "blink/b.py",
      "qe/pw.py",
    ]);
    expect(v.hidden).toBe(0);
  });

  it("keeps the filter on once one wrapper is registered", () => {
    expect(pickerFilter(mixed, true)).toEqual({ registeredOnly: true, none: false });
  });

  it("leaves the box as the viewer set it when it is off", () => {
    expect(pickerFilter(unregistered, false)).toEqual({ registeredOnly: false, none: false });
    expect(pickerFilter(mixed, false)).toEqual({ registeredOnly: false, none: false });
  });

  it("has nothing to say while the list is empty (not loaded yet)", () => {
    expect(pickerFilter([], true)).toEqual({ registeredOnly: true, none: false });
  });
});
