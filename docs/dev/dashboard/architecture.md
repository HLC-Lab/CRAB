# Web dashboard architecture

The web dashboard (`crab web`) is a **laptop-local control plane** for CRAB: a FastAPI backend
plus a Vue single-page app that let a researcher manage clusters, author experiment configs,
and submit, monitor, and analyze runs, for all their clusters from one
UI. It never runs on the HPC system itself.

!!! note "The `sbatchman` line is smaller"
    On the `sbatchman` line the dashboard works on the umbrella clone on this laptop and opens no SSH
    connection ([ADR-048](decisions/adr-048-sbatchman-dashboard-works-on-the-local-umbrella.md)). The
    Remotes, Connect, Install CRAB, Author, Jobs and Results code stays in the tree but is not mounted. The
    sections below say which pieces are live on that line and which are unmounted; the rest describes
    `develop`.

## The one immovable fact

The CRAB worker runs *inside the Slurm allocation*, on the cluster. The dashboard is a control
plane and viewer only: the cluster's own `crab` CLI/engine stays authoritative for everything
(sbatch header merging, security checks, allocation semantics). **Never re-implement engine
logic in the backend or the frontend.**

```
LAPTOP                                              CLUSTER (per remote)
crab web → uvicorn (127.0.0.1) → browser SPA        researcher's CRAB checkout
  FastAPI backend ── asyncssh (one reused ──────►   crab <cmd> --json
  local JSON stores    connection per remote)       sbatch → crab worker → data/
```

## Backend map — `src/crab/web/`

| Module | Role |
|---|---|
| `server.py` | App factory, `/api/health`, router wiring, SPA serving (traversal-guarded, `no-cache` shell) |
| `run.py` | `crab web` entry: uvicorn on localhost, opens the browser |
| `settings.py` | `platformdirs` paths; env overrides `CRAB_WEB_CONFIG_DIR` / `CRAB_WEB_DATA_DIR` / `CRAB_WEB_LIBRARY_DIR` / `CRAB_WEB_PORT` |
| `errors.py` | Error taxonomy; every API error is the stable envelope `{code, message, detail?}` |
| `api/` | Routes only, no business logic. Mounted on the `sbatchman` line: `umbrella.py`, `wrappers.py` and `progress.py`. Unmounted there: `remotes.py`, `bootstrap.py`, `sbatchman.py`, `local.py`, `experiments.py`, `jobs.py`, `jobs_submit.py`, `jobs_report.py`, `results.py` |
| `umbrella_local.py` | The umbrella clone on this laptop: finds it, lists and reads `benchmarks/<folder>/*.yaml`, writes a jobs file atomically, reads and edits the configs template (`ruamel.yaml` round trip, comments kept), adds a cluster block and its `site/<name>.env`. `api/umbrella.py` calls it and nothing else does (`sbatchman` line only) |
| `umbrella_sync.py` | `sbatchman sync` for the umbrella (`sbatchman` line only): reads SbatchMan's `remotes-config.toml` for the sync blocks of this umbrella, runs one `sbatchman sync --backend rsync --clusters C --aliases A` per block with no stdin and no terminal (300 s, one run at a time, stopped on shutdown), and reads the verdict from the `✓` and `✗` lines because SbatchMan exits 0 on failure ([ADR-049](decisions/adr-049-dashboard-runs-sbatchman-sync.md)) |
| `progress.py` | The in-memory board of what a slow step is doing; `api/progress.py` mounts only its poll route `GET /api/remotes/{name}/progress`, which the Wrappers page uses for `local` |
| `connections/` | `transport.py` (`Transport` ABC; `SSHTransport` via asyncssh, `LocalTransport` via subprocess), `manager.py` (one reused live connection per remote, liveness eviction) |
| `remoteops/` | `crab_cli.py` (builds/runs `bash -lc "… crab <args> --json"`, parses JSON), `bootstrap.py` (guided CRAB install, for profiles without a `crab_command`) |
| `store/` | `profiles.py` (`clusters.json`), `library.py` (experiment configs) — atomic writes, slug-validated ids |

### How a profile reaches `crab`

`remoteops/crab_cli.py::build_crab_command` turns a profile and the `crab` arguments into one
`bash -lc` command. A local profile runs the backend's own interpreter (`python -m crab`). For an
SSH profile the command has two shapes:

- **Checkout (the default).** The profile's `remote_setup` lines, then `cd <remote_crab>/CRAB`,
  then `. <venv>/bin/activate` (`venv_activate`, else `<remote_crab>/CRAB/.venv/bin/activate`),
  then `crab <args>`. `remote_crab` is the base dir; CRAB always lives at `<remote_crab>/CRAB`.
- **A command of the user's own.** When the profile's `crab_command` is set (one executable with no
  whitespace, validated by `store/profiles.py::check_crab_command`, for example
  `~/.local/bin/crab` for a pipx install), the command is the `remote_setup` lines, then
  `<crab_command> <args>`. There is no `cd` and no venv activation. A leading `~` in
  `crab_command` expands on the cluster. The bootstrap refuses such a profile
  (`remoteops/bootstrap.py::ensure_installable`): the user manages that install, so the dashboard
  has nothing to clone or build, and the UI hides the Install CRAB panel.

### Layering rule

`api/` → `remoteops/` + `store/` → `connections/`. Imports point down this list only;
`server.py` wires the layers together. All remote execution goes through `Transport.run`
(SSH and local are interchangeable), with a timeout on every call, and every failure mapped to
an `errors.py` class — the process must never crash on a remote or user error.

On the `sbatchman` line `api/umbrella.py` reaches `umbrella_local.py` directly. That module reuses two
pure helpers of the unmounted `remoteops/umbrella.py` (`config_names`, `check_benchmark_folder`) and
`store/sbatchman.py::campaign_slug`, which names a jobs file. `api/wrappers.py` accepts only the
`local` target there: the laptop's own `crab`, through `LocalTransport`.

### HTTP API

Routes mounted on the `sbatchman` line:

| Route | Purpose |
|---|---|
| `GET /api/health` | Liveness + version handshake; `sbatchman: true` |
| `GET /api/umbrella` | The umbrella clone: root, template, the `configs:` value a new jobs file gets, benchmark folders, config names per cluster. A folder that is not an umbrella answers `ok: false` with the reason, not an error |
| `GET /api/umbrella/jobs-files` · `GET /api/umbrella/jobs-files/{folder}/{file}` | The clone's `benchmarks/*/*.yaml` files, and one file's text |
| `POST /api/umbrella/jobs-files` | Write `benchmarks/<folder>/<slug>.yaml`: folder through `check_benchmark_folder`, name through `campaign_slug`, the resolved path must stay inside `benchmarks/`; `409` when the file exists and `overwrite` is false |
| `GET /api/umbrella/configs` · `PUT /api/umbrella/configs` | The configs template as the Configs form shows it (clusters, per-config fields, token-marked values, problems, a `revision`); save the form back through managed fields only, `409` when the file changed since `revision` |
| `POST /api/umbrella/configs/clusters` | Append a cluster block and create `site/<name>.env`; `409` for an existing block or site file |
| `GET /api/umbrella/sync` · `POST /api/umbrella/sync` | Whether `sbatchman sync` can run (the sync blocks, or the reason it cannot, and `running`), and run it. A run answers with each block's verdict and the output tail. `409` while another sync runs or when `sbatchman` is missing, `422` when the setup is not ready |
| `GET /api/wrappers/{target}/list` · `/show?relpath=` · `/source?relpath=` · `/status`, `POST /api/wrappers/{target}/pull` · `/receipts` · `/test` | Wrappers section. `{target}` is `local` only on this line, any other name is `not_found`. Each runs this laptop's `crab wrappers ...` / `crab receipts set` with `--json` (`/source` is `show --json --source`, `/test` is `test <app> --json`; an older crab answers `crab_outdated`) |
| `GET /api/remotes/{name}/progress` | What the slow step of that target is doing now (the Wrappers page polls it for `local`) |
| `GET /{path}` | SPA fallback (serves `web/static/`) |

Routes that exist in the tree and are **unmounted** on the `sbatchman` line (`create_app(include_unmounted_routers=True)`
adds them for the API type generator only): `/api/remotes` (profile CRUD, connect, disconnect, benchmarks,
nodes), `/api/remotes/{name}/bootstrap/...`, `/api/sbatchman/...` (the SSH write path and the drafts library),
`/api/local/benchmarks`, `/api/experiments`, `/api/jobs...`, and `/api/results...`. On `develop` they are all mounted:

| Route | Purpose |
|---|---|
| `GET/POST /api/remotes`, `PUT/DELETE /api/remotes/{name}` | Cluster profile CRUD (non-secret) |
| `POST /api/remotes/{name}/connect` · `/disconnect` | Open/close the SSH session; connect runs `crab info --json` |
| `GET /api/remotes/{name}/benchmarks` · `/nodes` | Cluster catalog (wrapper picker, node reference) |
| `POST /api/remotes/{name}/bootstrap/plan` · `/install` · `/verify` | Guided CRAB install on a bare cluster |
| `GET /api/local/benchmarks` | Same catalog introspection for the CRAB checkout on this machine |
| `GET/POST /api/experiments`, `GET/PUT/DELETE /api/experiments/{id}`, `POST .../duplicate` | Local experiment library |
| `POST /api/jobs/submit` · `GET /api/jobs/submissions/{id}` | Submit an authored config to a cluster; poll the submission |
| `GET /api/jobs` · `POST /api/jobs/{id}/cancel` | Job list and cancel |
| `GET /api/jobs/{id}/logs` · `/experiments` · `GET /api/jobs/report/{config_name}` | Job detail: logs, per-experiment rows, the use-case report across submissions |
| `GET /api/results` · `GET /api/results/{cluster}/{system}/{job}` · `.../experiments` | Fetched results: list, one job, its experiments |
| `POST /api/results/{cluster}/{system}/{job}/fetch` · `GET .../fetch/{fetch_id}` | Start a result download from the cluster; poll it |
| `GET/DELETE /api/results/cache` | Inspect or clear the local results cache |

### Local state (laptop)

On the `sbatchman` line the dashboard's own state is small: the Wrappers page uses the session and the
wrapper files of this laptop, and the jobs files and the configs template live in the umbrella clone
(`benchmarks/`, `configs/`, `site/`), where SbatchMan reads them. The folders below are what `develop` keeps.

```
<user_config_dir>/crab/clusters.json      cluster profiles (never secrets)
<user_data_dir>/crab/experiments/*.json   authored experiment configs (library);
                                          relocatable via CRAB_WEB_LIBRARY_DIR (ADR-014)
```

Auth is agent / key / password (in-memory only); host-key checking is `strict` or, for
round-robin login nodes, `insecure` per profile. No secrets are ever persisted or logged.

**API protection:** every `/api/*` request must carry the per-process session token
(`X-Crab-Token`, delivered to the SPA via a meta tag in the served `index.html`) and arrive
with a local `Host`/`Origin` — middleware rejects anything else, closing the CSRF and
DNS-rebinding attack class on an API that can execute SSH commands (see ADR-013).

## The CLI JSON seam — `src/crab/cli/contract.py`

The backend talks to a cluster **only** by running `crab <cmd> --json` there and parsing
stdout; it never screen-scrapes. The shapes carry `CONTRACT_SCHEMA` (integer) so version skew
between laptop and cluster is detectable. Adding a field is backward-safe; renaming or
removing one requires a schema bump.

| Command | Returns |
|---|---|
| `crab info --json` | version, schema, crab_root, presets — the connect handshake |
| `crab list-benchmarks --json` | receipts + wrapper introspection (id, metadata, loadable) |
| `crab nodes --json` | sinfo partitions/nodes (degrades gracefully off-Slurm) |
| `crab run <cfg> -p <preset> --json` | `{job_id, data_dir, system}` (logs go to stderr; stdout stays clean JSON) |
| `crab status [ids] --json` | job states via squeue → sacct → UNKNOWN |
| `crab history --json` | parsed per-system `metadata.csv` |

### The Wrappers section

The Wrappers page uses the same seam: `crab wrappers list|show|test|status|pull --json` and
`crab receipts set --json` are the only calls, and the engine decides everything they report (the
clone's state against GitHub, which wrappers load, where each binary comes from, a wrapper's
description, metrics, sample cases, source text and test results). The page never reads a wrapper
file itself, so a cluster target works like the laptop. A wrapper counts as registered when its
binary status is `config`, `receipt` or `path` (`lib/wrappers.ts`); one that is not is normal, and
only a wrapper that cannot be loaded is a problem ([ADR-047](decisions/adr-047-unregistered-wrappers-are-not-a-problem.md)).
The backend's `/api/wrappers/{target}/...` routes run them on the
target and return the JSON unchanged (`/source` keeps only `relpath` and `code`). `local` is a built-in target backed by `LocalTransport`: it
is always present, needs no connection and runs the laptop's own `crab`, so one code path serves
the laptop and every connected cluster (a cluster profile named `local` is refused). Three engine
refusals get their own error codes: `crab_outdated` when the target's `crab` has no such
subcommand or option (`show --source`, `test --json`), `not_found` when `show` names a wrapper (or
`test` an app folder) the target does not have, and `conflict` when `pull` stops because tracked
files have local edits. `/source` and `/test` validate their arguments before any command runs:
the relative path as for `show`, and the app name as a folder name that cannot be an option.

## Frontend map — `src/crab/webui/`

Vue 3 (`<script setup lang="ts">`, strict TS) + Vite + Pinia + vue-router. The top navigation
is Remotes · Author · Wrappers · Jobs · Results (`App.vue`); `/` redirects to `/remotes`. On the `sbatchman`
line it is SbatchMan · Configs · Wrappers, `/` redirects to `/sbatchman`, and every other path lands there too.
The `/sbatchman` and `/configs` routes check `lib/mode.ts` (the served page carries a `crab-sbatchman` meta tag) and
fall back to `/wrappers` without it.

| Route | View |
|---|---|
| `/sbatchman` (`sbatchman` line) | The jobs file editor: New, Open, Save jobs file, Jobs file settings, groups, the YAML preview |
| `/configs` (`sbatchman` line) | The configs template: one tab per cluster block, a form per config, add a cluster |
| `/remotes` (`develop`) | Cluster profiles and connections |
| `/author` (`develop`) | Experiment authoring and library |
| `/wrappers` | Wrappers of This laptop and each connected cluster: Status (clone against GitHub, wrappers that cannot load) and Library (tree with a Registered-only filter; summary with source, samples, keys and a Test button) |
| `/jobs` · `/jobs/:recordId` · `/jobs/report/:configName` (`develop`) | Job list, one submission, use-case report |
| `/results` · `/results/compare` · `/results/:cluster/:system/:jobBasename` (`develop`) | Fetched results, comparison, one job's results |

| Where | Role |
|---|---|
| `src/api/` | `client.ts` (the only place `fetch` is called; errors normalized to the envelope) + `types.ts` |
| `src/lib/config.ts` | The config brain: UI `Draft` ⇄ engine JSON (`toConfig`/`fromConfig`). Validation lives in `configValidate.ts`, flow-diagram layout in `flow.ts`, helpers both sides share in `configShared.ts`; `config.ts` re-exports their public names. All pure — no IO — and covered by the unit suite |
| `src/lib/sbatchman.ts` · `lib/configs.ts` | `sbatchman` line, pure like `config.ts`: the jobs file model (`composeCampaignYaml` writes the YAML, `parseJobsFile` reads one back and refuses what it cannot represent) and the Configs form model with its client-side checks |
| `src/stores/` | Pinia: `app` (health/theme), `remotes`, `author` (draft + library), `catalog` (per-cluster benchmark/node cache), `wrappers`, `jobs`, `jobDetail`, `report`, `results`; on the `sbatchman` line `sbatchman` (the open jobs file and its umbrella state), `configs` and `progress` are the live ones, and `wrappers` is read by the picker too (one catalog, ADR-048) |
| `src/views/`, `src/components/` | Presentation; components never fetch directly |

Config-mapping rules that must not regress (enforced by the round-trip suite): options are
emitted only when set (untouched editors emit no key); tri-state booleans distinguish unset
from explicit false; numeric *options* are emitted as strings but allocation numbers
(`split`/`share`/`stride`/`seed`) as numbers; unknown app keys are wrapper attributes and are
preserved; a per-experiment `local_options.allocation` is force-emitted because omitting it
means "inherit the global"; legacy `applications` configs and top-level `split` allocations
are normalized on import (split becomes named partitions — semantic, not byte, equivalence).

## Build and serving model

- `npm run build` (in `src/crab/webui/`) type-checks and builds **into
  `src/crab/web/static/`, which is committed** and shipped in the wheel — end users never run
  node. Any frontend source change must include the rebuilt static output in the same commit.
- `crab` is normally installed editable during development: backend (Python) changes need a
  `crab web` restart; frontend rebuilds only need a browser hard-refresh (the SPA shell is
  served `Cache-Control: no-cache`; hashed assets cache forever).
- Dev loop alternative: `npm run dev` proxies `/api` to a running backend on port 8899.

## Related docs

- [Testing & verification](testing.md) — the gates and how to run them
- [Roadmap](roadmap.md) · [Deferred](deferred.md)
- [Decision records](decisions/index.md) — why things are the way they are
