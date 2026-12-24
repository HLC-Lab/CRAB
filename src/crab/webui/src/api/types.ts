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
  on?: string[];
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

/** GET /api/remotes/{name}/fabric: the switch tree and node profiles (static, cached on the laptop). */
export type FabricAnswer = components["schemas"]["FabricAnswer"];
export type Fabric = components["schemas"]["Fabric"];
export type FabricGroup = components["schemas"]["FabricGroup"];
export type FabricJoin = components["schemas"]["FabricJoin"];
export type FabricLevel = components["schemas"]["FabricLevel"];
export type FabricProfile = components["schemas"]["FabricProfile"];
/** A declared cable between two groups that are not parent and child (a dragonfly global link). */
export type FabricLink = components["schemas"]["FabricLink"];
/** Declared torus positions: `dims`, `wrap` and `at` (host to grid position). */
export type FabricCoords = components["schemas"]["FabricCoords"];
/** The preset's documented description of the real network (`fabric_physical`): its source and kinds. */
export type FabricPhysical = components["schemas"]["FabricPhysical"];
/** One documented kind of switch group: model, switch count, node and up links, contention. */
export type FabricPhysicalKind = components["schemas"]["FabricPhysicalKind"];
/** The links from one node to its leaf switch: count, rate, and how many nodes share a card. */
export type FabricNodeLinks = components["schemas"]["FabricNodeLinks"];
/** All the links from one group of a kind to its parent group: count and rate. */
export type FabricUpLinks = components["schemas"]["FabricUpLinks"];
/** Where each thing the fabric shows comes from (`Fabric.facts`): absent from an older CRAB. */
export type FabricFacts = components["schemas"]["FabricFacts"];
export type FabricFact = components["schemas"]["FabricFact"];
/** GET /api/remotes/{name}/probe: the hardware kinds and which of them were measured. */
export type ProbeKindsAnswer = components["schemas"]["ProbeKindsAnswer"];
export type ProbeKind = components["schemas"]["ProbeKind"];
/** POST /api/remotes/{name}/probe: one 2-minute job of 1 node per kind; needs `confirm`. */
export type ProbeSubmitRequest = components["schemas"]["ProbeSubmitRequest"];
export type ProbeSubmitAnswer = components["schemas"]["ProbeSubmitAnswer"];
/** GET /api/remotes/{name}/fabric/state: a compressed hostlist per node state (live). */
export type FabricStateAnswer = components["schemas"]["FabricStateAnswer"];
/**
 * GET /api/remotes/{name}/fabric/node/{host}: one node's Slurm profile, the preset's topology and
 * the best probe (live through your own job, else cached). `sources` and `probed_at` say where the
 * parts came from and when; `topology` and `probe` are free-form objects.
 */
export type NodeDetailAnswer = components["schemas"]["NodeDetailAnswer"];
export type NodeDetailProfile = components["schemas"]["NodeDetailProfile"];
export type NodeDetailJob = components["schemas"]["NodeDetailJob"];
export type NodeDetailSources = components["schemas"]["NodeDetailSources"];
/** GET /api/remotes/{name}/queue: the cluster's running and pending jobs (live, never cached). */
export type QueueAnswer = components["schemas"]["QueueAnswer"];
/**
 * POST /api/remotes/{name}/layout-preview: what `crab validate -p <preset> --json` says about a
 * draft config on the cluster: `ok`, `errors`, `warnings` and `layout_pick` (the hosts the layout
 * would get, or why not; null without a preset or when the config has errors). Never cached.
 */
export type LayoutPreviewAnswer = components["schemas"]["LayoutPreviewAnswer"];
export type LayoutPick = components["schemas"]["LayoutPick"];
/** One layout group's picked hosts (a hostlist) and the switches they sit under. */
export type LayoutPickGroup = components["schemas"]["LayoutPickGroup"];
/** One running or pending job; `nodes` is empty while pending, `expected_nodes` what Slurm plans. */
export type QueueJob = components["schemas"]["QueueJob"];
export type QueueCounts = components["schemas"]["QueueCounts"];
/** The live usage of an own running job (`sstat`): one entry per step; `energy_j` is on the job. */
export type JobUsage = components["schemas"]["JobUsage"];
export type JobUsageStep = components["schemas"]["JobUsageStep"];
/**
 * GET /api/remotes/{name}/pulse: the machine's job counters (`sdiag`) and each partition's totals,
 * two independent parts that may be null with a reason under `reasons`. Cached 60 s on the laptop.
 */
export type PulseAnswer = components["schemas"]["PulseAnswer"];
export type Pulse = components["schemas"]["Pulse"];
export type PulseCycle = components["schemas"]["PulseCycle"];
export type PulsePartition = components["schemas"]["PulsePartition"];
/**
 * GET /api/remotes/{name}/forecast: where and when a job shape would start (`sbatch --test-only`,
 * nothing is submitted), or Slurm's refusal in `refused`. Never cached.
 */
export type ForecastAnswer = components["schemas"]["ForecastAnswer"];
/**
 * GET /api/remotes/{name}/traffic: measured NIC traffic of the nodes of your own running jobs
 * (live, never cached), plus the per-link loads of the admin file the preset names. `hosts` maps a
 * node to its NICs and the job it was read through; `failed` lists nodes that gave no counters and
 * `notes` says what is missing. `available: false` (a local preset) carries only `note`.
 */
export type TrafficAnswer = components["schemas"]["TrafficAnswer"];
/** One node that was sampled: its NICs and the id of your job it was sampled through. */
export type TrafficHost = components["schemas"]["TrafficHost"];
/** One NIC's Gb/s out and in and its `port_xmit_wait` rate (congestion); a rate is null when unknown. */
export type TrafficNic = components["schemas"]["TrafficNic"];
/** One link load (0 to 1) from the admin file; `a` and `b` are group ids or switch names. */
export type TrafficLink = components["schemas"]["TrafficLink"];
/** A node that gave no counters, and why. */
export type TrafficFailure = components["schemas"]["TrafficFailure"];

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
/**
 * `JobDetail.placement`: the job's `layout` record from its `crab_run.json` (each group's request
 * next to the hosts it got, with their leaf switch and the switch one level above); null when the
 * job had no layout or the record is unreadable.
 */
export type JobPlacement = components["schemas"]["JobPlacement"];
export type PlacementGroup = components["schemas"]["PlacementGroup"];
export type PlacedHost = components["schemas"]["PlacedHost"];
export type RequestedGroup = components["schemas"]["RequestedGroup"];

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
