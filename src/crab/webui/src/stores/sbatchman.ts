// SbatchMan campaign state. One campaign = shared sweep variables plus a list of
// job groups. Each group owns its OWN small `Draft` (from lib/config,
// exactly one experiment inside) so ExperimentPane/AllocationEditor can be
// mounted independently per group with no shared state between them — no
// Pinia store per group is needed, a plain reactive object is enough.
import { defineStore } from "pinia";
import { computed, reactive, ref, watch } from "vue";
import { api, ApiError } from "@/api/client";
import { useCatalogStore } from "@/stores/catalog";
import type { CampaignEntry, JobsFileWritten, UmbrellaInfo } from "@/api/types";
import {
  type Draft,
  emptyAllocation,
  emptyApp,
  emptyDraft,
  emptyExperiment,
  emptyOptions,
  emptySbatch,
  toConfig,
} from "@/lib/config";
import {
  campaignFileName,
  campaignJobCount,
  composeCampaignYaml,
  groupJobCount,
  sampleTags,
  type SbatchmanCampaign,
  type SbatchmanVar,
  validateCampaign,
} from "@/lib/sbatchman";

function msg(e: unknown): string {
  if (e instanceof ApiError || e instanceof CampaignVersionError) return e.message;
  return "Unexpected error";
}

/** Format of a saved campaign spec. A spec saved before the field existed is version 1. */
export const CAMPAIGN_SPEC_VERSION = 1;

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

/** A saved campaign in a format newer than this dashboard understands. */
export class CampaignVersionError extends Error {}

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

/** The saved/loaded shape of a campaign draft: everything needed to
 * reconstruct the editor's state, distinct from `SbatchmanCampaign` (the
 * composed/derived shape used to emit the YAML, where each group's `draft` has
 * already been reduced to a `CrabConfig` via `toConfig`). Persisted as an opaque
 * dict backend-side (`store/campaign_library.py`). */
export interface CampaignSpec {
  version: number;
  /** The `configs:` value; missing in a spec saved before the field existed. */
  configsFile?: string;
  /** The benchmark folder the user typed; empty means the default. Missing in an older spec. */
  benchmark?: string;
  /** The "Keep run files" checkbox; missing in a spec saved before it existed, which means true. */
  keepRunFiles?: boolean;
  /** The "Save app output" checkbox; missing in an older spec, which means true. */
  saveAppOutput?: boolean;
  variables: SbatchmanVar[];
  groups: GroupState[];
}

// A saved spec is opaque to the backend and may predate fields added later:
// fill every missing piece from the current empty shapes. Keys this dashboard no
// longer knows (the old crabRoot, system and env) are dropped silently.
/* eslint-disable @typescript-eslint/no-explicit-any -- walking untyped saved JSON */
function normalizeDraft(raw: any): Draft {
  const d = raw && typeof raw === "object" ? raw : {};
  const experiments = Array.isArray(d.experiments) ? d.experiments : [];
  const draft: Draft = {
    ...emptyDraft(),
    ...d,
    allocation: { ...emptyAllocation(), ...d.allocation },
    options: { ...emptyOptions(), ...d.options },
    sbatch: { ...emptySbatch(), ...d.sbatch },
    experiments: experiments.map((e: any) => ({
      ...emptyExperiment(),
      ...e,
      allocation: { ...emptyAllocation(), ...e?.allocation },
      options: { ...emptyOptions(), ...e?.options },
      apps: (Array.isArray(e?.apps) ? e.apps : []).map((a: any) => ({ ...emptyApp(), ...a })),
    })),
  };
  if (!draft.experiments.length) draft.experiments.push(emptyExperiment("run"));
  return draft;
}

function normalizeSpec(raw: unknown): CampaignSpec {
  const s = (raw && typeof raw === "object" ? raw : {}) as any;
  const saved = s.version ?? 1;
  if (!Number.isInteger(saved) || saved > CAMPAIGN_SPEC_VERSION) {
    throw new CampaignVersionError(
      `This campaign was saved by a newer dashboard (format ${saved}). Run crab update on this laptop to open it.`,
    );
  }
  const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);
  const str = (v: unknown): string => (typeof v === "string" ? v : "");
  return {
    version: CAMPAIGN_SPEC_VERSION,
    configsFile: str(s.configsFile),
    benchmark: str(s.benchmark),
    keepRunFiles: s.keepRunFiles !== false,
    saveAppOutput: s.saveAppOutput !== false,
    variables: list(s.variables).map((v) => ({ name: str(v?.name), values: list(v?.values) })),
    groups: list(s.groups).map((g) => ({
      tag: str(g?.tag),
      configName: str(g?.configName),
      variables: list(g?.variables).map((v) => ({ name: str(v?.name), values: list(v?.values) })),
      draft: normalizeDraft(g?.draft),
    })),
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** What one write sent: the jobs file name, the folder and the composed YAML. */
interface WriteSnapshot {
  name: string;
  yaml: string;
  benchmark: string;
}

export const useSbatchmanStore = defineStore("sbatchman", () => {
  const name = ref("campaign");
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

  // Campaign library: save/load, mirroring stores/author.ts.
  const library = ref<CampaignEntry[]>([]);
  const entryId = ref<string | null>(null);
  const notice = ref<string | null>(null);

  const spec = computed<CampaignSpec>(() => ({
    version: CAMPAIGN_SPEC_VERSION,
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
  }));
  // `name` lives outside `spec` (it's the library entry's own field, not part
  // of the persisted campaign spec), but a rename with nothing else touched is
  // still an unsaved change — so the dirty-check snapshot covers both.
  const savedStateJson = computed(() => JSON.stringify({ name: name.value, spec: spec.value }));

  // Snapshot of `savedStateJson` as of the last save/open/new-campaign.
  // `isDirty` only warns New/Browse when something would actually be lost
  // (mirrors stores/author.ts's `isDirty`). Seeded with the initial state so a
  // fresh, untouched campaign doesn't read as dirty.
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
  const catalog = useCatalogStore();
  const wrapperCatalog = computed(() => {
    const list = catalog.localBenchmarks?.wrappers;
    if (!list) return undefined;
    return { cluster: "this laptop", wrappers: new Set(list.map((w) => w.relpath)) };
  });
  // Load it only when there is a wrapper path to check. The catalog store caches it.
  const anyWrapperPath = computed(() =>
    groups.some((g) => g.draft.experiments.some((e) => e.apps.some((a) => a.path.trim()))),
  );
  watch(
    anyWrapperPath,
    () => {
      if (anyWrapperPath.value && !catalog.localBusy) void catalog.loadLocalBenchmarks();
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
  const totalJobs = computed(() => campaignJobCount(campaign.value));
  // Problems that would break `sbatchman launch` or the CRAB worker; write() refuses
  // while any exist.
  const issues = computed(() => validateCampaign(campaign.value, wrapperCatalog.value));

  // Why Write files is unavailable, if it is. Problems come first: the user can act on them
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

  function _load(s: CampaignSpec) {
    configsFile.value = s.configsFile ?? "";
    benchmark.value = s.benchmark ?? "";
    keepRunFiles.value = s.keepRunFiles !== false;
    saveAppOutput.value = s.saveAppOutput !== false;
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
    savedSnapshot.value = savedStateJson.value;
  }

  async function loadLibrary(): Promise<void> {
    try {
      library.value = await api.sbatchman.campaigns.list();
    } catch (e) {
      error.value = msg(e);
    }
  }

  function newCampaign(): void {
    entryId.value = null;
    name.value = "campaign";
    _load({
      version: CAMPAIGN_SPEC_VERSION,
      variables: [],
      groups: [],
    });
    lastWrite.value = null;
    error.value = null;
    notice.value = null;
  }

  async function open(id: string): Promise<void> {
    error.value = null;
    notice.value = null;
    busy.value = true;
    try {
      const entry = await api.sbatchman.campaigns.get(id);
      entryId.value = entry.id;
      name.value = entry.name;
      lastWrite.value = null;
      // `entry.spec` is opaque to the backend; this store owns the shape.
      _load(normalizeSpec(entry.spec));
    } catch (e) {
      error.value = msg(e);
    } finally {
      busy.value = false;
    }
  }

  function flashNotice(text: string, ms = 3000): void {
    notice.value = text;
    setTimeout(() => {
      if (notice.value === text) notice.value = null;
    }, ms);
  }

  async function save(): Promise<boolean> {
    error.value = null;
    if (!name.value.trim()) {
      error.value = "Name the campaign before saving.";
      return false;
    }
    busy.value = true;
    try {
      const n = name.value.trim();
      const asDict = spec.value as unknown as Record<string, unknown>;
      const entry = entryId.value
        ? await api.sbatchman.campaigns.update(entryId.value, n, asDict)
        : await api.sbatchman.campaigns.create(n, asDict);
      entryId.value = entry.id;
      // The library keeps names unique: a taken name comes back as "<name>-2". The editor
      // takes the final name so it, the library entry and a later update agree.
      name.value = entry.name;
      await loadLibrary();
      savedSnapshot.value = savedStateJson.value;
      if (entry.name !== n) {
        flashNotice(`Saved as "${entry.name}" because the name "${n}" was taken.`, 6000);
      } else {
        flashNotice(`Saved "${n}".`);
      }
      return true;
    } catch (e) {
      error.value = msg(e);
      return false;
    } finally {
      busy.value = false;
    }
  }

  async function duplicateCampaign(id: string): Promise<void> {
    try {
      const entry = await api.sbatchman.campaigns.duplicate(id);
      await loadLibrary();
      await open(entry.id); // clears `notice` as part of opening; flash after
      flashNotice(`Duplicated as "${entry.name}".`);
    } catch (e) {
      error.value = msg(e);
    }
  }

  async function removeCampaign(id: string): Promise<void> {
    try {
      await api.sbatchman.campaigns.remove(id);
      if (entryId.value === id) newCampaign();
      await loadLibrary();
    } catch (e) {
      error.value = msg(e);
    }
  }

  async function write(options: { overwrite?: boolean } = {}): Promise<boolean> {
    error.value = null;
    // Replace only what the 409 was about; anything else is a plain write again.
    const overwrite = options.overwrite === true && needsOverwrite.value;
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
    jobsForGroup,
    tagSamples,
    write,
    library,
    entryId,
    notice,
    isDirty,
    loadLibrary,
    newCampaign,
    open,
    save,
    duplicateCampaign,
    removeCampaign,
  };
});
