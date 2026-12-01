// Pure helpers for the Wrappers Library tab: the tree's sections, the summary's wording.
// No fetch/DOM, so the unit suite imports them directly.

import type {
  WrapperEntry,
  WrapperSample,
  WrapperSummary,
  WrappersResult,
  WrapperTestResult,
  WrapperTestRow,
} from "@/api/types";
import {
  binaryLabel,
  buildTree,
  filterTree,
  filterTreeRegistered,
  isRegistered,
  isUnregistered,
  LOCAL_TARGET,
  missingReason,
  type WrapperFolder,
} from "@/lib/wrappers";

export interface LibrarySection {
  /** The heading above the section ("local"), null for the shipped wrappers. */
  label: string | null;
  local: boolean;
  tree: WrapperFolder;
}

/** The target's wrappers split by search folder: the untracked `local/wrappers` (the first
 * search folder) on top, everything else as one section. A section with no wrappers is left out. */
export function librarySections(list: WrappersResult): LibrarySection[] {
  const first = list.search_path[0];
  const mine: WrapperEntry[] = [];
  const rest: WrapperEntry[] = [];
  for (const w of list.wrappers) (w.folder === first ? mine : rest).push(w);
  const sections: LibrarySection[] = [];
  if (mine.length) sections.push({ label: "local", local: true, tree: buildTree(mine) });
  if (rest.length) sections.push({ label: null, local: false, tree: buildTree(rest) });
  return sections;
}

/** Applies the filter to every section and drops the ones it empties. */
export function filterSections(sections: LibrarySection[], query: string): LibrarySection[] {
  if (!query.trim()) return sections;
  return sections
    .map((s) => ({ ...s, tree: filterTree(s.tree, query) }))
    .filter((s) => s.tree.count > 0);
}

/** Registered only: every section's tree without the wrappers that have no registered binary,
 * except the selected one and the suites where none is registered (see `filterTreeRegistered`). */
export function filterRegistered(sections: LibrarySection[], current: string): LibrarySection[] {
  return sections.map((s) => ({ ...s, tree: filterTreeRegistered(s.tree, current) }));
}

/** Whether a folder starts open: a suite does, unless the filter is on and nothing in it is
 * registered (it then starts collapsed, showing only its count). Deeper folders start closed. */
export function startsOpen(folder: WrapperFolder, depth: number, registeredOnly: boolean): boolean {
  return depth === 0 && !(registeredOnly && folder.registered === 0);
}

/** The first `limit` files of a folder, and how many more there are while it is not expanded. */
export function visibleFiles(
  folder: WrapperFolder,
  expanded: boolean,
  limit = 6,
): { files: WrapperEntry[]; more: number } {
  if (expanded || folder.wrappers.length <= limit) return { files: folder.wrappers, more: 0 };
  return { files: folder.wrappers.slice(0, limit), more: folder.wrappers.length - limit };
}

function fileOf(relpath: string): string {
  return relpath.split("/").pop() ?? relpath;
}

/** The summary's title: the file name without ".py". */
export function summaryTitle(relpath: string): string {
  return fileOf(relpath).replace(/\.py$/, "");
}

/** The wrapper's path as shown: under its search folder's name ("local/wrappers" for the
 * untracked one, so it reads as what it is). */
export function summaryPath(summary: WrapperSummary, local: boolean): string {
  const names = summary.folder.split("/").filter(Boolean);
  const shown = names.slice(local ? -2 : -1).join("/");
  return `${shown}/${summary.relpath}`;
}

/** The line under the description: where it came from, or why there is none. */
export function descriptionNote(summary: WrapperSummary): string | null {
  const file = fileOf(summary.relpath);
  const { source, path } = summary.description;
  if (source === "docstring") return null;
  if (source === "readme") return `From the first paragraph of ${path}: ${file} has no docstring.`;
  const dir = summary.relpath.includes("/")
    ? `${summary.relpath.split("/").slice(0, -1).join("/")}/`
    : "the wrappers folder";
  return `No description: ${file} has no docstring and ${dir} has no README.`;
}

export interface BinaryLine {
  tone: "ok" | "warn" | "muted";
  text: string;
}

/** The "Binary" row of the summary, in words, for the target that was asked. */
export function binaryLine(summary: WrapperSummary, targetLabel: string): BinaryLine {
  if (!summary.loadable) {
    const why = (summary.error ?? "unknown error").split("\n")[0];
    return { tone: "warn", text: `the wrapper does not load: ${why}` };
  }
  const { status, path, detail } = summary.binary;
  if (status === "missing") {
    return { tone: "muted", text: `not registered on ${targetLabel}: ${missingReason(summary)}` };
  }
  if (status === "error") {
    const why = detail ? ` (${detail})` : "";
    return { tone: "muted", text: `could not look up the binary here${why}` };
  }
  const label = binaryLabel(summary);
  const found = label.startsWith("found") ? label : `found, ${label}`;
  return { tone: "ok", text: path ? `${found} → ${path}` : found };
}

/** The first wrapper in the order the tree lists them: subfolders first, then the files. With
 * `registeredFirst` the first one with a registered binary, and only when there is none, the first. */
export function firstWrapper(sections: LibrarySection[], registeredFirst = false): string {
  const walk = (folder: WrapperFolder, match: (w: WrapperEntry) => boolean): string | undefined => {
    for (const f of folder.folders) {
      const found = walk(f, match);
      if (found) return found;
    }
    return folder.wrappers.find(match)?.relpath;
  };
  const first = (match: (w: WrapperEntry) => boolean): string => {
    for (const s of sections) {
      const found = walk(s.tree, match);
      if (found) return found;
    }
    return "";
  };
  return (registeredFirst && first(isRegistered)) || first(() => true);
}

/** The Wrappers page's Library link for a wrapper picked in the experiment editor: the source
 * cluster when its catalog lists the wrapper, else This laptop when its catalog does. Null when
 * the path is empty or no catalog lists it (a typed or absolute path). */
export function wrapperSummaryLink(
  relpath: string,
  sourceCluster: string,
  remoteRelpaths: string[],
  localRelpaths: string[],
): string | null {
  if (!relpath.trim()) return null;
  let target: string;
  if (sourceCluster !== "" && remoteRelpaths.includes(relpath)) target = sourceCluster;
  else if (localRelpaths.includes(relpath)) target = LOCAL_TARGET;
  else return null;
  const query = new URLSearchParams({ tab: "library", target, wrapper: relpath });
  return `/wrappers?${query.toString()}`;
}

// -- Samples and the Test button ---------------------------------------------------------

/** The app folder `crab wrappers test` runs for a wrapper: the first part of its path. A file
 * in the wrappers folder itself has none, so it cannot be tested from here. */
export function testApp(relpath: string): string | null {
  const parts = relpath.split("/");
  return parts.length > 1 ? parts[0] : null;
}

export interface TestView {
  tone: "ok" | "bad" | "muted";
  text: string;
  /** The failing rows, the wrapper's own cases first. */
  failures: WrapperTestRow[];
}

const PASSING = new Set(["PASS", "UNVERIFIED"]);

/** What a test run says: "N ok", or "N ok, M failed" with the failing rows. A test runs every case
 * of the wrapper's app, so the cases that name this wrapper come first. */
export function testView(result: WrapperTestResult, relpath: string): TestView {
  if (!result.results.length) {
    return {
      tone: "muted",
      text: `No sample cases for ${testApp(relpath) ?? "this wrapper"}.`,
      failures: [],
    };
  }
  const failing = result.results.filter((r) => !PASSING.has(r.status));
  const own = failing.filter((r) => r.wrapper === relpath);
  const failures = [...own, ...failing.filter((r) => r.wrapper !== relpath)];
  const ok = result.results.length - failing.length;
  if (!failing.length) return { tone: "ok", text: `${ok} ok`, failures };
  return { tone: "bad", text: `${ok} ok, ${failing.length} failed`, failures };
}

const EXPECTS: Record<WrapperSample["kind"], string> = {
  rows: "parsed rows",
  error: "a parse error",
  invalid: "nothing usable: it needs exactly one of expected.json and expected_error.txt",
};

/** One sample case as shown: its name, its arguments and what it expects. */
export function sampleLine(sample: WrapperSample): { name: string; args: string; expects: string } {
  return { name: sample.name, args: sample.args, expects: EXPECTS[sample.kind] };
}

// -- The experiment editor's wrapper picker ------------------------------------------------

/** The suite a picker row sits under: the first part of its path ("other" for a file at the top). */
export function pickerSuite(relpath: string): string {
  const slash = relpath.indexOf("/");
  return slash > 0 ? relpath.slice(0, slash) : "other";
}

export interface PickerOptions {
  query: string;
  /** Hide the wrappers with no registered binary, as the Library's "Registered only" does. */
  registeredOnly: boolean;
  /** Relpaths that stay listed whatever the filter says (the wrappers the jobs file uses). */
  keep: string[];
}

/** The filter the picker applies, given the box. With a loaded list and no registered wrapper
 * (a fresh laptop) the filter would hide nothing useful, so it is off and `none` asks for a note;
 * the box itself stays as the viewer set it. */
export function pickerFilter(
  wrappers: WrapperEntry[],
  registeredOnly: boolean,
): { registeredOnly: boolean; none: boolean } {
  const none = registeredOnly && wrappers.length > 0 && !wrappers.some(isRegistered);
  return { registeredOnly: registeredOnly && !none, none };
}

/** The picker's rows grouped by suite (suites and rows in path order), and how many matching
 * wrappers "Registered only" hid. The search matches the path, the benchmark id and the suite,
 * ignoring case. Like the Library, the filter hides the unregistered wrappers of a suite that has
 * a registered one, and keeps a suite with none whole so it can still be found. */
export function pickerView(
  wrappers: WrapperEntry[],
  opts: PickerOptions,
): { groups: [string, WrapperEntry[]][]; hidden: number } {
  const q = opts.query.trim().toLowerCase();
  const keep = new Set(opts.keep);
  const suitesWithRegistered = new Set(
    wrappers.filter(isRegistered).map((w) => pickerSuite(w.relpath)),
  );
  const by = new Map<string, WrapperEntry[]>();
  let hidden = 0;
  for (const w of wrappers) {
    const suite = pickerSuite(w.relpath);
    if (q && ![w.relpath, w.benchmark_id, suite].some((s) => s?.toLowerCase().includes(q)))
      continue;
    if (
      opts.registeredOnly &&
      isUnregistered(w) &&
      suitesWithRegistered.has(suite) &&
      !keep.has(w.relpath)
    ) {
      hidden += 1;
      continue;
    }
    const rows = by.get(suite);
    if (rows) rows.push(w);
    else by.set(suite, [w]);
  }
  for (const rows of by.values()) rows.sort((a, b) => a.relpath.localeCompare(b.relpath));
  return { groups: [...by.entries()].sort(([a], [b]) => a.localeCompare(b)), hidden };
}

/** The picker's rows without the filter: grouped by suite, matching the search. */
export function pickerGroups(wrappers: WrapperEntry[], query: string): [string, WrapperEntry[]][] {
  return pickerView(wrappers, { query, registeredOnly: false, keep: [] }).groups;
}
