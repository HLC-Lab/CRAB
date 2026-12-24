# Web dashboard architecture

The web dashboard (`crab web`) is a **laptop-local control plane** for CRAB: a FastAPI backend
plus a Vue single-page app that let a researcher manage clusters, author experiment configs,
and submit, monitor, and analyze runs, for all their clusters from one
UI. It never runs on the HPC system itself.

## The one immovable fact

The CRAB worker runs *inside the Slurm allocation*, on the cluster. The dashboard is a control
plane and viewer only: the cluster's own `crab` CLI/engine stays authoritative for everything
(sbatch header merging, security checks, node layout semantics). **Never re-implement engine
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
| `api/` | Routes only, no business logic: `remotes.py`, `bootstrap.py`, `wrappers.py`, `experiments.py`, `local.py`, `jobs.py`, `jobs_submit.py`, `jobs_report.py`, `results.py`, `probe.py` |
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

### HTTP API

| Route | Purpose |
|---|---|
| `GET /api/health` | Liveness + version handshake |
| `GET/POST /api/remotes`, `PUT/DELETE /api/remotes/{name}` | Cluster profile CRUD (non-secret) |
| `POST /api/remotes/{name}/connect` · `/disconnect` | Open/close the SSH session; connect runs `crab info --json` |
| `GET /api/remotes/{name}/benchmarks` · `/nodes` | Cluster catalog (wrapper picker, node reference) |
| `GET /api/remotes/{name}/fabric[?refresh=1]` · `/fabric/state` | The cluster's switch tree and node profiles (`crab fabric --json [--preset <profile preset>]`), cached on the laptop per remote and preset and served from the cache unless `refresh` is set; then the live node states (`crab fabric --state --json`), never cached, one request in flight per remote and preset. An older cluster crab without the verb answers `crab_outdated` |
| `GET /api/remotes/{name}/queue[?mine=true][&usage=true]` | The cluster's running and pending jobs (`crab jobs --json [--mine] [--usage]`), never cached, one request in flight per remote, preset, `mine` and `usage`. With `usage` your own running jobs gain `usage.steps[]` (`ave_cpu_s`, `max_rss_bytes` from `sstat`) and `energy_j` (from `sacct`), where the site lets them be read |
| `GET /api/remotes/{name}/pulse[?refresh=true]` | The whole machine's job counters and each partition's totals (`crab fabric --pulse --json`: `sdiag` and `scontrol show partition`), cached 60 s in memory per remote and preset. The two parts are independent: a part the site denies is `null` with its reason under `reasons` |
| `GET /api/remotes/{name}/forecast?nodes=&gpus_per_node=&time=&qos=&account=&partition=&exclusive=` | Where and when a job shape would start (`crab fabric --forecast --json`: `sbatch --test-only`, nothing is submitted): the start estimate with the cluster's offset and the nodes Slurm would pick, or Slurm's refusal in `refused`. Never cached; a value Slurm must not see is refused before the cluster is asked |
| `GET /api/remotes/{name}/probe` · `POST` | The cluster's hardware kinds and which were measured (`crab probe --missing --json`); `POST {kinds, confirm, dry_run}` submits one job of 1 node for 2 minutes per unmeasured kind (`crab probe --submit --json`), only with `confirm: true`; `dry_run` returns the scripts and submits nothing |
| `POST /api/remotes/{name}/bootstrap/plan` · `/install` · `/verify` | Guided CRAB install on a bare cluster |
| `GET /api/local/benchmarks` | Same catalog introspection for the CRAB checkout on this machine |
| `GET /api/wrappers/{target}/list` · `/show?relpath=` · `/source?relpath=` · `/status`, `POST /api/wrappers/{target}/pull` · `/receipts` · `/test` | Wrappers section: `local` = this laptop, else a connected cluster; each runs the target's `crab wrappers ...` / `crab receipts set` with `--json` (`/source` is `show --json --source`, `/test` is `test <app> --json`; an older crab answers `crab_outdated`) |
| `GET/POST /api/experiments`, `GET/PUT/DELETE /api/experiments/{id}`, `POST .../duplicate` | Local experiment library |
| `POST /api/jobs/submit` · `GET /api/jobs/submissions/{id}` | Submit an authored config to a cluster; poll the submission |
| `GET /api/jobs` · `POST /api/jobs/{id}/cancel` | Job list and cancel |
| `GET /api/jobs/{id}/logs` · `/experiments` · `GET /api/jobs/report/{config_name}` | Job detail: logs, per-experiment rows, the use-case report across submissions |
| `GET /api/results` · `GET /api/results/{cluster}/{system}/{job}` · `.../experiments` | Fetched results: list, one job, its experiments |
| `POST /api/results/{cluster}/{system}/{job}/fetch` · `GET .../fetch/{fetch_id}` | Start a result download from the cluster; poll it |
| `GET/DELETE /api/results/cache` | Inspect or clear the local results cache |
| `GET /{path}` | SPA fallback (serves `web/static/`) |

### Local state (laptop)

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
| `crab fabric [--state] [-p <preset>] --json` | switch tree and node profiles, or node states per hostlist (`available: false` with a note when `sinfo` is missing) |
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
is Remotes · Author · Wrappers · Jobs · Results (`App.vue`); `/` redirects to `/remotes`.

| Route | View |
|---|---|
| `/remotes` | Cluster profiles and connections |
| `/author` | Experiment authoring and library |
| `/wrappers` | Wrappers of This laptop and each connected cluster: Status (clone against GitHub, wrappers that cannot load) and Library (tree with a Registered-only filter; summary with source, samples, keys and a Test button) |
| `/jobs` · `/jobs/:recordId` · `/jobs/report/:configName` | Job list, one submission, use-case report |
| `/results` · `/results/compare` · `/results/:cluster/:system/:jobBasename` | Fetched results, comparison, one job's results |

| Where | Role |
|---|---|
| `src/api/` | `client.ts` (the only place `fetch` is called; errors normalized to the envelope) + `types.ts` |
| `src/lib/config.ts` | The config brain: UI `Draft` ⇄ engine JSON (`toConfig`/`fromConfig`). Validation lives in `configValidate.ts`, flow-diagram layout in `flow.ts`, helpers both sides share in `configShared.ts`; `config.ts` re-exports their public names. All pure — no IO — and covered by the unit suite |
| `src/stores/` | Pinia: `app` (health/theme), `remotes`, `author` (draft + library), `catalog` (per-cluster benchmark/node cache), `wrappers`, `jobs`, `jobDetail`, `report`, `results` |
| `src/views/`, `src/components/` | Presentation; components never fetch directly |

Config-mapping rules that must not regress (enforced by the round-trip suite): options are
emitted only when set (untouched editors emit no key); tri-state booleans distinguish unset
from explicit false; numeric *options* are emitted as strings but layout numbers
(`nodes`/`share`/`stride`/`seed`) as numbers; unknown app keys are wrapper attributes and are
preserved; a per-experiment `local_options.layout` is force-emitted when the experiment overrides
the layout, because omitting it means "inherit the global"; legacy `applications` configs are
normalized on import. The editor reads and writes `layout` with per-app `on`; the removed
`allocation` and `partition` keys are not emitted.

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
