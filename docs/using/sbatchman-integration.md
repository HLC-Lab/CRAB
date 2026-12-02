# Using CRAB with SbatchMan

On the `sbatchman` line, [SbatchMan](https://github.com/LorenzoPichetti/SbatchMan) submits and monitors the jobs, and each job runs `crab worker`. CRAB builds, runs and parses the benchmarks inside the allocation SbatchMan obtained.

The dashboard does not launch, monitor or plot a SbatchMan campaign. The [roadmap](../dev/roadmap.md#relationship-with-sbatchman) says why.

## Partner umbrella

The install, the project setup, the campaigns, the launch and the results walkthrough are in [crab-sbatchman](https://github.com/HLC-Lab/crab-sbatchman), the partner umbrella repo. It pins CRAB and the wrappers to tested commits.

CRAB alone runs on Python 3.10 or newer, but SbatchMan needs Python 3.11 or newer. On Python 3.10, `sbatchman` stops with `ModuleNotFoundError: No module named 'tomllib'`. Create the virtual environment with a Python 3.11 or newer, then check it with `python3 --version`.

Inside the umbrella, `crab update` does not apply. Update the umbrella with `git pull` and `git submodule update --init`. `crab update` stops with:

```text
CRAB is a submodule of <dir>: update the umbrella (`git pull`, then `git submodule update --init`), not CRAB itself.
```

## Jobs file keys

A jobs file is a YAML file that SbatchMan reads. CRAB never reads it: the `preprocess` script writes the CRAB config into the job folder, and `command` runs the worker on it.

| Key | Meaning | Example |
|---|---|---|
| `configs` | The SbatchMan configs file to load, relative to the jobs file. | `configs: configs.leonardo.yaml` |
| `variables` | Values SbatchMan sweeps: one job per value. | `nodes: [2, 4, 8]` |
| `jobs[].config` | The config of the configs file to submit with. | `crab_run_{nodes}` |
| `jobs[].tag` | The job name and its result folder. | `a2a-smoke-{nodes}` |
| `jobs[].preprocess` | A shell script that runs first and writes `config.json`. | `cat > "$SBATCHMAN_JOB_DIR/config.json" <<'JSON'` |
| `jobs[].command` | The line that runs the experiment. | `crab worker --workdir "$SBATCHMAN_JOB_DIR"` |

SbatchMan replaces `{var}` in `tag`, `preprocess` and `command`. It does not replace `{EXP_DIR}`: write the shell variable `$SBATCHMAN_JOB_DIR` for the job folder.

`variables` can also sit under a job (`jobs[].variables`). A job's own name replaces the shared values of the same name, whole; the other shared names still apply. SbatchMan sweeps only the variables a job references as `{name}` and ignores the rest. In the dashboard, shared variables are edited once, under **Jobs file settings**. A group's **Variables** section lists them first, read only and marked `shared`, then the group's own variables. **Replace for this group** shows on a shared row when you hover it or focus it with the keyboard: it copies the variable into the group's own list, and the shared row is then struck through and marked `replaced here`. Removing that copy brings the shared one back. Hover a variable to see whether the group uses it (`used` or `not used here`). `not used here` is only a hint: it never blocks writing.

Write the heredoc marker quoted (`<<'JSON'`) so the shell leaves the JSON as it is. The QE examples leave it unquoted, so the shell expands `$CRAB_ROOT` inside the JSON.

SbatchMan skips a job whose cluster, config and tag match an earlier job, archived and failed ones included. To run it again, change the `tag` and the `"name"` in the JSON together, or pass `--force`.

## The `crab worker` launcher

A job's command line is:

```bash
crab worker --workdir "$SBATCHMAN_JOB_DIR"
```

The worker reads `config.json` in that folder: the [CRAB config](../reference/configuration.md) that `preprocess` wrote. This is the shape of the examples:

```json
{
  "schema_version": 2,
  "global_options": {"numnodes": "{nodes}", "ppn": "4", "name": "a2a-smoke-{nodes}"},
  "experiments": {
    "run": {
      "apps": {
        "0": {"path": "blink/alltoall/alltoall_b.py", "args": "-msgsize 1048576 -iter 100",
              "collect": true, "start": "0", "end": ""}
      }
    }
  }
}
```

- The config's `nodes` is the Slurm allocation, and it must cover `numnodes`. `ppn` sets the ranks per node: [Ranks per node](../reference/configuration.md#ranks-per-node-ppn) gives the rule.
- The examples set `"name"` equal to the `tag`. The dashboard does the same when you leave `name` empty.
- One job can hold several experiments. CRAB runs them one after another, in sorted name order, on the same nodes. The job's `time` must cover all of them. A failed experiment does not stop the next ones, and the job ends failed.
- With no `execution.json` in the folder and no `CRAB_PRESET` in the environment, the worker uses Slurm with `srun` and no extra flags. It logs `Execution settings from defaults (Slurm with srun; no execution.json, no CRAB_PRESET)`.

Check the config before you launch. Copy the JSON into a file and run:

```bash
crab validate config.json
```

### The job environment

The worker inherits the environment SbatchMan builds from the configs file. Each config needs these `env` entries:

| Entry | Meaning |
|---|---|
| `PATH=<CRAB_DIR>/.venv/bin:$PATH` | Puts `crab` on the job's path. |
| `CRAB_ROOT=<CRAB_DIR>` | The CRAB install the worker uses. |
| `CRAB_PATH_WRAPPERS=<CRAB_DIR>/wrappers` | Where the worker resolves wrapper paths such as `blink/alltoall/alltoall_b.py`. |
| `CRAB_SYSTEM=<system>` | A label recorded with the results. |

Each config's `modules` must put an `mpirun` on `PATH`: the worker looks for `mpirun` in the job environment before any app starts, to detect the MPI. Set `modules` in each config, not in `default_conf`: SbatchMan appends a config's list to the one in `default_conf`, so a shared list mixes MPI stacks. [ADR-045](../dev/dashboard/decisions/adr-045-sbatchman-line-configs-own-the-environment.md) has the reasoning.

## Receipts and wrapper attributes

Every app in the config needs a binary. CRAB looks in this order: the app's `binary` key, the wrapper's receipt, then the wrapper's `executable` on `PATH` in the job ([Finding the binary](../extending/wrappers.md#finding-the-binary)).

Register an installed program once, with `crab receipts set <benchmark_id> --binary <path>`. The receipt also holds the `pre_run` commands, such as `module load` lines, that run before each launch. [From recipe to receipt](../extending/receipts.md) has the fields.

Any key of an app entry besides `path`, `args`, `collect`, `start`, `end` and `partition` becomes an attribute of the wrapper ([Custom configuration keys](../extending/wrappers.md#custom-configuration-keys)). The Quantum ESPRESSO examples use two:

```json
"input_file": "$CRAB_ROOT/examples/sbatchman/qe/si-scf.in",
"pseudo_dir": "$CRAB_ROOT/examples/sbatchman/qe"
```

The worker also writes `crab_run.json` next to `config.json`. It records the CRAB version and commit, and the wrapper files with their hashes.

## Apps built with different module stacks

When apps with different module stacks share one job, the second app's `pre_run` hook runs in an environment that holds the first app's modules. `OPAL_PREFIX` and `HPCX_MPI_HOME` of the HPC-X module stay set, and Blink's Open MPI loads HPC-X's plugins.

Start the receipt's `pre_run` list with `module purge`. For Blink, in `local/receipts/blink.json`:

```json
"pre_run": ["module purge", "module load gcc openmpi"]
```

Without it, the app's `bindings_app_<n>.log` shows `symbol lookup error` and the app exits with code 127.

## CPU pinning

Set Slurm's own input variable in the `env` list of the configs file. The example configs file sets it already:

```yaml
env:
  - "SLURM_CPU_BIND=verbose,socket"
```

Every `srun` the worker starts binds as if `--cpu-bind=verbose,socket` had been given. CRAB runs `srun --export=ALL`, which passes the job's environment on. Change the value, for example to `cores`: `man srun` lists them.

A `bind` or `cpus` key in an app is not supported here: the worker has no node topology. The `CRAB_*` launch variables of older versions (`CRAB_WL_MANAGER`, `CRAB_SCHEDULER`, `CRAB_MPIRUN`, `CRAB_PINNING_FLAGS` and others) are no longer read.

## CRAB's examples

`examples/sbatchman/` holds CRAB's own jobs files for the Blink and Quantum ESPRESSO suites on Leonardo. Each noise job runs six experiments in one allocation (`r1_baseline`, `r1_noise`, up to `r3_noise`), so baseline and noise share the nodes. The [README](https://github.com/HLC-Lab/CRAB/blob/sbatchman/examples/sbatchman/README.md) explains each file.

| File | What it shows |
|---|---|
| `configs.leonardo.yaml` | A configs file: the allocation, the CRAB env block, `crab_run_{nodes}` (CPU) and `crab_qe_{nodes}` (4 GPUs per node). |
| `smoke.yaml` | One all-to-all alone on 2 nodes: the smallest job that exercises the worker. |
| `blink-noise.yaml` | A co-run: an all-to-all against incast noise on 4 nodes, baseline and noise in one job. |
| `a2a-vs-incast.yaml` | A sweep: `nodes` times `msgsize`, 12 jobs of an all-to-all against incast noise. |
| `a2a-vs-a2a.yaml` | The same sweep with all-to-all noise. |
| `qe-alone.yaml` | `pw.x` alone on 2 nodes: app attributes (`input_file`, `pseudo_dir`) and an unquoted heredoc. |
| `qe-noise.yaml` | `pw.x` as the victim against incast on 2 other nodes, in one allocation. |
| `qe/` | The input and pseudopotential the two QE files read through `$CRAB_ROOT`. |

The QE module on Leonardo is a CUDA build, so `qe-alone.yaml` and `qe-noise.yaml` use the GPU config. On a CPU config, `pw.x` aborts with `error in Message Passing (mp) module, error code 9100`.

## Results

Each job writes to `<project>/SbatchMan/experiments/<cluster>/<config>/<tag>/<timestamp>/`. In it, `config.json` and `crab_run.json` sit next to one folder per experiment, with a `data_app_<index>.csv` for each app that has `"collect": true`.

Copy the project's `SbatchMan/` folder to your laptop and run `sbatchman visualize` there ([ADR-046](../dev/dashboard/decisions/adr-046-results-through-sbatchman-visualize.md)). The umbrella docs have the `parser.py` and `plots.json` it needs, and the steps.

## The dashboard

The dashboard works on your clone of the umbrella, on this laptop. It does not connect to a cluster. It writes
the jobs file and the configs template, and its **Sync now** button runs `sbatchman sync` for you
([Sync now](#sync-now)). It never launches anything: you run `sbatchman launch` on the cluster yourself. Its top bar has
**SbatchMan** (the jobs file editor), **Configs** (the configs template) and **Wrappers** ([the wrappers of this
laptop](dashboard-wrappers.md)), and, on the right, **Sync now**.

### Start it

Open a shell in the umbrella clone and load its environment, then start the dashboard:

```bash
source env.sh
crab web
```

`source env.sh` exports `CRAB_UMBRELLA_ROOT`, the folder of the clone. `crab web` looks for the umbrella
in this order, and the first folder that is an umbrella wins:

1. `CRAB_UMBRELLA_ROOT`. When it is set, only this folder is tried.
2. The parent of the first folder in `CRAB_PATH_WRAPPERS`.
3. The parent of the CRAB folder.

A folder is an umbrella when it has a `benchmarks/` folder and a configs template under `configs/`: `configs/clusters.yaml`,
else the only `*.yaml` file there. When no folder qualifies, the SbatchMan and Configs pages say `This is not an umbrella folder.
Start crab web from the umbrella folder after source env.sh.` and their buttons stay disabled. The Wrappers page still works.
[The web dashboard](dashboard.md#start-it) lists the flags of `crab web`.

### Write a jobs file

The SbatchMan page builds a jobs file ([Jobs file keys](#jobs-file-keys)) and saves it into the clone. The list on the left has **Jobs file
settings** and the job groups; **+** adds a group. A group has three sections: **Group** (the tag, the SbatchMan config, the node count and the
processes per node), **Variables** and **Experiment**. The experiment's name and description sit under **Advanced**. A YAML preview shows the file
as it will be written, with the job count. The bar at the top has:

| Control | What it does |
|---|---|
| **+ New** | Starts an empty jobs file. When you have unsaved changes it asks before discarding them. |
| **Open…** | Lists the clone's `benchmarks/<folder>/*.yaml` files by folder, with a search box. Click one to load it into the editor. |
| **Jobs file name** | The name of the file. It becomes the file name: lower case, runs of other characters turned into `-`, plus `.yaml`. The default is `jobs`. |
| **Benchmark folder** | At the right end of the bar, a field between `benchmarks/` and `/`. It names the folder under `benchmarks/` that gets the file. |
| **Save jobs file** | Writes the file into that folder. |

- The existing folders are suggested in the **Benchmark folder** field. When it is empty, the file goes into the first folder of the list
  (alphabetical order), and the grey text in the field is that folder. A new name creates the folder. Hover `benchmarks/` to see the full path
  on this laptop.
- **Save jobs file** writes `<umbrella>/benchmarks/<folder>/<name>.yaml`.
  Saving the file you opened, or the one you saved a moment ago, replaces it without a question. A name that another file already has asks
  `This file already exists in the umbrella.` with a **Replace** button.
- While the jobs file has problems, **Save jobs file** is disabled and a `N problems` link next to it lists them.
- The file starts with `configs: ../../configs/clusters.yaml`, the template itself, as seen from the benchmark folder. That file
  loads `../.local/site.yaml` with `include_variables`: `install.sh` writes the account and the CRAB folder there, and SbatchMan fills
  the `{account}` and `{crab_dir}` placeholders. An older umbrella with a single template such as `leonardo.yaml` gets
  `../../configs/<template name>`. The **Configs file** field in the Jobs file settings overrides it.
- The **SbatchMan config** field suggests the config names of every cluster block of the template. It accepts any name. **Edit configs**, under
  the group's fields, opens that config on the [Configs page](#edit-the-configs). Your jobs file stays as it is when you come back.

The dashboard only writes inside the clone's `benchmarks/`, `configs/` and `site/` folders. A folder name that is not one plain name, or a
path that leads out of the clone through a symbolic link, is refused.

After a save the bar shows a **Saved** block: `Saved <path>` (the path inside the clone), the **Sync now** button, and the next steps, one
command per line. A line starts with where to run it, then the command, then a copy icon:

1. `laptop` `sbatchman sync`. The **Sync now** button next to the path runs it for you.
2. `cluster, once` `./install.sh`. This line shows only when the save created a new folder, so SbatchMan knows the folder.
3. `cluster` `cd benchmarks/<folder> && sbatchman launch -f <file> --dry-run`. `--dry-run` lists the jobs without submitting them.
4. `sbatchman launch -f <file>`, the same command without `--dry-run`.

Run the cluster commands in the umbrella folder. Click a copy icon to copy the command: the icon shows a check and `Copied` for two seconds.
When the browser blocks the clipboard, the command is selected instead and the icon says `Select and copy`, so you can press Ctrl+C. The next
change to the jobs file, its name or its folder clears the block, because it no longer describes what is in the clone.

#### Sync now

**Sync now** pushes the umbrella clone to your clusters. It appears in three places: the top bar, the **Saved** block of the SbatchMan page,
and the **Saved** line of the Configs page. All three share one state, so they show the same progress and the same result.

- It runs `sbatchman sync --backend rsync --clusters <cluster> --aliases <alias>` in the umbrella folder, once for each sync block of
  this umbrella in SbatchMan's `remotes-config.toml`. A block belongs to this umbrella when its `local` folder is the clone.
- It has no terminal and cannot ask for a password or a passphrase. The cluster must be reachable through the ssh agent: run `ssh-add` first
  if your key has a passphrase. Without the agent the sync fails at once, with the reason in the output.
- It stops after 300 seconds. Only one sync runs at a time, also across browser tabs. When you stop `crab web`, a sync in progress is stopped
  with it.
- SbatchMan exits with code 0 even when a cluster failed, so the result comes from its `✓ <alias> done` and `✗ <alias> failed` lines. The
  result reads `Synced (4.2 s)`, or `<alias> failed: <reason>` for each block that failed. **Output** shows the last lines SbatchMan printed.
  A save clears the last result, because it no longer describes what is in the clone.

The button is disabled, with the reason as its tooltip and next to it, when:

- SbatchMan or `rsync` is not installed in the environment of `crab web`.
- `remotes-config.toml` does not exist, has no sync block, or has none for this folder. `install.sh --role laptop --sync-cluster NAME
  --sync-remote PATH` creates the block.
- A block for this umbrella has the same cluster name and alias as a block for another folder that exists. SbatchMan would push both, so the
  dashboard refuses. Run `install.sh` again with `--replace-sync`, or remove the other block.
- A sync is already running.

The button only syncs: `sbatchman launch` stays a command you run on the cluster
([ADR-049](../dev/dashboard/decisions/adr-049-dashboard-runs-sbatchman-sync.md)).

#### Open a jobs file

**Open…** loads only a file the editor can write back without losing anything: keys `configs`, `variables` and `jobs`, where each job has a
`config`, a `tag`, optional `variables`, a `preprocess` script that writes `config.json`, the `crab worker` command and one experiment.
Any other file is listed greyed out with the reason, for example `Cannot open: ... has no preprocess script`, and is never loaded in part.
Edit such a file by hand.

#### Jobs file settings

**Jobs file settings**, the first entry of the left list, holds the **Configs file** override, the **Shared variables**, and two **Run files** checkboxes, both checked by default, that are
saved with the jobs file. Unchecking **Keep run files** writes `retain_files: false` into the `global_options` of every group, so a successful
run's `run_<n>/` folder is deleted. Unchecking **Save app output** writes `save_app_output: false` there, so the apps' stdout and stderr are not
saved under `logs/run_<n>/`. A checked box writes nothing: a value a group sets itself, in its config or in an experiment's local options, stands.
See [`retain_files` and `save_app_output`](../reference/configuration.md#global_options). Some applications write hundreds of megabytes per run, so
check the size of one run before launching a large job.

A group whose config uses a shell variable such as `$CRAB_ROOT` (in a [wrapper attribute](#receipts-and-wrapper-attributes), say) gets an unquoted
`<<JSON` heredoc, so the shell expands it, as in `qe-alone.yaml`. Such a group must not contain a backtick, a backslash or `$(`: the preview lists
it as a problem. Every other group keeps the quoted `<<'JSON'` form.

#### Pick a wrapper

An app's **Choose wrapper…** lists the wrappers of this laptop, the same list as the [Wrappers page](#the-wrappers-page): `sbatchman sync` ships these wrappers to the
cluster. A wrapper that is not registered on this machine is hidden until you untick **Registered only**, and has **Register binary** next to it.
An app row says `Not registered on this machine` only for the wrapper it uses, and the Wrappers page warns only about the wrappers the open jobs file
uses. A path that is in no list can be typed into the search box. On a fresh laptop, where no wrapper is registered yet, the picker
lists every wrapper whatever **Registered only** says, and notes `No wrapper is registered on this laptop yet: showing all.`

### Edit the configs

The **Configs** page edits the umbrella's configs template, with one tab for each cluster block. The top row has **Save configs**, **Discard**,
a status (`Unsaved changes`, or the number of problems to fix before saving) and, at the right end, the path of the file. **Discard** drops your
unsaved edits.

- Under the tabs, one muted line shows what every config of the selected block shares (`key=value`, read only) and the **Node counts** field.
  **Node counts** is `variables.nodes`: the values `{nodes}` takes in config names, comma separated, for every cluster. A config name with `{nodes}`
  needs it.
- Each config has a form: `Name`, `Nodes`, `GPUs`, `Time` (`[D-]HH:MM:SS`), `Exclusive`, `Modules` and `Environment` (one entry per line,
  `NAME=value` for the environment), and `Partition` and `QoS` when the block uses them. Some labels show a hint when you hover them. **+ Add config** adds
  one. **Remove** deletes one: it shows when you hover the config or focus it with the keyboard. A value that holds a site placeholder
  (`{account}`, `{crab_dir}`) is shown read only: `install.sh` writes it into `.local/site.yaml`. An ⓘ mark next to the config's name says
  which fields are locked and which keys the form leaves to the file.
- A config can set only the keys SbatchMan itself defines for the scheduler. When SbatchMan cannot be imported in the environment
  of `crab web`, the page says the keys are not checked.
- **Save configs** writes the template back. Comments, order and quoting stay as they were, and only the fields listed here change. When the file changed on disk
  since the page loaded it, the save is refused and says to reload the tab and make the edit again.
- **+ Add cluster** asks for a name, a partition and a QoS. It appends a block with the CRAB `env` entries, the `{account}` and `{crab_dir}`
  placeholders, the partition and QoS you gave and no configs yet, and creates `site/<name>.env` with the partition and the QoS. An existing
  block, or an existing `site/<name>.env`, is refused and nothing is written. The template is created when the umbrella has none.

A new config shows up in the SbatchMan page's config suggestions right after the save. The page then says `Saved <path>. Not on the
cluster yet:` with a **Sync now** button and the next steps: `sbatchman sync` on this laptop, then `./install.sh` on the cluster, which
writes `.local/site.yaml` there.

### The Wrappers page

This laptop is the only target here, so the **Wrappers** page has no tabs and no target select. From the top:

- One status line: the short commit and the subject of this laptop's crab-wrappers clone, how it compares with GitHub (`up to date`,
  `3 commits behind`, `not cloned yet`), a **Pull** button (**Clone** when there is no clone yet) when that makes sense, when GitHub was last asked
  with a **Check again** link, and **New wrapper**. The result of a pull shows under the line.
- What needs a look, and nothing when all is fine: a red `Cannot load:` row for each wrapper that does not import, and one box for the wrappers
  the open jobs file uses and that are not registered, with **Import binary** when the wrapper has a benchmark id. An unregistered wrapper that the
  jobs file does not use is normal and not listed there.
- The library: **Registered only** on top of the tree of wrappers, and the summary of the selected wrapper at its right.

[Wrappers in the web dashboard](dashboard-wrappers.md) explains the tree, the summary, **Test** and the editing of a local wrapper; its
**Status** and **Library** tabs and **Showing** select belong to the full dashboard.

## Troubleshooting

Start with the job's `stderr.log` and `stdout.log`, in its job folder.

| Symptom | Cause | Fix |
|---|---|---|
| `crab: command not found` | The job's `PATH` lacks the CRAB environment. | Add `PATH=<CRAB_DIR>/.venv/bin:$PATH` to `env` in the configs file, then relaunch with `--force`. |
| `wrapper <path> not found on the wrapper search path (<folders>)` | `CRAB_PATH_WRAPPERS` is not set in the job. | Add it to `env` in the configs file. [Wrapper not found](troubleshooting.md#wrapper-not-found-on-the-wrapper-search-path) explains the message. |
| `No binary for ... Tried: ...` | No `binary` key, receipt or `PATH` entry gives the program. | Register it with `crab receipts set`, or add its module to `modules` in the configs file. |
| `PARSE FAILED  app <n>: ...` | The wrapper could not read the application's output. | Compare the output with the wrapper's samples, then fix the wrapper and check it with `crab parse`. |
| `This config has schema_version <n>, but this CRAB reads up to <m>` | The config came from a newer dashboard than the CRAB on the cluster. | Update CRAB on the cluster. |
| `Worker fatal error: [Errno 2] No such file or directory: 'config.json'` | `$SBATCHMAN_JOB_DIR` is empty, or `preprocess` did not write `config.json` there. | Write `$SBATCHMAN_JOB_DIR/config.json` in `preprocess`, as in [Jobs file keys](#jobs-file-keys). |
| `worker environment: CRAB_... is no longer read; use ...` | The configs file exports an old `CRAB_*` launch variable. | Remove that entry from `env`, and pin with [`SLURM_CPU_BIND`](#cpu-pinning). |
| ``worker: experiment '<name>', app <n>: `bind` ...`` | An app has a `bind` or `cpus` key. | Remove the key from the config. |
| `Cannot find 'mpirun' to detect its MPI` | The config's `modules` put no `mpirun` on `PATH`. | Add the MPI module to that config's `modules`, then relaunch with `--force`. |
| `symbol lookup error` in `bindings_app_<n>.log`, exit code 127 | One app's module variables leaked into another's. | Start the receipt's `pre_run` with `module purge`: [Apps built with different module stacks](#apps-built-with-different-module-stacks). |
