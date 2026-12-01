// TS mirror of the backend contract (Pydantic models / CLI --json shapes).
// Hand-kept in sync with src/crab/web/*; consider code-gen later.

/** Stable error envelope returned by the backend (see web/errors.py). */
import type { components } from "./generated";

export interface ErrorEnvelope {
  code: string;
  message: string;
  detail?: string;
}

/** GET /api/health */
export interface Health {
  status: "ok";
  crab_version: string;
  api_schema: number;
}

/** A cluster connection profile (mirrors web/store/profiles.py Profile). */
// Backend-owned shapes come from the generated OpenAPI types (npm run gen:api;
// staleness enforced by make verify-full), so they cannot silently drift from
// the Pydantic models. Cluster-contract passthrough shapes (benchmarks/nodes)
// stay hand-written below: the backend forwards them verbatim from `crab
// ... --json`, so they are not in the OpenAPI schema.
export type Profile = components["schemas"]["Profile"];

/** GET /api/remotes item = profile + live connection state. */
export type RemoteListItem = components["schemas"]["RemoteListItem"];

/** One slow step of an operation, from GET /api/remotes/{name}/progress. */
export type ProgressStage = components["schemas"]["StageOut"];

/** GET /api/remotes/{name}/progress: the running stages and the server clock (epoch seconds). */
export type ProgressResponse = components["schemas"]["ProgressResponse"];

/** crab info --json (subset the UI uses). */
export interface CrabInfo {
  schema: number;
  crab_version: string;
  crab_root: string;
  layout?: "checkout" | "installed";
  presets: {
    name: string;
    description: string;
    scheduler?: "slurm" | "local";
    launcher?: "srun" | "mpirun" | "direct";
    hosts?: string[];
    error?: string;
    /** Option labels (e.g. "--account") still holding a `<YOUR_...>` value; absent on older clusters. */
    needs?: string[];
    notes?: string[];
  }[];
  /** Shared presets folders the cluster searched; absent on older clusters. */
  presets_sources?: { path: string; exists: boolean }[];
  presets_overrides?: string;
  /** Present only when the presets failed to load. */
  presets_error?: string;
}

/** POST /api/remotes/{name}/connect */
export interface ConnectResult {
  connected: boolean;
  info: CrabInfo | null;
  crab_installed: boolean;
  reason: string | null;
  /** Fix-it message when the cluster's `--json` contract differs from the dashboard's. */
  skew: string | null;
}

/** One guided-install step (mirrors web/remoteops/bootstrap.py). */
export interface BootstrapStep {
  id: string;
  label: string;
  command: string;
}

/** POST /api/remotes/{name}/bootstrap/plan */
export interface BootstrapPlan {
  installed: boolean;
  info: CrabInfo | null;
  reason: string | null;
  pre_commands: string[];
  steps: BootstrapStep[];
}

/** POST /api/remotes/{name}/bootstrap/run */
export interface StepResult {
  rc: number;
  ok: boolean;
  stdout: string;
  stderr: string;
}

/** POST /api/remotes/{name}/bootstrap/verify */
export interface DetectResult {
  installed: boolean;
  info: CrabInfo | null;
  reason: string | null;
  skew: string | null;
}

// -- Experiment authoring ----------------------------------------

/** One application within an experiment (engine-shaped; extra keys allowed). */
export interface AppConfig {
  path: string;
  args?: string;
  collect?: boolean;
  start?: string;
  end?: string;
  partition?: string;
  [key: string]: unknown;
}

export interface Experiment {
  description?: string;
  local_options?: Record<string, unknown>;
  apps: Record<string, AppConfig>;
}

/** The engine config document a `crab run` consumes. */
export interface CrabConfig {
  /** Format version (engine `CONFIG_SCHEMA_VERSION`); absent in configs written before it. */
  schema_version?: number;
  global_options: Record<string, unknown>;
  experiments: Record<string, Experiment>;
}

/** A saved config in the local library (generated from web/store/library.py). */
export type LibraryEntry = Omit<components["schemas"]["LibraryEntry"], "config"> & {
  config: CrabConfig;
};

/** Create/update response: the entry plus shape warnings for the saved config
 * (advisory only — the save always succeeds). */
export type SavedEntry = LibraryEntry & { warnings: string[] };

// -- Cluster catalog (pickers; crab list-benchmarks / nodes --json) --

export interface WrapperMetric {
  name: string | null;
  unit: string | null;
  conv: boolean;
}

/** One discovered wrapper file (loadable or not — unloadable are still listed). */
export interface Wrapper {
  file: string;
  relpath: string; // what goes into an app's `path`, e.g. "blink/alltoall/alltoall_comm_only.py"
  group: string;
  loadable: boolean;
  benchmark_id: string | null;
  bench_name: string | null;
  metadata: WrapperMetric[];
  error?: string;
}

/** GET /api/remotes/{name}/benchmarks */
export interface BenchmarksResult {
  schema: number;
  benchmarks: { id?: string; [key: string]: unknown }[];
  wrappers: Wrapper[];
}

export interface NodePartition {
  name: string;
  avail?: string;
  nodes?: number;
}

/** GET /api/remotes/{name}/nodes */
export interface NodesResult {
  schema: number;
  available: boolean;
  partitions: NodePartition[];
  nodes: string[];
  note?: string;
}

// -- Jobs (submit & monitor) ---------------------------------------

export type JobRecord = components["schemas"]["JobRecord"];
/** GET /api/jobs item = job record + whether its cluster is currently connected. */
export type JobListItem = components["schemas"]["JobListItem"];
/** POST /api/jobs/{id}/cancel — `cancelled` is false when the job was already gone. */
export type CancelResponse = components["schemas"]["CancelResponse"];

/** POST /api/jobs/submit — accepted immediately, resolved async. */
export type SubmissionAccepted = components["schemas"]["SubmissionAccepted"];
/** GET /api/jobs/submissions/{id} — poll target for an in-flight submit/rerun. */
export type SubmissionStatus = components["schemas"]["SubmissionStatus"];

/** One captured stream in a job's logs (crab logs --json; cli/contract.py). */
export interface LogStream {
  path: string;
  exists: boolean;
  content: string;
  truncated: boolean;
}

/** GET /api/jobs/{id}/logs — cluster-contract passthrough, not in the OpenAPI schema. */
export interface JobLogs {
  schema: number;
  data_dir: string;
  stdout: LogStream;
  stderr: LogStream;
  /** True when served from the local fallback cache (cluster unreachable), not fetched live. */
  stale: boolean;
  /** ISO timestamp of when the cached copy was fetched; null for a live response. */
  cached_at: string | null;
}

/** One error_app_<id>.log entry (crab logs --experiment --json; cli/contract.py). */
export interface ExperimentLogFile extends LogStream {
  app_id: string;
}

/** GET /api/jobs/{id}/logs?experiment= — cluster-contract passthrough, not in the OpenAPI schema. */
export interface ExperimentLogs {
  schema: number;
  data_dir: string;
  files: ExperimentLogFile[];
  /** True when served from the local fallback cache (cluster unreachable), not fetched live. */
  stale: boolean;
  /** ISO timestamp of when the cached copy was fetched; null for a live response. */
  cached_at: string | null;
}

/** GET /api/jobs/{id}/experiments — every experiment for one exact submission. */
export type JobDetail = components["schemas"]["JobDetail"];

/** GET /api/jobs/report/{config_name} — every experiment ever run under a use case. */
export type UseCaseReport = components["schemas"]["UseCaseReport"];
export type ReportExperiment = components["schemas"]["ReportExperiment"];

// -- Results dashboard -----------------------------------------

/** POST /api/results/{cluster}/{system}/{jobBasename}/fetch — accepted immediately, resolved async. */
export type FetchAccepted = components["schemas"]["FetchAccepted"];
/** GET .../fetch/{fetch_id} — poll target for an in-flight fetch. */
export type FetchStatus = components["schemas"]["FetchStatus"];
/** GET /api/results/{cluster}/{system}/{jobBasename} — a job's fetched CSV tree, parsed into {experiment: {app: rows}}. */
export type ResultsData = components["schemas"]["ResultsData"];
/** GET /api/results/cache — total bytes across every cached job's result tree. */
export type CacheSize = components["schemas"]["CacheSize"];
/** GET /api/results — every (cluster, system, job_basename) the picker can show. */
export type ResultsIndex = components["schemas"]["ResultsIndex"];
export type ResultsJobEntry = components["schemas"]["ResultsJobEntry"];
/** GET .../experiments — per-experiment status/run-failure counts for one job. */
export type ExperimentRunStatus = components["schemas"]["ExperimentRunStatus"];
export type ExperimentRunStatusList = components["schemas"]["ExperimentRunStatusList"];

// -- The local umbrella clone --------------------------------------

/** GET /api/umbrella: the clone the dashboard works on (ok: false with a reason when there is none). */
export type UmbrellaInfo = components["schemas"]["UmbrellaInfo"];

/** GET /api/umbrella/jobs-files: one `benchmarks/<folder>/<file>.yaml` of the clone. */
export type JobsFileEntry = components["schemas"]["JobsFileEntry"];
export type JobsFileText = components["schemas"]["JobsFileText"];

/** POST /api/umbrella/jobs-files: where the jobs file was written. */
export type JobsFileWritten = components["schemas"]["JobsFileWritten"];

/** GET /api/umbrella/sync: whether `sbatchman sync` can run, and which sync blocks it would push. */
export type SyncStatus = components["schemas"]["SyncStatus"];

/** POST /api/umbrella/sync: what one run did (a failed block is in `blocks`, not an HTTP error). */
export type SyncResult = components["schemas"]["SyncResult"];
export type SyncBlockResult = components["schemas"]["SyncBlockResult"];

// -- The umbrella's configs template (Configs tab) -----------------

/** GET/PUT /api/umbrella/configs: the template's cluster blocks and what is wrong in it. */
export type ConfigsInfo = components["schemas"]["ConfigsInfo"];

/** One cluster block: its shared defaults (read-only) and its configs. */
export type ClusterConfig = components["schemas"]["ClusterConfigModel"];

/** One config of a block, as the form shows it. */
export type ConfigEntry = components["schemas"]["ConfigEntryModel"];

/** One config as the form sends it back. */
export type ConfigUpdate = components["schemas"]["ConfigUpdateModel"];

/** PUT /api/umbrella/configs body. */
export type ConfigsUpdateBody = components["schemas"]["ConfigsUpdateBody"];

/** POST /api/umbrella/configs/clusters: the new site file and the fresh state. */
export type ClusterAdded = components["schemas"]["ClusterAdded"];

// -- Wrappers page -------------------------------------------------

/** Where a wrapper's binary comes from (`crab wrappers list --json`, cli/wrappers_catalog.py). */
export type BinaryStatus = "config" | "receipt" | "path" | "missing" | "error" | "unknown";

/** One wrapper on the cluster's search path. */
export interface WrapperEntry {
  relpath: string;
  path: string;
  folder: string;
  loadable: boolean;
  error: string | null;
  benchmark_id: string | null;
  executable: string | null;
  keys: string[];
  metrics: string[];
  binary: { status: BinaryStatus; path: string | null; detail?: string };
}

/** GET /api/wrappers/{target}/list */
export interface WrappersResult {
  schema: number;
  search_path: string[];
  wrappers: WrapperEntry[];
}

/** POST /api/wrappers/{target}/receipts body (mirrors web/api/wrappers.py ReceiptImport). */
export interface ReceiptImport {
  id: string;
  binary: string;
  pre_run: string[];
  launcher: "" | "srun" | "mpirun";
}

/** POST /api/wrappers/{target}/receipts response (`crab receipts set --json`). */
export interface ReceiptImportResult {
  schema: number;
  receipt: Record<string, unknown>;
}

// -- Wrappers section: per-target routes (/api/wrappers/{target}/...) ----
// Hand-written: the backend returns the CLI's plain dicts, so generated.ts has no schemas for
// them. Shapes follow `crab wrappers show|status|pull --json` (docs/reference/cli.md, section
// "crab wrappers").

/** Where wrappers are looked at: this laptop (`id` "local") or a cluster profile. */
export interface WrapperTarget {
  id: string;
  label: string;
  connected: boolean;
  local: boolean;
}

/** One metric a wrapper parses; `conv` marks the convergence target. */
export interface WrapperSummaryMetric {
  name: string;
  unit: string;
  role: "check" | null;
  conv: boolean;
}

/** One sample case that names the wrapper (`crab wrappers show --json`, `samples`). */
export interface WrapperSample {
  name: string;
  args: string;
  /** What the case expects: parsed rows, a parse error, or (invalid) neither or both. */
  kind: "rows" | "error" | "invalid";
}

/** GET /api/wrappers/{target}/show (`crab wrappers show --json`). */
export interface WrapperSummary {
  relpath: string;
  path: string;
  folder: string;
  moved_from: string | null;
  loadable: boolean;
  error: string | null;
  benchmark_id: string | null;
  executable: string | null;
  keys: string[];
  description: { text: string; source: "docstring" | "readme" | null; path: string | null };
  metrics: WrapperSummaryMetric[];
  binary: { status: BinaryStatus; path: string | null; detail?: string };
  source: { commit: string | null; url: string | null };
  /** Absent when the target's crab is older than the dashboard. */
  samples?: WrapperSample[];
  local?: boolean;
}

/** GET /api/wrappers/{target}/source (`crab wrappers show --json --source`). */
export interface WrapperSource {
  relpath: string;
  code: { text: string; truncated: boolean };
  /** Of the text above; only the local target returns it (the editor sends it back with a save). */
  sha256?: string;
}

/** PUT /api/wrappers/local/source: the new text and the sha256 of the text it replaces. */
export type WrapperSourceEdit = components["schemas"]["WrapperSourceEdit"];

/** The answer of that PUT: the saved path and the sha256 of the text now on disk. */
export interface WrapperSourceSaved {
  relpath: string;
  sha256: string;
}

/** One sample case's result (`crab wrappers test --json`); `wrapper` is "" for an unreadable case. */
export interface WrapperTestRow {
  status: string;
  label: string;
  detail: string;
  wrapper: string;
}

/** POST /api/wrappers/{target}/test (`crab wrappers test <app> --json`). */
export interface WrapperTestResult {
  schema: number;
  failed: number;
  results: WrapperTestRow[];
}

/** GET /api/wrappers/{target}/status (`crab wrappers status --json`). */
export interface CloneStatus {
  dir: string;
  clone: boolean;
  detail: string | null;
  commit: string | null;
  subject: string | null;
  branch: string | null;
  modified: string[];
  upstream: { url: string | null; head: string | null; error: string | null };
  behind: number | null;
  ahead: number | null;
  state: "up to date" | "behind" | "ahead" | "diverged" | "unknown";
}

/** POST /api/wrappers/{target}/pull (`crab wrappers pull --json`). */
export interface PullResult {
  schema: number;
  dir: string;
  action: "updated" | "up to date" | "cloned" | "skipped";
  old: string | null;
  new: string | null;
  detail?: string;
}

/** An API error kept in a store: the envelope's code, message and detail. */
export interface WrappersError {
  code: string;
  message: string;
  detail?: string;
}
