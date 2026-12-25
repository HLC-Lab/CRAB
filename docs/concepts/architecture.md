# Architecture

CRAB rests on two ideas: the orchestrator/worker split (how a run reaches the compute nodes) and the
wrapper / recipe / receipt model (how arbitrary applications are made runnable). Everything else
builds on them.

## High-level responsibilities

| Layer | Location | Job |
|-------|----------|-----|
| Entry point (CLI) | `src/crab/cli/` | Collect configuration, choose a preset, hand off to the engine. |
| Engine | `src/crab/core/engine.py` | The control core. Runs in one of two modes (orchestrator or worker). |
| Experiment runner | `src/crab/core/experiment/runner.py` | Drives a single experiment: load apps (`experiment/apps.py`), allocate nodes, run, check convergence, save data. |
| Launcher | `src/crab/core/execution/launcher/` | Translate "run this command on these nodes" into `srun` / `mpirun` invocations. |
| Wrappers | `wrappers/` | Per-application adapters: how to launch and how to parse output. |
| Setup (recipes + receipts) | `src/crab/setup/` | Build benchmarks and record where their binaries live. |

## The two-phase execution model

`crab run` does not execute your benchmarks directly. A run is split across two separate
processes, both implemented by the `Engine` class:

```mermaid
flowchart TD
    A["User: crab run config.json -p leonardo"] --> B["Orchestrator<br/>(login node)"]
    B -->|"writes config.json + environment.json<br/>generates crab_job.sh"| C["data/&lt;system&gt;/&lt;name&gt;_&lt;timestamp&gt;/"]
    B -->|"sbatch crab_job.sh"| D["Slurm queue"]
    D -->|"job starts on compute nodes"| E["Worker<br/>crab worker --workdir &lt;dir&gt;"]
    C -->|"read back by worker"| E
    E -->|"one per experiment"| F["ExperimentRunner"]
    F -->|"results"| C
```

The diagram shows the Slurm path; the local scheduler skips the queue, as step 4 of phase 1 says.

Phase 1, the orchestrator (`Engine._run_orchestrator`, runs on the login node):

1. Loads the selected preset and merges its environment, Slurm directives, and shell header.
2. Loads all benchmark receipts (and injects each as a `CRAB_PATH_<ID>` environment variable).
3. Creates a timestamped data directory and writes `config.json`, `environment.json` and
   `execution.json` (the preset's scheduler, launcher and hosts) into it.
4. Under the `slurm` scheduler, generates `crab_job.sh` with the computed `#SBATCH` headers and
   submits it with `sbatch`. Under the `local` scheduler there is no batch script: it starts a
   detached supervisor process that runs the worker on this machine (see
   [Running without Slurm](../using/running-without-slurm.md)).

The job's payload is `crab worker --workdir <data_dir>` in both cases.

Phase 2, the worker (`Engine._run_worker`, runs on the allocated compute nodes):

1. Reads `config.json` / `environment.json` back from the data directory.
2. Injects the framework environment and takes the node list: under Slurm it expands
   `$SLURM_NODELIST`, under the local scheduler it is the first `numnodes` hosts of the preset.
3. Runs each experiment in turn through an `ExperimentRunner`.

!!! info "The handoff is the filesystem"
    The orchestrator and worker never share memory. They communicate only through the files
    written into the data directory. That directory is both the input contract for the worker and
    the output location for results, which is why a CRAB run is fully reproducible from its folder.

!!! warning "Slurm is on the critical path"
    The preset's `scheduler` decides how the job is submitted: `slurm` submits it with `sbatch`
    (`scheduler/slurm.py`), and `local` runs it as a detached process on this machine
    (`scheduler/local.py`, for development and testing). The preset's `launcher` decides how
    *individual applications* are started inside the worker: `srun`, `mpirun` or `direct`,
    where `direct` runs the application command as is (`launcher/srun.py`, `launcher/mpirun.py`,
    `launcher/direct.py`). The `srun` launcher needs the `slurm` scheduler. On a cluster, Slurm
    stays on the critical path.

## The wrapper / recipe / receipt model

This is how "any application can be run" without modifying the framework. Three distinct concepts
collaborate, so keep them separate in your mind:

```mermaid
flowchart LR
    R["Recipe<br/>src/crab/setup/recipes/*.py<br/><i>how to build</i>"]
    -->|"crab setup<br/>downloads &amp; compiles"| T["Receipt<br/>local/receipts/&lt;id&gt;.json<br/><i>where the binary is</i>"]
    T -->|"read at runtime"| W["Wrapper<br/>wrappers/*.py<br/><i>how to launch &amp; parse</i>"]
    W -->|"uniform metrics"| D["data_app_&lt;id&gt;.csv"]
```

### Wrapper

A Python module in `wrappers/` containing a class literally named `app` that subclasses `base`
(`src/crab/wrappers/base.py`). It defines:

- `metadata`: a list of metric descriptors, each `{"name": ..., "unit": ..., "conv": ...}`
  (`conv` marks a metric as a convergence target).
- `get_binary_path()`: the absolute path to the executable (often read from a receipt or a
  `CRAB_PATH_*` environment variable).
- `read_data()`: parses `self.stdout` and returns a list of lists: one inner list of samples
  per metric, in the same order as `metadata`.

Wrappers are loaded dynamically *by file path* at experiment setup time, so adding a benchmark
requires no changes to the core.

### Recipe

A class in `src/crab/setup/recipes/` subclassing `BenchmarkRecipe`. It describes how to
download and build a benchmark (clone, compile, locate the binary). Recipes are auto-discovered
by `setup/registry.py` and are used only by the `crab setup` wizard.

### Receipt

A JSON file at `local/receipts/<benchmark_id>.json`, managed by `setup/memory.py`. It is the
output of building a recipe and the input the wrapper reads at runtime, recording:

- `binary_path`: where the built executable lives.
- `type`: how the binary was obtained: `binary`, `module` or `source`.
- `hooks.pre_run`: shell commands to run before launching the application, such as a module load.
- `launcher_override`: the launcher kind, `srun` or `mpirun`, to use instead of the preset's
  launcher. Empty means use the preset's. Any other value makes the experiment fail at setup.
- `target_arch`: e.g. `gpu`, used for a guardrail check against the requested partition.

The `local/receipts/` folder is created on first use; receipts in the older `config/environments/` folder are still read.
At run time the orchestrator loads every receipt and exports each binary path as a `CRAB_PATH_<ID>`
environment variable for wrappers to read.

## Per-experiment lifecycle

Inside the worker, `ExperimentRunner` manages one experiment at a time:

1. `setup()`: load the wrappers, resolve each app's launcher, give each app its nodes from the
   `layout` (`core/allocation/allocator.py`, `core/allocation/layout.py`), and build a
   `DataContainer` per collected metric.
2. `execute()`: repeat the experiment until `minruns` runs have succeeded, and never past
   `maxruns` runs (failed ones count). Each run drives an
   event loop that starts/stops applications on schedule, polls their processes, and resolves
   "start after app N finishes" dependencies. After `minruns` successful runs, the loop stops early once metrics
   reach statistical convergence (`core/data/utils.py::check_CI`, the confidence-interval
   width is smaller than `beta × mean`). It then writes the per-application CSV files
   (`save_results()`) and the row in `metadata.csv`, also when an error, a cancel or the time limit
   ends the loop early: the completed runs are kept.
3. `teardown()`: guarantee every process is killed before the next experiment.

A single application launch (`core/process/manager.py::run_job`) writes a per-app bash script
under `<run_dir>/.wrappers/`, sources the cluster's module system, runs any `pre_run` hooks, and
then executes the launch command built by the experiment's launcher (`srun`, `mpirun` or
`direct`), draining stdout on a background thread.

### Node layout

The allocator maps the job's node list onto the applications from the `layout` block in
`global_options` (or an experiment's `local_options`):

- Named groups in `layout.groups`, each with `nodes` or `share` and optionally `switch` or `hosts`,
  split the job's nodes. Apps pick groups with `on`; an app without `on` gets every group, and a
  chained app inherits its head's nodes and groups.
- `order` places groups when no group has a switch label: `"linear"` (default) gives contiguous
  blocks, `"interleaved"` deals nodes round-robin with `stride` per turn, and `"random"` shuffles
  the node list with a `seed` you give or one CRAB draws per experiment. The seed and each app's
  nodes go into `crab_run.json` (`allocations`).
- Switch labels (`groups.<name>.switch`) and `switches` distance rules (`near`/`far`) place groups
  on leaf switches, using the scheduler's switch tree or a preset's `switches` map. A job-level
  layout also records its requested and achieved placement under `layout` in `crab_run.json`.
- `cores` (`"disjoint"` default, or `"shared"`) says whether co-running apps on shared nodes keep
  to different cores; see [Shared nodes](../reference/configuration.md#shared-nodes).
- Without a `layout`, each chain head gets an even, disjoint, linear block of the job's nodes.

See [Layout](../reference/configuration.md#layout).

## Output layout

Results are written under `data/<CRAB_SYSTEM>/<name>_<timestamp>/`:

- Run-level provenance: `config.json`, `environment.json`, `execution.json`, `crab_run.json`,
  `slurm_output.log` and `slurm_error.log` (both schedulers write these two names), and under
  Slurm `crab_job.sh`.
- Per experiment: `<experiment>/data_app_<id>.csv` (or `.h5`), `error_app_<id>.log`,
  `bindings_app_<id>.log` for applications started with `mpirun` or `srun`, and per-run
  `run_<n>/.wrappers/` launch scripts.
- A system-level `metadata.csv` registry, appended atomically with file locking so concurrent
  CRAB jobs on a shared filesystem don't corrupt it.

## Where CRAB keeps its files

CRAB runs in one of two layouts, described in
[ADR-038](../dev/dashboard/decisions/adr-038-two-layouts.md). The code is `src/crab/paths.py`, and
`crab info` prints the layout (`installed` for a pip install) and the home.

In a git checkout, `local/` sits at the root, next to `src/` and `wrappers/`. Git ignores it, so
it holds the files that belong to this machine and never conflict with an update:

| Path | What it is | Who creates it |
|------|------------|----------------|
| `local/presets/` | Your override files: `*.json` files that patch the shared presets from the crab-wrappers clone (see [Your overrides](../using/presets.md#your-overrides)). The shared presets are the files in `wrappers/presets/`. | You: run `mkdir -p local/presets` in the checkout, then add a file. |
| `local/receipts/` | One receipt per configured benchmark. | `crab setup` |
| `local/wrappers/` | Private or in-progress wrappers, searched before `wrappers/`. | You, if you need it. |

A pip install has no checkout, so CRAB keeps its files in user folders. The table lists the places
on Linux; other systems use their own user data and config folders.

| Folder | What it holds |
|--------|---------------|
| `~/.local/share/crab` (the home) | `data/` (results), `benchmarks/` (source builds) and `wrappers/` (the crab-wrappers clone: the wrappers and the shared presets in `presets/`). |
| `~/.config/crab` | `presets/` (your override files), `receipts/` and `wrappers/` (private or in-progress wrappers, searched before the shared ones). |

Two variables move them:

- `CRAB_HOME` sets the home, and puts the config folder at `$CRAB_HOME/config`. It must be an
  absolute path (`~` is fine): a relative value stops the command with an error.
- `CRAB_PATH_PRESETS` sets the folder of your override files. It must be an absolute path
  (`~` is fine), like `CRAB_HOME`.

The package ships no presets: the shared ones come from the crab-wrappers clone, with the wrappers.

The wrappers are not part of the package either. The first time a command needs them (`crab run`,
`crab setup`, `crab wrappers ...`), CRAB prints one line and clones
[crab-wrappers](https://github.com/HLC-Lab/crab-wrappers) into `~/.local/share/crab/wrappers`. This
needs git and network access on that machine. It does not happen in a call with `--json` (a hint is
printed instead) or when `CRAB_PATH_WRAPPERS` is set. If the clone fails, run `crab wrappers pull`
once the network is back.
