// SbatchMan jobs file state. One jobs file = shared sweep variables plus a list of
// job groups. Each group owns its OWN small `Draft` (from lib/config,
// exactly one experiment inside) so ExperimentPane/AllocationEditor can be
// mounted independently per group with no shared state between them — no
// Pinia store per group is needed, a plain reactive object is enough.
import { defineStore } from "pinia";
import { computed, reactive, ref, watch } from "vue";
import { api, ApiError } from "@/api/client";
import { useWrappersStore } from "@/stores/wrappers";
import type { JobsFileWritten, UmbrellaInfo } from "@/api/types";
import { type Draft, emptyDraft, emptyExperiment, toConfig } from "@/lib/config";
import {
  campaignFileName,
  campaignJobCount,
  composeCampaignYaml,
  groupJobCount,
  parseJobsFile,
  type ParsedJobsFile,
  sampleTags,
  type SbatchmanCampaign,
  type SbatchmanVar,
  usedWrapperPaths,
  validateCampaign,
} from "@/lib/sbatchman";

function msg(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  return "Unexpected error";
}

/** The backend's rule for a benchmark folder (`remoteops/umbrella.py`): one safe name. */
const BENCHMARK_FOLDER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/;

/** What the editor shows before the server answers, and when it cannot reach the umbrella. */
const NO_UMBRELLA: UmbrellaInfo = {
  ok: false,
  reason: "Start crab web from the umbrella folder (run `source env.sh` first).",
  root: "",
  template: "",
  configs_ref: "",
  benchmarks: [],
  clusters: [],
  configs_names: [],
};

/** One jobs file of the clone in the Open dialog; `reason` is why it cannot be opened, if it cannot. */
export interface JobsFileRow {
  folder: string;
  file: string;
  reason: string | null;
}

/** A file the editor can open: its text parses, and its name is one the editor writes back, so
 * saving the open file replaces that same file. */
function readOpenable(file: string, text: string) {
  const stem = file.replace(/\.yaml$/, "");
  if (!file.endsWith(".yaml") || campaignFileName(stem) !== file) {
    return {
      ok: false as const,
      reason: `its name is not one the editor writes (saving would name it ${campaignFileName(stem)}).`,
    };
  }
  return parseJobsFile(text);
}

export interface GroupState {
  tag: string;
  configName: string;
  variables: SbatchmanVar[];
  draft: Draft;
}

function emptyGroup(name: string): GroupState {
  const draft = emptyDraft();
  draft.experiments.push(emptyExperiment(name));
  return { tag: "", configName: "", variables: [], draft };
}

/** What one write sent: the jobs file name, the folder and the composed YAML. */
interface WriteSnapshot {
  name: string;
  yaml: string;
  benchmark: string;
}

export const useSbatchmanStore = defineStore("sbatchman", () => {
  const name = ref("jobs");
  const variables = reactive<SbatchmanVar[]>([]);
  const groups = reactive<GroupState[]>([emptyGroup("run")]);
  const selected = ref(0);
  // The `configs:` value of the jobs file (empty = no key).
  const configsFile = ref("");
  // The "Run files" checkboxes: unchecked writes retain_files / save_app_output false into
  // every group's global options, checked writes nothing.
  const keepRunFiles = ref(true);
  const saveAppOutput = ref(true);

  // Write state: the outcome of the last write into the local umbrella clone. Launching is
  // SbatchMan's job (ADR-026): the store has no launch state.
  const busy = ref(false);
  const error = ref<string | null>(null);
  const lastWrite = ref<JobsFileWritten | null>(null);
  // The write a 409 answered ("the clone already has this file"). The view asks whether to
  // replace it; write({ overwrite: true }) re-sends only while the name, folder and YAML are
  // still the ones that write had.
  const overwriteFor = ref<WriteSnapshot | null>(null);

  // The umbrella clone this server runs in (ADR-048), once known. Null until the first answer;
  // a failed lookup reads as "no umbrella" with the error as its reason.
  const umbrella = ref<UmbrellaInfo | null>(null);
  // The benchmark folder as typed. Empty means the first existing folder.
  const benchmark = ref("");
  const isUmbrella = computed(() => umbrella.value?.ok === true);
  const effectiveBenchmark = computed(() => {
    const u = umbrella.value;
    if (!u || !u.ok) return "";
    return benchmark.value.trim() || u.benchmarks[0] || "";
  });
  const benchmarkProblem = computed<string | null>(() => {
    if (!isUmbrella.value) return null;
    const folder = effectiveBenchmark.value;
    if (!folder) return "Name the benchmark folder this jobs file goes into.";
    if (!BENCHMARK_FOLDER.test(folder))
      return "The benchmark folder must be one name of letters, digits, dots, dashes and underscores, at most 60 characters, starting with a letter or digit.";
    return null;
  });
  const configNames = computed(() =>
    isUmbrella.value ? (umbrella.value?.configs_names ?? []) : [],
  );
  // The `configs:` value: what the user typed, else the umbrella's own filled configs file as
  // the benchmark folder sees it (`benchmarks/<b>/` is two levels below the umbrella root).
  const configsRef = computed(() => {
    const typed = configsFile.value.trim();
    if (typed) return typed;
    return isUmbrella.value ? (umbrella.value?.configs_ref ?? "") : "";
  });
  // Where Save will put the file, on this machine. Empty until the folder is valid.
  const targetPath = computed(() => {
    const u = umbrella.value;
    if (!u || !u.ok || benchmarkProblem.value) return "";
    return `${u.root}/benchmarks/${effectiveBenchmark.value}/${campaignFileName(name.value)}`;
  });

  // Newest lookup wins.
  let umbrellaRequest = 0;
  async function loadUmbrella(): Promise<void> {
    const mine = ++umbrellaRequest;
    try {
      const found = await api.umbrella.info();
      if (mine === umbrellaRequest) umbrella.value = found;
    } catch (e) {
      if (mine === umbrellaRequest) umbrella.value = { ...NO_UMBRELLA, reason: msg(e) };
    }
  }

  const notice = ref<string | null>(null);
  // The file in the umbrella clone this jobs file was opened from or last saved to. Saving to the
  // same folder and file name replaces it without the replace question.
  const openedFile = ref<{ folder: string; file: string } | null>(null);

  // Everything the editor holds, as text: the dirty check compares it with the state of the last
  // open, save or New. The composed YAML is not used for this: its `configs:` line follows the
  // umbrella lookup, which answers after the page is up.
  const savedStateJson = computed(() =>
    JSON.stringify({
      name: name.value,
      configsFile: configsFile.value,
      benchmark: benchmark.value,
      keepRunFiles: keepRunFiles.value,
      saveAppOutput: saveAppOutput.value,
      variables: variables.map((v) => ({ ...v })),
      groups: groups.map((g) => ({
        tag: g.tag,
        configName: g.configName,
        variables: g.variables.map((v) => ({ ...v })),
        draft: g.draft,
      })),
    }),
  );

  // Snapshot of `savedStateJson` as of the last open/save/New. `isDirty` only warns New/Open when
  // something would actually be lost. Seeded with the initial state so a fresh, untouched jobs
  // file does not read as dirty.
  const savedSnapshot = ref<string>(savedStateJson.value);
  const isDirty = computed(() => savedStateJson.value !== savedSnapshot.value);

  function addGroup() {
    groups.push(emptyGroup("run"));
    selected.value = groups.length - 1;
  }
  function removeGroup(i: number) {
    groups.splice(i, 1);
    if (!groups.length) groups.push(emptyGroup("run"));
    selected.value = Math.min(selected.value, groups.length - 1);
  }

  /** Copy a shared variable into the selected group's own list, so the group can change it.
   * Does nothing when the group already has that name or no shared row has it. */
  function replaceForGroup(name: string) {
    const target = name.trim();
    const g = groups[selected.value];
    const shared = variables.find((v) => v.name.trim() === target);
    if (!g || !shared || g.variables.some((v) => v.name.trim() === target)) return;
    g.variables.push({ name: target, values: [...shared.values] });
  }

  const campaign = computed<SbatchmanCampaign>(() => ({
    configsFile: configsRef.value,
    keepRunFiles: keepRunFiles.value,
    saveAppOutput: saveAppOutput.value,
    variables: variables.map((v) => ({ ...v })),
    groups: groups.map((g) => ({
      tag: g.tag,
      configName: g.configName,
      variables: g.variables.map((v) => ({ ...v })),
      config: toConfig(g.draft),
    })),
  }));

  // The wrapper catalog the jobs file is checked against, once loaded: the laptop's own
  // wrappers, which are what `sbatchman sync` ships. Without a loaded list there is nothing
  // to check.
  const wrapperStore = useWrappersStore();
  const wrapperCatalog = computed(() => {
    const list = wrapperStore.lists["local"]?.wrappers;
    if (!list) return undefined;
    return { cluster: "this laptop", wrappers: new Set(list.map((w) => w.relpath)) };
  });
  // Load it only when there is a wrapper path to check. The wrappers store keeps it.
  // The wrapper paths the jobs file uses: the check above, the picker and the Wrappers tab read them.
  const usedWrappers = computed(() => usedWrapperPaths(groups));
  const anyWrapperPath = computed(() => usedWrappers.value.length > 0);
  watch(
    anyWrapperPath,
    () => {
      if (
        anyWrapperPath.value &&
        !wrapperStore.lists["local"] &&
        !wrapperStore.listLoading["local"]
      )
        void wrapperStore.loadList("local");
    },
    { immediate: true },
  );

  const yaml = computed(() => composeCampaignYaml(campaign.value));
  const currentWrite = (): WriteSnapshot => ({
    name: name.value,
    yaml: yaml.value,
    benchmark: effectiveBenchmark.value,
  });
  const isCurrentWrite = (w: WriteSnapshot | null): boolean =>
    w !== null &&
    w.name === name.value &&
    w.yaml === yaml.value &&
    w.benchmark === effectiveBenchmark.value;
  const needsOverwrite = computed(() => isCurrentWrite(overwriteFor.value));
  const targetIsOpenedFile = computed(
    () =>
      openedFile.value !== null &&
      openedFile.value.folder === effectiveBenchmark.value &&
      openedFile.value.file === campaignFileName(name.value),
  );
  const totalJobs = computed(() => campaignJobCount(campaign.value));
  // Problems that would break `sbatchman launch` or the CRAB worker; write() refuses
  // while any exist.
  const issues = computed(() => validateCampaign(campaign.value, wrapperCatalog.value));

  // Why Save jobs file is unavailable, if it is. Problems come first: the user can act on them
  // even without an umbrella.
  type WriteBlock =
    | { kind: "issues"; count: number }
    | { kind: "no-umbrella"; message: string }
    | { kind: "benchmark"; message: string };
  const writeBlock = computed<WriteBlock | null>(() => {
    if (issues.value.length) return { kind: "issues", count: issues.value.length };
    if (!isUmbrella.value) {
      return { kind: "no-umbrella", message: umbrella.value?.reason || NO_UMBRELLA.reason };
    }
    if (benchmarkProblem.value) return { kind: "benchmark", message: benchmarkProblem.value };
    return null;
  });
  const canWrite = computed(() => writeBlock.value === null && !busy.value);

  // "Saved to ..." and the replace question describe the YAML as it was when written: once the
  // jobs file, its name or its folder changes they would be stale.
  watch([yaml, name, effectiveBenchmark], () => {
    lastWrite.value = null;
    overwriteFor.value = null;
  });

  function jobsForGroup(i: number): number {
    const c = campaign.value;
    const g = c.groups[i];
    return g ? groupJobCount(c, g) : 0;
  }
  function tagSamples(i: number): string[] {
    const c = campaign.value;
    const g = c.groups[i];
    return g ? sampleTags(c, g) : [];
  }

  function _load(s: ParsedJobsFile) {
    configsFile.value = s.configsFile;
    keepRunFiles.value = s.keepRunFiles;
    saveAppOutput.value = s.saveAppOutput;
    variables.splice(0, variables.length, ...s.variables.map((v) => ({ ...v })));
    groups.splice(
      0,
      groups.length,
      ...s.groups.map((g) => ({
        tag: g.tag,
        configName: g.configName,
        variables: g.variables.map((v) => ({ ...v })),
        draft: g.draft,
      })),
    );
    if (!groups.length) groups.push(emptyGroup("run"));
    selected.value = 0;
  }

  function newCampaign(): void {
    name.value = "jobs";
    benchmark.value = "";
    openedFile.value = null;
    _load({
      configsFile: "",
      keepRunFiles: true,
      saveAppOutput: true,
      variables: [],
      groups: [],
    });
    savedSnapshot.value = savedStateJson.value;
    lastWrite.value = null;
    error.value = null;
    notice.value = null;
  }

  function flashNotice(text: string, ms = 3000): void {
    notice.value = text;
    setTimeout(() => {
      if (notice.value === text) notice.value = null;
    }, ms);
  }

  // The jobs files of the clone, each with the reason the editor cannot open it (null = it can).
  // The Open dialog shows an unreadable file disabled, with that reason.
  const files = ref<JobsFileRow[]>([]);
  const filesBusy = ref(false);
  let filesRequest = 0;
  async function loadFiles(): Promise<void> {
    const mine = ++filesRequest;
    filesBusy.value = true;
    try {
      const listed = await api.umbrella.jobsFiles();
      const rows = await Promise.all(
        listed.map(async (f): Promise<JobsFileRow> => {
          try {
            const read = await api.umbrella.readJobsFile(f.folder, f.file);
            const parsed = readOpenable(f.file, read.text);
            return { folder: f.folder, file: f.file, reason: parsed.ok ? null : parsed.reason };
          } catch (e) {
            return { folder: f.folder, file: f.file, reason: msg(e) };
          }
        }),
      );
      if (mine === filesRequest) files.value = rows;
    } catch (e) {
      if (mine === filesRequest) {
        files.value = [];
        error.value = msg(e);
      }
    } finally {
      if (mine === filesRequest) filesBusy.value = false;
    }
  }

  /** Load one jobs file of the clone into the editor, or say why the editor cannot hold it. */
  async function openFile(folder: string, file: string): Promise<boolean> {
    error.value = null;
    notice.value = null;
    busy.value = true;
    try {
      const read = await api.umbrella.readJobsFile(folder, file);
      const parsed = readOpenable(file, read.text);
      if (!parsed.ok) {
        error.value = `Cannot open benchmarks/${folder}/${file}: ${parsed.reason}`;
        return false;
      }
      _load(parsed.state);
      name.value = file.replace(/\.yaml$/, "");
      benchmark.value = folder;
      openedFile.value = { folder, file };
      savedSnapshot.value = savedStateJson.value;
      lastWrite.value = null;
      flashNotice(`Opened benchmarks/${folder}/${file}.`);
      return true;
    } catch (e) {
      error.value = msg(e);
      return false;
    } finally {
      busy.value = false;
    }
  }

  async function write(options: { overwrite?: boolean } = {}): Promise<boolean> {
    error.value = null;
    // Replace what the 409 was about, or the file this jobs file was opened from or saved to;
    // anything else is a plain write again.
    const overwrite =
      (options.overwrite === true && needsOverwrite.value) || targetIsOpenedFile.value;
    overwriteFor.value = null;
    if (issues.value.length) {
      const n = issues.value.length;
      error.value = `Fix the ${n} issue${n === 1 ? "" : "s"} listed in the preview before writing.`;
      return false;
    }
    if (!isUmbrella.value) {
      error.value = umbrella.value?.reason || NO_UMBRELLA.reason;
      return false;
    }
    if (benchmarkProblem.value) {
      error.value = benchmarkProblem.value;
      return false;
    }
    busy.value = true;
    // The jobs file can change while the request is in flight: an answer for a different name,
    // folder or YAML is dropped, not shown as if it described the current one.
    const sent = currentWrite();
    try {
      const written = await api.umbrella.write(sent.benchmark, sent.name, sent.yaml, overwrite);
      if (!isCurrentWrite(sent)) return false;
      lastWrite.value = written;
      // The saved file is now the open one, and its folder is the one in the field.
      openedFile.value = { folder: written.folder, file: written.file };
      benchmark.value = written.folder;
      savedSnapshot.value = savedStateJson.value;
      // A folder this write made is now one of the clone's folders.
      if (written.new_folder) void loadUmbrella();
      return true;
    } catch (e) {
      if (!isCurrentWrite(sent)) return false;
      if (e instanceof ApiError && e.code === "conflict") {
        overwriteFor.value = sent;
      } else {
        error.value = msg(e);
      }
      return false;
    } finally {
      busy.value = false;
    }
  }

  // What to do after a write, shown under the "Saved" line, one step per line. The dashboard
  // never launches jobs, syncs or runs `sbatchman init` (ADR-026), so it says so and names the
  // next commands. Commands sit between backticks (the view renders them as code). A folder this
  // write made has no SbatchMan project on the cluster yet: `./install.sh` there makes it one.
  const nextStepNotice = computed<string | null>(() => {
    const written = lastWrite.value;
    if (!written) return null;
    const steps = ["1) On this laptop, in the umbrella folder: `sbatchman sync`."];
    if (written.new_folder) {
      steps.push(
        "2) New folder: on the cluster, in the umbrella folder, run `./install.sh` once so SbatchMan knows it.",
      );
    }
    steps.push(
      `${steps.length + 1}) On the cluster, in the umbrella folder: \`cd benchmarks/${written.folder} && sbatchman launch -f ${written.file} --dry-run\`, then run it again without \`--dry-run\`.`,
    );
    return ["Not launched yet.", ...steps].join("\n");
  });

  return {
    name,
    configsFile,
    keepRunFiles,
    saveAppOutput,
    configsRef,
    configNames,
    benchmark,
    effectiveBenchmark,
    benchmarkProblem,
    umbrella,
    isUmbrella,
    targetPath,
    loadUmbrella,
    nextStepNotice,
    variables,
    groups,
    selected,
    busy,
    error,
    lastWrite,
    needsOverwrite,
    writeBlock,
    canWrite,
    addGroup,
    removeGroup,
    replaceForGroup,
    campaign,
    yaml,
    totalJobs,
    issues,
    usedWrappers,
    jobsForGroup,
    tagSamples,
    write,
    notice,
    isDirty,
    files,
    filesBusy,
    loadFiles,
    openFile,
    openedFile,
    newCampaign,
  };
});
