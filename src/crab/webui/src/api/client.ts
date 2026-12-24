// Typed API client. All backend access goes through here so error handling
// and the envelope contract live in one place (instructions §4).

import type {
  BenchmarksResult,
  BootstrapPlan,
  CacheSize,
  CancelResponse,
  CloneStatus,
  ConnectResult,
  CrabConfig,
  DetectResult,
  ErrorEnvelope,
  ExperimentLogs,
  ExperimentRunStatusList,
  FabricAnswer,
  FabricStateAnswer,
  FetchAccepted,
  FetchStatus,
  ForecastAnswer,
  Health,
  JobDetail,
  JobListItem,
  JobLogs,
  LayoutPreviewAnswer,
  LibraryEntry,
  NodeDetailAnswer,
  NodesResult,
  Profile,
  ProgressResponse,
  PullResult,
  ProbeKindsAnswer,
  ProbeSubmitAnswer,
  ProbeSubmitRequest,
  PulseAnswer,
  QueueAnswer,
  ReceiptImport,
  ReceiptImportResult,
  RemoteListItem,
  ResultsData,
  ResultsIndex,
  SavedEntry,
  StepResult,
  SubmissionAccepted,
  SubmissionStatus,
  TrafficAnswer,
  UseCaseReport,
  WrapperSource,
  WrapperSourceEdit,
  WrapperSourceSaved,
  WrapperSummary,
  WrapperTestResult,
  WrappersResult,
} from "./types";

/** Error thrown for any non-2xx response, carrying the backend envelope. */
export class ApiError extends Error {
  code: string;
  detail?: string;
  status: number;

  constructor(env: ErrorEnvelope, status: number) {
    super(env.message);
    this.name = "ApiError";
    this.code = env.code;
    this.detail = env.detail;
    this.status = status;
  }
}

// Per-session API token: the backend injects it into the served index.html as
// a meta tag; every /api request must echo it (X-Crab-Token) or gets a 401.
// Dev fallback: Vite's dev server serves its own index (no meta), so a token
// logged by `crab web -v` can be stored once as localStorage.CRAB_DEV_TOKEN.
function sessionToken(): string {
  const meta = document.querySelector('meta[name="crab-token"]');
  return meta?.getAttribute("content") || localStorage.getItem("CRAB_DEV_TOKEN") || "";
}
const API_TOKEN = sessionToken();

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let resp: Response;
  try {
    resp = await fetch(path, {
      headers: { "Content-Type": "application/json", "X-Crab-Token": API_TOKEN },
      ...init,
    });
  } catch {
    // Network-level failure (backend down, etc.) — normalise to ApiError.
    throw new ApiError(
      { code: "network_error", message: "Cannot reach the dashboard backend." },
      0,
    );
  }

  if (!resp.ok) {
    let env: ErrorEnvelope;
    try {
      env = (await resp.json()) as ErrorEnvelope;
    } catch {
      env = { code: "http_error", message: `Request failed (${resp.status}).` };
    }
    throw new ApiError(env, resp.status);
  }

  if (resp.status === 204) return undefined as T;
  return (await resp.json()) as T;
}

function resultsPath(cluster: string, system: string, jobBasename: string): string {
  return `/api/results/${encodeURIComponent(cluster)}/${encodeURIComponent(system)}/${encodeURIComponent(jobBasename)}`;
}

export const api = {
  health: () => request<Health>("/api/health"),

  local: {
    benchmarks: () => request<BenchmarksResult>("/api/local/benchmarks"),
  },

  remotes: {
    list: () => request<RemoteListItem[]>("/api/remotes"),
    add: (profile: Partial<Profile>) =>
      request<Profile>("/api/remotes", {
        method: "POST",
        body: JSON.stringify(profile),
      }),
    update: (name: string, profile: Partial<Profile>) =>
      request<Profile>(`/api/remotes/${encodeURIComponent(name)}`, {
        method: "PUT",
        body: JSON.stringify(profile),
      }),
    remove: (name: string) =>
      request<void>(`/api/remotes/${encodeURIComponent(name)}`, { method: "DELETE" }),
    connect: (name: string, password?: string) =>
      request<ConnectResult>(`/api/remotes/${encodeURIComponent(name)}/connect`, {
        method: "POST",
        body: JSON.stringify({ password: password ?? null }),
      }),
    disconnect: (name: string) =>
      request<void>(`/api/remotes/${encodeURIComponent(name)}/disconnect`, {
        method: "POST",
      }),

    // Cluster catalog (require a live connection; for the authoring pickers).
    benchmarks: (name: string) =>
      request<BenchmarksResult>(`/api/remotes/${encodeURIComponent(name)}/benchmarks`),
    nodes: (name: string) => request<NodesResult>(`/api/remotes/${encodeURIComponent(name)}/nodes`),
    // The cluster's switch tree and node profiles (cached on the laptop; `refresh` asks the cluster again).
    fabric: (name: string, opts?: { refresh?: boolean }) =>
      request<FabricAnswer>(
        `/api/remotes/${encodeURIComponent(name)}/fabric${opts?.refresh ? "?refresh=1" : ""}`,
      ),
    // Live node states, a hostlist per state (never cached).
    fabricState: (name: string) =>
      request<FabricStateAnswer>(`/api/remotes/${encodeURIComponent(name)}/fabric/state`),
    // One node in detail: Slurm profile, preset topology, best probe (live through your own job, else cached).
    fabricNode: (name: string, host: string) =>
      request<NodeDetailAnswer>(
        `/api/remotes/${encodeURIComponent(name)}/fabric/node/${encodeURIComponent(host)}`,
      ),
    // The cluster's hardware kinds and which of them a probe has measured (live).
    probeKinds: (name: string) =>
      request<ProbeKindsAnswer>(`/api/remotes/${encodeURIComponent(name)}/probe`),
    // One 2-minute job of 1 node per unmeasured kind (`kinds` picks some). It spends node time:
    // `confirm` is required unless `dry_run`, which only returns the scripts.
    probeSubmit: (name: string, body: ProbeSubmitRequest) =>
      request<ProbeSubmitAnswer>(`/api/remotes/${encodeURIComponent(name)}/probe`, {
        method: "POST",
        body: JSON.stringify(body),
      }),
    // The cluster's running and pending jobs (live, never cached); `mine` asks for your own only,
    // `usage` adds the live CPU, memory and energy of your own running jobs where the site allows it.
    // `since` is the `rev` of the answer held: the answer then lists only the differences.
    queue: (name: string, opts?: { mine?: boolean; usage?: boolean; since?: string }) => {
      const query = new URLSearchParams();
      if (opts?.mine) query.set("mine", "true");
      if (opts?.usage) query.set("usage", "true");
      if (opts?.since) query.set("since", opts.since);
      const text = query.toString();
      return request<QueueAnswer>(
        `/api/remotes/${encodeURIComponent(name)}/queue${text ? `?${text}` : ""}`,
      );
    },
    // The whole machine's job counters and partition totals (`sdiag`); cached 60 s on the laptop,
    // `refresh` asks the cluster again.
    pulse: (name: string, opts?: { refresh?: boolean }) =>
      request<PulseAnswer>(
        `/api/remotes/${encodeURIComponent(name)}/pulse${opts?.refresh ? "?refresh=true" : ""}`,
      ),
    // Where and when a job shape would start (`sbatch --test-only`: nothing is submitted); never cached.
    forecast: (name: string, shape: { nodes?: number; gpus_per_node?: number; time?: string }) => {
      const query = new URLSearchParams();
      if (shape.nodes !== undefined) query.set("nodes", String(shape.nodes));
      if (shape.gpus_per_node !== undefined)
        query.set("gpus_per_node", String(shape.gpus_per_node));
      if (shape.time) query.set("time", shape.time);
      const text = query.toString();
      return request<ForecastAnswer>(
        `/api/remotes/${encodeURIComponent(name)}/forecast${text ? `?${text}` : ""}`,
      );
    },
    // What `crab validate -p <preset>` says about a draft config on the cluster: errors, warnings and
    // the nodes the layout would pick (never cached; the draft is staged on the cluster to check it).
    layoutPreview: (name: string, config: CrabConfig) =>
      request<LayoutPreviewAnswer>(`/api/remotes/${encodeURIComponent(name)}/layout-preview`, {
        method: "POST",
        body: JSON.stringify({ config }),
      }),
    // Measured NIC traffic of the nodes of your own running jobs (live, never cached; it can take a
    // minute: one counter sampling per job), plus the admin per-link loads when the preset has them.
    traffic: (name: string) =>
      request<TrafficAnswer>(`/api/remotes/${encodeURIComponent(name)}/traffic`),

    // The slow steps running now for this remote (or `local`), polled while a call is busy.
    progress: (name: string) =>
      request<ProgressResponse>(`/api/remotes/${encodeURIComponent(name)}/progress`),

    bootstrap: {
      plan: (name: string) =>
        request<BootstrapPlan>(`/api/remotes/${encodeURIComponent(name)}/bootstrap/plan`, {
          method: "POST",
        }),
      install: (name: string, preCommands: string[]) =>
        request<StepResult>(`/api/remotes/${encodeURIComponent(name)}/bootstrap/install`, {
          method: "POST",
          body: JSON.stringify({ pre_commands: preCommands }),
        }),
      verify: (name: string) =>
        request<DetectResult>(`/api/remotes/${encodeURIComponent(name)}/bootstrap/verify`, {
          method: "POST",
        }),
    },
  },

  experiments: {
    list: () => request<LibraryEntry[]>("/api/experiments"),
    get: (id: string) => request<LibraryEntry>(`/api/experiments/${encodeURIComponent(id)}`),
    create: (name: string, config: CrabConfig) =>
      request<SavedEntry>("/api/experiments", {
        method: "POST",
        body: JSON.stringify({ name, config }),
      }),
    update: (id: string, name: string, config: CrabConfig) =>
      request<SavedEntry>(`/api/experiments/${encodeURIComponent(id)}`, {
        method: "PUT",
        body: JSON.stringify({ name, config }),
      }),
    duplicate: (id: string) =>
      request<LibraryEntry>(`/api/experiments/${encodeURIComponent(id)}/duplicate`, {
        method: "POST",
      }),
    remove: (id: string) =>
      request<void>(`/api/experiments/${encodeURIComponent(id)}`, { method: "DELETE" }),
  },

  jobs: {
    list: () => request<JobListItem[]>("/api/jobs"),
    submit: (body: {
      profile_name: string;
      config_id?: string;
      config?: CrabConfig;
      name?: string;
      preset?: string;
      only?: string[];
      rerun_of?: string;
    }) =>
      request<SubmissionAccepted>("/api/jobs/submit", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    submissionStatus: (submissionId: string) =>
      request<SubmissionStatus>(`/api/jobs/submissions/${encodeURIComponent(submissionId)}`),
    cancel: (id: string) =>
      request<CancelResponse>(`/api/jobs/${encodeURIComponent(id)}/cancel`, { method: "POST" }),
    logs: (id: string) => request<JobLogs>(`/api/jobs/${encodeURIComponent(id)}/logs`),
    experimentLogs: (id: string, experiment: string) =>
      request<ExperimentLogs>(
        `/api/jobs/${encodeURIComponent(id)}/logs?experiment=${encodeURIComponent(experiment)}`,
      ),
    report: (configName: string) =>
      request<UseCaseReport>(`/api/jobs/report/${encodeURIComponent(configName)}`),
    experiments: (id: string) =>
      request<JobDetail>(`/api/jobs/${encodeURIComponent(id)}/experiments`),
  },

  // Wrappers section: `target` is "local" (this laptop) or a connected cluster's name.
  wrappers: {
    list: (target: string) =>
      request<WrappersResult>(`/api/wrappers/${encodeURIComponent(target)}/list`),
    show: (target: string, relpath: string) =>
      request<WrapperSummary>(
        `/api/wrappers/${encodeURIComponent(target)}/show?${new URLSearchParams({ relpath })}`,
      ),
    source: (target: string, relpath: string) =>
      request<WrapperSource>(
        `/api/wrappers/${encodeURIComponent(target)}/source?${new URLSearchParams({ relpath })}`,
      ),
    /** Saves a local wrapper's text (this laptop only; `sha` is the sha256 of the text replaced). */
    saveSource: (body: WrapperSourceEdit) =>
      request<WrapperSourceSaved>("/api/wrappers/local/source", {
        method: "PUT",
        body: JSON.stringify(body),
      }),
    test: (target: string, app: string) =>
      request<WrapperTestResult>(`/api/wrappers/${encodeURIComponent(target)}/test`, {
        method: "POST",
        body: JSON.stringify({ app }),
      }),
    status: (target: string) =>
      request<CloneStatus>(`/api/wrappers/${encodeURIComponent(target)}/status`),
    pull: (target: string) =>
      request<PullResult>(`/api/wrappers/${encodeURIComponent(target)}/pull`, { method: "POST" }),
    importBinary: (target: string, body: ReceiptImport) =>
      request<ReceiptImportResult>(`/api/wrappers/${encodeURIComponent(target)}/receipts`, {
        method: "POST",
        body: JSON.stringify(body),
      }),
  },

  results: {
    index: () => request<ResultsIndex>("/api/results"),
    fetch: (cluster: string, system: string, jobBasename: string) =>
      request<FetchAccepted>(`${resultsPath(cluster, system, jobBasename)}/fetch`, {
        method: "POST",
      }),
    fetchStatus: (cluster: string, system: string, jobBasename: string, fetchId: string) =>
      request<FetchStatus>(
        `${resultsPath(cluster, system, jobBasename)}/fetch/${encodeURIComponent(fetchId)}`,
      ),
    get: (cluster: string, system: string, jobBasename: string) =>
      request<ResultsData>(resultsPath(cluster, system, jobBasename)),
    experiments: (cluster: string, system: string, jobBasename: string) =>
      request<ExperimentRunStatusList>(`${resultsPath(cluster, system, jobBasename)}/experiments`),
    cacheSize: () => request<CacheSize>("/api/results/cache"),
    clearCache: () => request<void>("/api/results/cache", { method: "DELETE" }),
  },
};
