# CLI commands

CRAB installs a single console script, `crab`. Activate the virtual
environment first (`source .venv/bin/activate`); shell tab-completion is registered during install.

The sections follow the order of `crab --help`. Every command takes `-h` and `--help`. `crab --version` prints `crab <version>` and exits; it needs no command. On the `sbatchman` line the
version ends in `+sbatchman`. The `--json`
answers carry a `schema` field, the version of the `--json` contract, which is `2`. The [web
dashboard](../using/dashboard.md) reads these answers on each cluster.

## `crab setup`

Launches the interactive setup wizard to obtain/build benchmarks and write their
[receipts](../extending/receipts.md).

```bash
crab setup
```

No arguments. See [Installation: benchmark setup](../using/installation.md#set-up-benchmarks-crab-setup).

## `crab run`

Runs an experiment: prepares the output directory and submits the job, to Slurm or to the local
scheduler, as the preset says.

```bash
crab run [-p PRESET] [--log-level LEVEL] [--json] [--only KEYS] [--idle-wait MIN] <config.json>
```

| Argument | Description | Default |
|----------|-------------|---------|
| `config.json` | Path to the [experiment config](configuration.md). Required. Tab-completes `.json` files. | none |
| `-p`, `--preset` | Preset name from the shared presets (crab-wrappers) or your own [override files](../using/presets.md#your-overrides). Tab-completes known presets. A preset that still holds an unset `<YOUR_...>` mark is refused with the override to write. See [resolution order](../using/presets.md#selecting-your-preset). | the `CRAB_PRESET` environment variable; with neither, `crab run` stops with an error |
| `--log-level` | `DEBUG`, `INFO`, `WARNING`, `ERROR` or `CRITICAL`. Any other value counts as `INFO`. | `INFO` |
| `--json` | Print the submit result as JSON on stdout: `job_id`, `data_dir` and `system`. Logs go to stderr. | off |
| `--only` | Comma-separated experiment keys of the config to run. The other experiments are skipped. A key the config does not have is an error. | the whole config |
| `--idle-wait` | Minutes to wait for the nodes picked by a job-level `layout` with switch labels or `within` to be idle before submitting. `0` submits at once. Only Slurm layouts with switch labels or `within` wait; a layout with neither submits at once. When the wait runs out, CRAB submits on the nodes that free first; a job still `PENDING` two minutes after submit is cancelled and picked again within the same wait. | the layout's `idle_wait` (60 minutes when the layout uses switch labels or `within`, 0 otherwise) |

```bash
crab run examples/local/sequential_barrier.json -p local
crab run examples/local/sequential_barrier.json -p local --only 01_sequential_barrier_chain --json
```

Before it submits, `crab run` checks that every app's wrapper `path` names a file on the wrapper
search path (the preset's `CRAB_PATH_WRAPPERS` included), with the same messages as
[`crab validate`](#crab-validate). With `--only`, only the chosen experiments are checked.

See [Running an experiment](../using/running.md).

## `crab validate`

Runs the checks `crab run` makes before it submits, without submitting: the config's
`schema_version` and the engine's config checks (option values, `layout`, `ppn`, launcher,
wrapper paths). With `-p`, the config is also checked against what that preset can run (the
scheduler, the launcher and the number of hosts), and under a Slurm preset a `layout` with switch
labels reports the nodes it would pick, or why it cannot meet them. A pick that is not met (or
unavailable) is an error when the layout is `strict` (the default), with the sentence `crab run`
refuses with, so `validate -p` predicts `run`; with `strict: false` it stays a warning.

```bash
crab validate [-p PRESET] [--json] <config.json>
```

| Argument | Description | Default |
|----------|-------------|---------|
| `config.json` | Path to the [experiment config](configuration.md). Required. | none |
| `-p`, `--preset` | Also check the config against this preset. A preset with an unset `<YOUR_...>` mark is refused, as in `crab run`. | none: config-only checks |
| `--json` | Print `{"ok": bool, "errors": [...], "warnings": [...], "layout_pick": {...} or null}` on stdout instead of text. The exit status is the same. | off |

`layout_pick` is the node pick a Slurm `layout` with switch labels or `within` would make, as data, and `null`
when no pick ran (no `-p`, a non-Slurm preset, a layout without switch labels or `within`, or errors). Its
`groups` list holds, in layout order, one `{"name", "hosts", "count", "leaves", "above"}` object per
group: `hosts` is one compressed hostlist such as `node[001-004]`, `leaves` the distinct leaf
switches (`leaf-a1`) and `above` the distinct switches one level higher (`cell-a`), in host order.
`met` says whether the layout was met and `reasons` why not; check it first (with `strict` true, a
false `met` also makes `ok` false and puts the refusal sentence in `errors`). When `met` is false,
`groups` holds the best placement found (possibly partial or empty, not what would run) and
`all_idle` is false. `unavailable` is set when `sinfo` could not be read, and then every group is
empty. A cluster that hides node details from users (Slurm `PrivateData=nodes`, where `sinfo` fails
with `Access/permission denied`) gets `met` false and an `unavailable` that says so: CRAB cannot pick
nodes before the run there. `facts` is where the switches came from: `"slurm"` (`scontrol show topology`), `"preset"`
(the preset's `switches` map) or `null`. With preset facts, `leaves` holds the map's label and
`above` is empty. `all_idle`, `busy` (host to Slurm state) and `expected_start` say whether the job
would start at once or wait for busy nodes. `expected_start` is ISO 8601 with the cluster's UTC
offset, such as `2026-01-01T10:00:00+01:00`.

Every app's wrapper `path` must name a file on this machine's wrapper search path. Otherwise the
check is an error, and for a Blink wrapper renamed in 1.0 it names the new path. A
`CRAB_PATH_WRAPPERS` set in the preset's `env` is honored, but only when you pass `-p`. See
[the troubleshooting entry](../using/troubleshooting.md#wrapper-path-not-found-on-the-wrapper-search-path).

The output is `ok: <file>` followed by one line per warning, with exit status 0. When a check fails,
the message goes to stderr and the exit status is 1. A missing file, a file that is not JSON and an
unknown preset are one-line errors too.

```bash
crab validate examples/local/sequential_barrier.json
crab validate -p local examples/local/sequential_barrier.json --json
```

The web dashboard runs the same config-only checks (no preset) when it saves a config. Their errors
and warnings join the save's warnings, and a save is never rejected.

## `crab web`

Starts the web dashboard on this machine and opens it in the browser. It needs the `web` extra;
when the extra is missing, `crab web` offers to install it and waits for a `y`.

```bash
crab web [--host HOST] [--port PORT] [--no-browser] [-v]
```

| Flag | Meaning | Default |
|------|---------|---------|
| `--host` | Address to bind. | `127.0.0.1` |
| `--port` | Port to bind. | `8899`; the `CRAB_WEB_PORT` environment variable sets the default |
| `--no-browser` | Do not open a browser on start. | opens one |
| `-v`, `--verbose` | Log startup and every request. | warnings and errors only |

```bash
crab web
crab web --port 8899 --no-browser
```

See [The web dashboard](../using/dashboard.md#start-it) for the session token, the cluster
connections and what the dashboard does.

## `crab export`

Generates a self-contained HTML dashboard from a results directory. The CSV data is embedded
into the file, so the result can be emailed, committed to a repo, or opened directly anywhere
without any server or import step.

```bash
crab export [-o OUTPUT] <data_dir>
```

| Argument | Description | Default |
|----------|-------------|---------|
| `data_dir` | Path to a results directory containing experiment CSVs. CRAB scans both flat (`<dir>/*.csv`) and nested (`<dir>/<exp>/data_app_*.csv`) layouts. Required. | none |
| `-o`, `--output` | Output HTML path. | `crab_export.html` in the current directory |

Example:

```bash
crab export data/leonardo/interference_2026-06-09_14-30-05-123456/ -o results.html
```

The exported file is a self-contained snapshot built from the dashboard template bundled in the
package (`src/crab/crab_dashboard.html`) with the data pre-loaded and the "drop folder" UI hidden.
Do not commit the output file to version control. See [Share results with `crab
export`](../using/results.md#share-results-with-crab-export) for what the file holds and when to
use it instead of the dashboard.

## `crab info`

Shows the installed version, the CRAB home, the install layout, where presets are read from and
the presets CRAB can use.

```bash
crab info [--json]
```

| Flag | Meaning | Default |
|------|---------|---------|
| `--json` | Print JSON instead of text. | off |

The text has the version and contract schema, `root:`, `layout:`, `overrides:` (the folder of your
[override files](../using/presets.md#your-overrides)) and one line per preset, with `(needs setup:
...)` after the ones that still hold an unset mark. When none of the shared presets folders
exists it adds a line that says so and to run `crab update`, and when the presets cannot be loaded
it adds a `presets error:` line with the reason.

With `--json` the answer carries `schema`, `crab_version`, `crab_line`, `crab_root`, `layout`,
`presets`, `presets_sources` and `presets_overrides`, and `presets_error` in one case. `layout` is
`"checkout"` when CRAB runs from a git checkout and `"installed"` for a pip or pipx install.
`crab_version` is the plain version number; `crab_line` is the release line (`"sbatchman"`), empty
on the product line. The first line of the text shows both, as `crab --version` does.

| Key | Meaning |
|-----|---------|
| `presets` | One entry per preset, sorted by name. Each has `name`, `description`, `needs` and `notes`, plus `scheduler` (`"slurm"` or `"local"`), `launcher` and `hosts` (the host names; an empty list under Slurm). |
| `presets[].needs` | The values still unset, as labels: an `env` key, an option name such as `--account`, or `launchers.<kind>.command`. Always present, empty when nothing is unset. A preset with `needs` is listed anyway: `crab run` is what refuses it. |
| `presets[].notes` | The preset's `notes` (strings). Always present, empty when it has none. |
| `presets[].error` | Present when the preset does not parse. The entry keeps `name`, `description`, `needs` and `notes`, and has this message in place of `scheduler`, `launcher` and `hosts`. |
| `presets_sources` | The shared presets folders CRAB searched, in order, as `{"path", "exists"}`. Always present, also when none exists, so a missing crab-wrappers clone shows. |
| `presets_overrides` | The folder of your override files. Always present, whether or not it exists yet. |
| `presets_error` | Present only when the preset files cannot be loaded at all (an unreadable file, an old override file, a duplicate name). It holds the message, and `presets` is then an empty list. |

```bash
crab info
crab info --json
```

## `crab doctor`

Checks this installation and says how to fix what is wrong. It only reads: it writes nothing,
starts no job, needs no network and clones nothing.

```bash
crab doctor [--json]
```

| Flag | Meaning | Default |
|------|---------|---------|
| `--json` | Print JSON instead of text. | off |

It prints one line per check, `OK`, `WARN` or `FAIL`, with a sentence. A `WARN` or `FAIL` line is
followed by a `fix:` line. The last line counts the failed checks and the warnings.

| Check | What it looks at | `WARN` | `FAIL` |
|-------|------------------|--------|--------|
| `python` | The Python version and whether it runs in a virtual environment. | A git checkout that runs outside a virtual environment. | Python older than 3.10. |
| `packages` | The packages CRAB always needs, and their minimum versions. | CRAB has no package information, so they cannot be listed. | A package is missing or too old. |
| `install` | The installed package version against the version of the code. | In a git checkout, the list of packages CRAB needs changed since the install; in a pip install, the versions differ. Also when CRAB is not installed at all. | |
| `paths` | Every `CRAB_*` folder variable. | | A variable holds a relative path. |
| `wrappers` | The wrappers on the [wrappers search path](#crab-wrappers). | Some wrappers cannot be loaded (up to three are named). | No wrapper is found. |
| `presets` | The shared presets and your override files. | A preset has an error. | The presets cannot be loaded (also a single-file override from before 1.2), or there is none. |
| `receipts` | The [receipts](../extending/receipts.md) and the programs they point to. | A program is not there, or no benchmark is set up yet. | A receipt cannot be read. |
| `scheduler` | `sbatch` and `sinfo` on `PATH`. | One is missing: only local presets can run on this machine. | |
| `web` | The packages of the web dashboard. | One is missing: `crab web` offers to install them. | |

A preset that still holds an unset `<YOUR_...>` mark is not a warning: the `presets` line says how
many need your values. A bare command name in a receipt is looked up on `PATH`; when the receipt
loads modules first and the name is not on `PATH`, it can only be checked in a job, and the line
says so. A check that cannot run is a `FAIL` line that starts with `could not run:`.

Run it where your jobs start (on a cluster, the login node). Unlike the other commands, it also
runs when a `CRAB_*` variable holds a relative path, and reports it.

Exit codes: 0 when no check fails (warnings are allowed), 1 when at least one fails.

With `--json` the answer carries `schema`, `ok` (`false` when a check failed) and `checks`, in the
order of the table. Each check has `id`, `status` (`"ok"`, `"warn"` or `"fail"`), `summary` and
`fix` (`null` when the status is `"ok"`).

A git checkout on a machine without Slurm, where no benchmark is set up yet:

```text
OK    python: Python 3.13.5 in a virtual environment (/home/you/CRAB/.venv)
OK    packages: 7 required packages are installed
OK    install: CRAB 1.8.0
OK    paths: folder settings are valid, CRAB keeps its files in /home/you/CRAB
OK    wrappers: 84 wrappers in /home/you/CRAB/wrappers
OK    presets: 10 presets can be read, 4 need your values before you can run with them
WARN  receipts: no benchmark is set up yet
      fix: run `crab setup`, or `crab receipts set <id> --binary <path>`
WARN  scheduler: sbatch and sinfo not found, so Slurm presets cannot run here; local presets still work
      fix: on a Slurm cluster, run this on a login node; without Slurm there is nothing to fix
OK    web: the web dashboard's packages are installed
crab doctor: 2 warnings
```

## `crab list-benchmarks`

Lists the installed benchmarks and the wrappers CRAB can find.

```bash
crab list-benchmarks [--json]
```

| Flag | Meaning | Default |
|------|---------|---------|
| `--json` | Print JSON instead of text. | off |

An installed benchmark is one with a [receipt](../extending/receipts.md), read from
`config/environments/` and then `local/receipts/`; a local receipt wins over an older one with the
same id. The wrappers are the `.py` files on the wrappers search path, and the first file with a
given path wins. A wrapper that cannot be loaded is still listed, marked `(unloadable)` in the text.

With `--json` the answer has two lists:

| Field | Meaning |
|-------|---------|
| `benchmarks` | One entry per receipt, sorted by id: `id`, `type`, `target_arch`, `binary_path`, `launcher_override` and `hooks`. |
| `wrappers` | One entry per wrapper: `file`, `relpath`, `path`, `group`, `loadable`, `benchmark_id`, `bench_name` and `metadata` (a list of `name`, `unit` and `conv` for each declared metric). A wrapper that failed to load has `loadable: false` and an `error`. |

```bash
crab list-benchmarks
crab list-benchmarks --json
```

For a fuller description of one wrapper, use [`crab wrappers show`](#crab-wrappers).

## `crab nodes`

Shows what the cluster, or a preset, offers.

```bash
crab nodes [-p PRESET] [--json]
```

| Flag | Meaning | Default |
|------|---------|---------|
| `-p`, `--preset` | Show this preset's nodes (for a local preset, its hosts). A preset with an unset `<YOUR_...>` mark is refused, as in `crab run`. | none: ask Slurm |
| `--json` | Print JSON instead of text. | off |

- Without `-p`, or with a Slurm preset, CRAB runs `sinfo` and lists the partitions and the node
  names. When `sinfo` is missing or fails, the answer is `available: false` with a `note`. With a
  Slurm preset the JSON also has `scheduler: "slurm"`.
- With a local preset it never runs `sinfo`. It lists the preset's hosts and their core counts
  (`?` for a bare `localhost`, which has none). In JSON these are `hosts`, a list of `{name, cores}`
  with `cores` `null` for such a host, and `nodes`, their names; `scheduler` is `"local"`.
- A preset that does not exist or does not parse is an error: the command exits 1, and `--json`
  gives `{"schema": 2, "error": "..."}`.

```bash
crab nodes
crab nodes -p local --json
```

## `crab fabric`

Shows the cluster's switch tree, its node hardware, and (with `--state`) the state of every node,
or (with `--node`) one node in detail. With `--pulse` it shows the machine's load and each partition's
size, and with `--forecast` where and when a job shape would start. The dashboard draws it as the
[cluster map](../using/fabric.md).

```bash
crab fabric [-p PRESET] [--state | --node HOST | --pulse | --forecast [SHAPE]] [--json]
```

| Flag | Meaning | Default |
|------|---------|---------|
| `-p`, `--preset` | Read this preset's fabric. A Slurm preset still asks Slurm, and adds its [`fabric_levels`](presets.md#fabric_levels) names and its [`switches`](presets.md#switches) map. A local preset never runs a Slurm command: its hosts are the fabric. A preset with an unset `<YOUR_...>` mark is refused, as in `crab run`. | none: ask Slurm, with no level names and no map |
| `--state` | Print only the node states, from one `sinfo` call, instead of the fabric. Cannot be combined with `--node`, `--pulse` or `--forecast`. | off: print the fabric |
| `--node HOST` | Show one node instead of the fabric (see [`crab fabric --node`](#crab-fabric-node)). `HOST` is one plain node name, not a host list. Cannot be combined with `--state`, `--pulse` or `--forecast`. | off: print the fabric |
| `--pulse` | Show the machine's pulse instead of the fabric (see [`crab fabric --pulse`](#crab-fabric-pulse)). Cannot be combined with `--state`, `--node` or `--forecast`. | off: print the fabric |
| `--forecast` | Show where and when a job shape would start (see [`crab fabric --forecast`](#crab-fabric-forecast)). Takes the shape flags `--config`, `--nodes`, `--gpus-per-node`, `--time`, `--qos`, `--account`, `--partition` and `--exclusive`, which are refused without it. Cannot be combined with `--state`, `--node` or `--pulse`. | off: print the fabric |
| `--json` | Print compact JSON on one line instead of text. | off |

The [fabric](../glossary.md#fabric) is the tree of switches over the nodes, level 0 being the leaf
switches, plus one hardware profile for each distinct kind of node. It holds no node state: that is
the separate `--state` answer.

- With Slurm, CRAB runs `scontrol show topology` for the switch tree and `sinfo` twice for the
  fabric: one grouped `sinfo -a` for the hardware profiles of every node, and one plain `sinfo` to
  learn which nodes are open to you (see `no_access`). `--state` is one `sinfo -a`. It never
  queries nodes one by one.
- When Slurm prints no switch tree, or one CRAB cannot read, the preset's `switches` map (host to
  leaf label) places the hosts in a one-level tree and `source` is `"preset-switches"`. Without
  such a map the whole cluster is one group named `all` and `source` is `"flat"`. Either way
  `notes` says why. A map that names hosts Slurm does not list adds a note.
- When the tree comes from Slurm, `source` is `"slurm-topology"`. Level names come from the
  preset's `fabric_levels`; a level without a name is `leaf`, `level1`, `level2`, ... A switch with
  hosts is a leaf. Any other switch sits at its height over the deepest leaf under it, so a leaf
  that hangs straight off the top switch leaves the top switch at the top. A switch that has hosts
  and is also an uplink for other switches stays a leaf, with a note.
- When `sinfo` is missing, fails or prints no nodes, the answer is `available: false` with a
  `note`, for the fabric and for `--state`.
- Some sites set `PrivateData=nodes`, so a normal user's `sinfo` and `scontrol show node` fail with
  `Access/permission denied` and print nothing. CRAB tells that from a broken `sinfo` and builds
  the fabric from `scontrol show topology` alone: the hosts are those of the switch tree, and
  every host is in one profile with `source` `"unknown"` (no partition, GPUs, features, CPUs or
  memory). The answer then carries `"node_facts": "hidden"` and a note in `fabric.notes`. If the
  switch tree cannot be read either, the answer is `available: false` and its `note` names both
  causes. A reader must treat a profile with `source` `"unknown"` as "no hardware known", not as
  "no GPUs".
- With `--state` on such a site only the nodes of your own running jobs have a state (from
  `squeue -u YOU`): they are listed under `allocated`, every other host is absent, which means
  unknown. The answer adds `"partial": true`, `"node_facts": "hidden"` and a `note`. With no
  running job `states` is empty; if `squeue` fails too, the answer is `available: false`.
- With a local preset the hosts come from the preset. A preset `switches` map places them
  (`source` is `"preset-switches"`); without one they are a flat group. The profiles are one for
  each distinct core count, with the GPU count of the preset's `topology` block.
- With `--state`, the answer is `schema`, `fabric_version`, `states` and `taken_at`. `states` maps
  a bucket to a compressed host list; the buckets are `idle`, `mixed`, `allocated`, `reserved`,
  `drained`, `down`, `off` and `other`, and a bucket with no node is left out. `taken_at` is the
  time of the answer in UTC, such as `2026-01-01T00:00:00Z`. A local preset has no node state:
  `states` is empty, with a `note`.
- A preset that does not exist or does not parse is an error: the command exits 1, and `--json`
  gives `{"schema": 2, "error": "..."}`.

Without `--json` the answer is a short summary: the host count, the scheduler, the `source`, the
number of groups at each level, one line for each profile, and the notes. With `--state` it is one
line for each bucket with its host count.

The JSON of the fabric has the keys `schema`, `scheduler` (`"slurm"` or `"local"`) and `fabric`.
`fabric` holds:

| Key | Meaning |
|-----|---------|
| `fabric_version` | Version of the fabric payload, `1`. It changes on its own, not with `schema`. |
| `hash` | First 16 hex characters of a sha256 over the rest of the fabric, so a reader can tell that nothing changed. |
| `source` | Where the tree came from: `"slurm-topology"`, `"preset-switches"` or `"flat"`. |
| `levels` | The levels, leaf first: `index` and `name`. |
| `groups` | One entry for each switch of the tree: `id`, `level`, `parent` (the switch one level up, `null` at the top), `hosts` (a host list such as `node[0001-0180]`), `count` and `switch`. `switch` is `true` for a leaf or a documented switch, `false` for a group that only holds others (they are linked to each other directly, so no switch sits over them), `null` when only the scheduler's tree names it. With [`fabric_physical`](#documented-network) a group also has `physical`, the position of its kind in `physical.kinds`; a group no kind describes has no `physical` key. |
| `profiles` | One entry for each distinct hardware line: `id`, `hosts`, `cpus`, `memory_mb`, `gpus`, `gpu_type`, `features`, `partitions` and `source` (`"sinfo"` or `"preset"`). `cpus`, `memory_mb` and `gpu_type` can be `null`. |
| `hosts` | Every host of the fabric, as one host list. |
| `no_access` | The hosts you cannot count on using, as a host list: those a plain `sinfo` does not list, because they are only in hidden partitions or in partitions your group is not allowed in, or in none. Empty text when every host is open to you, `null` when it is not known. Limits by account or QOS are not seen. These hosts have profiles and states like the others. |
| `unplaced` | The hosts the profiles list that no switch holds, as a host list (empty text when none). |
| `notes` | Plain-text remarks about what CRAB could not read or had to choose. |
| `layout_hint` | How to draw the machine: `"tree"` (the default), `"dragonfly"`, `"torus"`, or `"flat"` for a fabric that is one group with no switch tree. A preset declares the first three with [`fabric_hint`](#declared-layout); a fabric with no switch tree stays `"flat"` unless the hint is `"torus"`. |
| `links` | Always an empty list, kept for older readers. See `joins`. |
| `joins` | What is linked to what (see [Joins](#joins)). |
| `coords` | `null` unless the layout is a torus; then `dims` (the grid, 1 to 6 sizes), `wrap` (whether the axes close into a ring: one boolean while every axis agrees, else one per axis) and `at` (host to its position, such as `[0, 1, 3]`). |
| `physical` | Present only when the preset has [`fabric_physical`](presets.md#fabric_physical): `source` (where the facts come from) and `kinds`, as the preset wrote them (see [Documented network](#documented-network)). |

A reader ignores keys it does not know: `fabric_version` stays `1` when a key is added.

The fabric also carries `facts`, which says where each thing it shows comes from. It is not part of
`hash`. Each entry has a `source` (`"scheduler"`: a Slurm command said it; `"measured"`: `crab probe`
read it on a node; `"preset"`: the site's documentation, written into the preset; `"none"`: nobody said)
and a `detail` in plain words (the command read, or the document the preset names):

| Entry | About |
|-------|-------|
| `tree` | The switch tree. |
| `shape` | The layout (tree, dragonfly, torus or flat). |
| `node_kinds` | Which nodes are alike. |
| `node_internals` | The inside of the nodes; also `measured` and `total`, the node kinds with a saved probe out of all of them (`total` is `null` when not known). |
| `switch_counts` | How many switches there are. |
| `link_counts` | How many cables link them. |
| `link_speeds` | How fast the cables are; `"measured"` here means the nodes' network ports only. |

### Documented network

Slurm's tree has no link counts or rates, and one Slurm switch can stand for a whole island of
real switches. A preset that sets [`fabric_physical`](presets.md#fabric_physical) writes down what
the cluster's documentation says. The fabric then carries `physical` and each group points at its
kind:

```json
{
  "fabric": {
    "physical": {
      "source": "Vendor user guide and paper, read 2026-12-20",
      "kinds": [
        {
          "name": "GPU leaf",
          "level": 0,
          "groups": "sw[091-160]",
          "switches": 1,
          "model": "NVIDIA Quantum-2 QM9790",
          "node_links": { "count": 4, "gbps": 200, "note": "one per GPU" },
          "up_links": { "count": 32, "gbps": 400 },
          "topology": { "gpu_vendor": "nvidia", "numa": { "...": "..." }, "gpus": [], "nics": [] }
        }
      ]
    },
    "groups": [
      { "id": "sw091", "level": 0, "parent": "spine04", "hosts": "node[6481-6496]", "count": 16, "physical": 0 }
    ]
  }
}
```

| Key | Meaning |
|-----|---------|
| `physical.source` | The text the preset gave as the source of the facts. Show it next to every fact: they are documented, not measured. |
| `physical.kinds` | The kinds in the order the preset lists them, each with the fields of the [preset](presets.md#fabric_physical): `name`, `level`, `groups`, `hosts`, `switches`, `switch_groups`, `model`, `node_links`, `up_links`, `contention` and `topology`. A field the preset left out is absent. |
| `groups[].physical` | The position, from 0, of the first kind whose level and selectors match the group. Absent when no kind matches: nothing is documented for that switch. |

Without `fabric_physical` neither key appears.

### Joins

A tree of switches says which nodes sit under which switch, not which cables there are. `joins`
says that, as far as anybody has said it. A count nobody gave is `null`.

| Field | Meaning |
|-------|---------|
| `from`, `to` | Each a `set` and a `level`: `"nodes"` (level `null`), the `"switches"` of the groups of a level, or the `"groups"` of a level (somewhere inside each, which switch is not known). |
| `scope`, `level` | `"in"`: both ends inside one group of `level`. `"across"`: the ends are in different groups of `level`. |
| `pattern` | `"every"`, `"matched"` (the k-th with the k-th), `"grid"` (neighbours on the grid in `coords`), `"list"` or `"unknown"`. |
| `links`, `total` | `links` is between one element of `from` and one of `to`; `total` is all the links of one node, or of all the switches of one `from` group. |
| `gbps` | The rate of one link. |
| `net` | `"fabric"` for the machine's network, or the name of another one. |
| `source` | `"scheduler"` (Slurm's tree or configuration), `"preset"` (written in the preset), `"derived"` (from the preset's counts) or `"probe"`. |
| `kind` | The position in `physical.kinds` when the join is for the `from` side of one kind only. A join with `kind` `null` holds for the groups no join of the same ends names. |

Without a preset a tree gives each node to its leaf switch and each switch to its parent, with
no counts. Where a join runs across the groups of a level, the groups one level up are marked
`switch: false` and nothing is joined to them.

### Declared layout

Slurm's `scontrol show topology` prints only a containment tree, so a link between groups or a
torus position is never measured: the preset declares it, and the payload marks it with
`source: "preset"`. A dragonfly is the exception: Slurm tells such sites to set
`TopologyParam=dragonfly`, so without a `fabric_hint` CRAB reads it from `scontrol show config`
(`source: "scheduler"`).

| Preset key | Meaning |
|------------|---------|
| `fabric_hint` | `"tree"`, `"dragonfly"` or `"torus"`; anything else is refused when the preset loads. Absent: `layout_hint` is `"tree"` (`"flat"` for a fabric with no switch tree). |
| `fabric_torus_dims` | The torus grid as 2 or 3 positive integers, such as `[8, 8, 4]`. It is valid only with `fabric_hint: "torus"`, which needs it. |

- `"dragonfly"` adds one join across the top-most groups under the root (the groups one level
  under a single top switch, or the top groups when there are several): every two are linked,
  by how many links is not said. The preset's own `joins` across those groups replace it. On a
  fabric with no switch tree the hint is ignored, with a note.
- `"torus"` adds one `grid` join from the nodes to their neighbours and fills `coords.at` for the fabric's hosts in host order, row-major: the last axis
  changes fastest, so with `[8, 8, 4]` the first host is `[0, 0, 0]`, the second `[0, 0, 1]` and
  the fifth `[0, 1, 0]`. Dims that hold fewer slots than the fabric has hosts are an error answer
  naming both numbers; extra slots stay empty.

```bash
crab fabric -p PRESET --json
crab fabric -p PRESET --state
crab fabric -p PRESET --node node0001 --json
crab fabric -p PRESET --pulse --json
crab fabric -p PRESET --forecast --nodes 2 --gpus-per-node 4 --time 60 --json
```

### `crab fabric --pulse`

Shows the load of the whole machine and the size of each partition. Both reads work for a normal
user on a site that sets `PrivateData` to hide other users' jobs and the node state, because they
are counters, not job or node records.

- The counters come from `sdiag`: the jobs running, pending, submitted, started, completed,
  canceled and failed on the whole machine, the start of the counting (`since`), and the
  scheduler's cycle times (`schedule` for the main scheduler, `backfill` for the backfill
  scheduler, with the time of its last cycle).
- The partitions come from `scontrol show partition`: for each one its `state`, node count, CPU
  count, GPU count (`gres/gpu` of its `TRES`), time limit (`MaxTime`, as printed) and node list.
- The two parts are independent. One that the site refuses, that is missing or that prints
  nothing is `null` in the answer, with a one-line reason under its name in `reasons`; the other
  part is still answered. A local preset has no scheduler: the answer is `available: false`.
- A preset that does not exist or does not parse is an error: exit 1, and `--json` gives
  `{"schema": 2, "error": "..."}`.

The JSON has the keys `schema`, `pulse_version` (`1`), `taken_at` (UTC, such as
`2026-01-01T00:00:00Z`), `pulse`, `partitions` and `reasons`. `pulse` has `running`, `pending`,
`submitted`, `started`, `completed`, `canceled`, `failed` (numbers), `since` (ISO 8601 with the
cluster's UTC offset), `schedule` and `backfill`. Each of those two has `last_cycle_us`,
`mean_cycle_us` and `last_queue_length`, and `backfill` also `last_cycle_at`. Any value the text
lacked is `null`. Each partition has `name`, `state`, `nodes`, `cpus`, `gpus` (`0` for a
partition with no GPU), `max_time` and `hosts`.

```bash
crab fabric --pulse
crab fabric -p PRESET --pulse --json
```

### `crab fabric --forecast`

Shows where and when a job shape would start, from `sbatch --test-only`. It submits nothing: Slurm
checks the request and prints its estimate, and CRAB always passes `--test-only` (a call without it
is refused inside CRAB).

The shape is what the job would ask for. It comes from a run config and from flags, and a flag
wins over the config:

| Flag | Meaning | Default |
|------|---------|---------|
| `--config FILE` | Take the shape from this run config: its `global_options` as `crab run` builds the `#SBATCH` header (the preset's `sbatch` directives included when `-p` is given). Only the keys that decide where and when a job lands are kept: nodes, time limit, account, QoS, partition, GRES, `--exclusive`, constraint, reservation, CPUs per task, GPUs per node and memory. | none |
| `--nodes N` | Node count. | the config's, else Slurm's default |
| `--gpus-per-node K` | GPUs per node: asks for `--gres=gpu:K`. | the config's |
| `--time LIMIT` | Time limit, as Slurm's `-t`: minutes, `HH:MM:SS` or `D-HH:MM:SS`. | the config's, else the partition's default |
| `--qos QOS` | Quality of service. | the config's or the preset's |
| `--account ACCOUNT` | Account to charge. | the config's or the preset's |
| `--partition PARTITION` | Partition. | the config's or the preset's, else Slurm's default |
| `--exclusive` | Ask for whole nodes. | the config's |

With `-p PRESET` and no `--config`, the preset's own `sbatch` directives give the account, QoS and
the rest, and the flags are put over them. A local preset has no Slurm: the answer is
`available: false`. A value that is not valid (a node count under 1, a name with a space or a
leading `-`, a time that is not a Slurm time), an unreadable config and an unknown preset are
errors: exit 1, `--json` gives `{"schema": 2, "error": "..."}`, and nothing runs.

The JSON has the keys `schema`, `forecast_version` (`1`), `taken_at`, `shape` (the request as it
was sent, only the fields that were set), `start`, `nodes`, `hostlist`, `partition`, `processors`
and `refused`.

| Key | Meaning |
|-----|---------|
| `start` | When Slurm estimates the job starts, ISO 8601 with the cluster's UTC offset such as `2026-01-01T10:00:00+01:00`. `null` after a refusal. |
| `nodes` | The host names Slurm would pick, as a list, so a map can place them. Empty after a refusal. |
| `hostlist` | The same hosts as one compressed host list, such as `node[0001-0002]`. |
| `partition`, `processors` | The partition Slurm would use and the number of processors it would allocate. |
| `refused` | `null` when Slurm gave an estimate. Otherwise one line saying why: the `error:` lines of Slurm joined with `; ` (such as `QOSMaxSubmitJobPerUserLimit`), or that `sbatch` is missing, did not answer in 30 s, or printed no estimate. A refusal is a normal answer, not an error. |

The estimate can change: it assumes the queue as it is now.

```bash
crab fabric -p PRESET --forecast --nodes 2 --gpus-per-node 4 --time 60 --json
crab fabric -p PRESET --forecast --config my-run.json
```

### `crab fabric --node`

Shows what one node is made of and what it is doing: its Slurm profile, the preset's declared
`topology` block, and the richest probe available. It never submits a job.

- The profile and state come from one `sinfo -N -n HOST`: CPUs, memory, GRES, features, partitions
  and the state bucket (one of the `--state` buckets). Two nodes with the same CPUs, memory, GRES
  and features are the same hardware.
- A live probe runs `crab probe --json` on the node through your own running job there: CRAB asks
  `squeue -u YOU -t R -w HOST` for your job and runs `srun --overlap --jobid JOB -w HOST -N1 -n1 python
  -m crab probe --json`, with a limit of 60 s. `--overlap` shares the job's resources, so the probe
  starts at once and takes none from the job. Without a running job of yours on the node, no `srun`
  runs. A job that holds only some of the node's GPUs shows only those; the probe's warning says so.
- A live probe is saved to the probe cache, `data/probes/<host>.json` under the CRAB root (one
  file for each node). When the live probe is not possible or fails, the answer uses the newest
  cached probe of the same node, else the newest of another node with the same hardware profile,
  else of one with the same CPUs, memory and GRES under other features. `notes` says why. `crab probe --save` adds a probe to the cache by hand.
- On a site that hides node details (`PrivateData=nodes`, see [`crab fabric`](#crab-fabric)) the
  `sinfo` line is refused, so the profile comes from the probe instead. With your own running job on
  the node the live probe runs the same way, the state is `"allocated"`, and the profile is the
  probe's: `cpus` (sockets x cores x threads), `memory_mb`, `gpus` and a `gpu_type` such as `h100`;
  `gres` is `null` and `features` and `partitions` are empty. `sources.profile` names the probe's
  source. Without a job of yours there, the cached probe of that node is used if there is one;
  otherwise the answer is `available: false`, saying you have no running job on the node to probe
  it. Such an answer carries `"node_facts": "hidden"`.
- With no probe at all (no job of yours on the node, and nothing cached), the preset's
  [`fabric_physical`](presets.md#fabric_physical) can still describe the node: when the node's leaf
  switch matches a kind that has a `topology`, that block is the answer's `topology`, `sources.probe`
  is `"documented"` and `notes` says: "This comes from the site's documentation. Nobody has measured
  a node of this kind yet: `crab probe --submit` on the cluster measures one." This reads `scontrol show topology` once, to find the node's leaf. A live or cached
  probe always wins and no note is added. On a site that hides node details the profile then
  comes from the documented block too (`sources.profile` is `"documented"`, with the `cpus` and
  `gpus` it implies), and the answer is `available: true` instead of `available: false`.
- A `topology` block, the preset's own or a kind's, is used only on a node it can describe: its
  GPU count must be the node's, and the node's CPU number must be its logical or physical core
  count. A block that does not fit is left out and `notes` says why. A fact the node does not
  give contradicts nothing.
- With a local preset no Slurm command runs: the profile comes from the preset's hosts (cores and
  the GPU count of its `topology`). A live probe runs only when `HOST` is this machine (the name up
  to the first dot matches); any other host answers from the cache.
- A host that Slurm does not list (or a local preset does not list) is `available: false`, with the
  host named in `notes`. A name that is not one plain node name (a host list, a leading `-`, a
  slash) and a preset that does not exist or does not parse are errors: exit 1, and `--json` gives
  `{"schema": 2, "error": "..."}`.

The JSON has these keys, always all of them:

| Key | Meaning |
|-----|---------|
| `schema` | The contract schema, as everywhere. |
| `node_detail_version` | Version of this payload, `1`. |
| `host` | The node asked for. |
| `available` | `false` when the node is unknown or `sinfo` failed; then only `host`, `sources` and `notes` carry anything. |
| `state` | The state bucket from `sinfo` (`"idle"`, `"mixed"`, ...), `null` with a local preset. |
| `profile` | `cpus`, `memory_mb`, `gres` (the raw GRES text), `gpus`, `gpu_type`, `features` and `partitions`. Any of the numbers and texts can be `null`. A local preset gives only `cpus` and `gpus`. |
| `job` | `{id, name, user}` of your running job on the node (the one the live probe ran through), else `null`. |
| `topology` | The preset's declared [`topology`](presets.md#topology) block, else `null`. With no probe, the documented `topology` of the node's kind in [`fabric_physical`](presets.md#fabric_physical) when there is one. |
| `probe` | The `node` of `crab probe --json` (GPUs, NIC ports, `cpu`, `memory`, `gpu_info`, `gpu_links`), else `null`. |
| `sources` | Where each part came from: `profile` is `"slurm"`, `"preset"` or `"documented"` (on a site that hides node details, the probe's source, or `"documented"` when no probe exists); `probe` is `"probe-live"`, `"probe-cache-host"`, `"probe-cache-profile"`, `"probe-cache-hardware"` (another node with the same CPUs, memory and GRES, other features), `"documented"` (no probe: `topology` is the preset's documented description) or `null`. |
| `probed_at` | When the probe was taken, such as `2026-01-01T00:00:00Z`; a cached probe keeps its own time. `null` without a probe. |
| `notes` | Plain-text remarks: why there is no live probe, why a cached probe stands in, the probe's own warnings. |

One more key, `node_facts`, is present only when it is `"hidden"`: the site hides node details from users.

Without `--json` the answer is a short summary: the state, the profile, your job, whether the preset
declares a topology, a line for the probe and the notes.

## `crab jobs`

Shows the cluster's running and pending jobs, from one `squeue` call.

```bash
crab jobs [-p PRESET] [--mine] [--usage] [--json]
```

| Flag | Meaning | Default |
|------|---------|---------|
| `-p`, `--preset` | Use this preset. A Slurm preset still asks Slurm. A local preset has no queue: the answer is `available: false`, and no command runs. A preset with an unset `<YOUR_...>` mark is refused, as in `crab run`. | none: ask Slurm |
| `--mine` | Ask `squeue` for your own jobs only (`-u <your login name>`). The login name comes from the password database, then from `getpass`; if neither knows it, the answer is `available: false` with the note `cannot determine the login name`. | off: ask for every job the site shows you |
| `--usage` | Add the live usage of your own running jobs to the JSON (see [Live usage](#live-usage-of-your-own-jobs)). At most 16 jobs are read, one `sstat` and one `sacct` call each. | off |
| `--json` | Print compact JSON on one line instead of a table. | off |

CRAB runs `squeue -a -h -t R,PD -o '%i|%u|%j|%T|%D|%N|%M|%l|%L|%r|%S|%Y|%P|%b'`: the id, user, name,
state, node count, nodes, time used, time limit, time left, reason, start time, planned nodes,
partition and GRES per node of every running and pending job. Without `--mine` it also reads
`scontrol show config`, to learn whether the site hides other users' jobs; the answer is kept for
an hour under `data/`, so polling the queue does not ask again.

- `-a` makes `squeue` list every partition, so jobs in partitions you cannot submit to are not
  left out: they hold nodes too.
- A site can set `PrivateData=jobs`: `squeue` then shows you only your own jobs (unless your
  account is exempt, such as operators and admins), and the machine looks emptier than it is. The
  answer says so in `visibility` instead of hiding it.
- Slurm does not escape a `|` in a job name. The id and the user come first on each line and eleven
  fixed fields come last, so CRAB takes everything between them as the name: a name with `|` is
  kept whole.
- `squeue` prints more states than `RUNNING` and `PENDING`. These count as running: `RUNNING`,
  `CONFIGURING`, `RESIZING`, `SIGNALING`, `STAGE_OUT` and `COMPLETING`. These count as pending:
  `PENDING` (and any state that starts with it), `REQUEUED`, `REQUEUE_HOLD`, `REQUEUE_FED`,
  `SPECIAL_EXIT` and `RESV_DEL_HOLD`. A line with any other state, a bad node count or fewer than
  fourteen fields is skipped and counted in `skipped`.
- When `squeue` is missing or fails, the answer is `{"schema": 2, "available": false, "note": "..."}`.
  An empty queue is not a failure: both lists are empty.
- A preset that does not exist or does not parse is an error: the command exits 1, and `--json`
  gives `{"schema": 2, "error": "..."}`.

Without `--json` the answer is a line with the counts, a line about `visibility` when it is not
`all`, then a table of the running jobs (largest first) and the pending ones: id, user, state,
node count, the time left (running) or the start time (pending), and the name. The table has at
most 40 rows; a last line says how many more there are.

The JSON has the keys `schema`, `queue_version` (`1`; it changes on its own, not with `schema`),
`generated_at` (UTC, such as `2026-01-01T00:00:00Z`), `user` (the login name `mine` compares
with), `visibility`, `running`, `pending`, `counts` and `skipped`.

| Key | Meaning |
|-----|---------|
| `visibility` | What the call could see: `"all"`, `"own"` (the site hides other users' jobs, unless your account is exempt: operators and admins), `"mine"` (you passed `--mine`) or `"unknown"` (`scontrol show config` was unreadable or has no `PrivateData` line). |
| `running` | The running jobs, the largest `node_count` first, then by id. |
| `pending` | The pending jobs, by `start` (soonest first, jobs with no `start` last), then by id. |
| `counts` | `running` and `pending` (the list lengths) and `nodes_busy` (the number of distinct hosts the running jobs hold; a job with an unreadable host list adds none). |
| `skipped` | How many lines CRAB could not read. |

Each job has:

| Field | Meaning |
|-------|---------|
| `id` | The job id as Slurm prints it, a string: an array task is `1000001_7`, a pending array is `1000001_[1-9]`. |
| `user` | The user who owns the job. |
| `name` | The job name. Jobs that CRAB submits are named `crab_<info>`. |
| `state` | The bucket the job is listed in: `"RUNNING"` or `"PENDING"`. |
| `slurm_state` | The state as Slurm printed it, such as `"COMPLETING"` (listed as running) or `"REQUEUE_HOLD"` (listed as pending). |
| `nodes` | The hosts of a running job, as one compressed host list such as `node[0001-0004]`, as printed. Empty text for a pending job. |
| `node_count` | The number of nodes the job holds or asks for. |
| `elapsed`, `limit`, `left` | Time used, time limit and time left, as Slurm prints them (`1:02:03`, `1-00:00:00`). `null` when Slurm prints nothing for them: a pending job has no `left`. |
| `tasks` | On a pending array, how many tasks the row stands for. Left out when the id does not give them all. |
| `reason` | Why the job waits (`Resources`, `Priority`, ...), or `None` for a running job. |
| `start` | The start time (a running job's real one, a pending job's estimate) as ISO 8601 with the cluster's UTC offset, such as `2026-01-01T10:00:00+01:00`. `null` when Slurm has no start time. |
| `expected_nodes` | The hosts Slurm plans to give a pending job, as a host list. Empty text when it has not planned any. |
| `partition` | The partition. |
| `gres` | GRES per node, such as `gres/gpu:4`. `null` when there is none. |
| `mine` | `true` when `user` is the login name that ran the command. |
| `crab` | `true` when `name` starts with `crab_`. |

A reader ignores keys it does not know: `queue_version` stays `1` when a key is added.

### Live usage of your own jobs

With `--usage`, each of your own running jobs (not a pending job, another user's job, an array
that is not started or a heterogeneous component) can also have these keys. They are read with
`sstat` and `sacct`, which a normal user can run for their own jobs even on a site that hides
everything else.

| Field | Meaning |
|-------|---------|
| `usage` | `{"steps": [...]}`, one entry per step from `sstat -j JOB -a -n -P --format=JobID,AveCPU,MaxRSS`. Each step has `step` (`batch`, `extern` or the step number), `ave_cpu_s` (average CPU time in seconds) and `max_rss_bytes` (peak memory in bytes). Either number is `null` when `sstat` printed none. |
| `energy_j` | The energy the job has consumed, in joules, from `sacct -j JOB -n -X -P -o JobID,ConsumedEnergyRaw`. |

A key is left out of a job when its read is refused, `sstat` or `sacct` is missing, the answer is
empty, or (for `energy_j`) the site does not meter energy and prints `0`. The rest of the answer
does not change.

```bash
crab jobs
crab jobs -p PRESET --mine --json
crab jobs -p PRESET --mine --usage --json
```

## `crab traffic`

Measures how much network traffic your own running jobs send, and passes on the per-link loads an
administrator publishes. It submits no job.

```bash
crab traffic [-p PRESET] [--interval SECONDS] [--json]
```

| Flag | Meaning | Default |
|------|---------|---------|
| `-p`, `--preset` | Use this preset. A local preset has no jobs: the answer is `available: false`, and no command runs. A Slurm preset that sets [`fabric_counters`](configuration.md#admin-link-loads) also reads the admin file it names. | none: ask Slurm |
| `--interval` | Seconds between the two counter readings, from 0.1 to 60. A longer interval smooths bursts. | 2 |
| `--json` | Print compact JSON on one line instead of a table. | off |

A normal user cannot read switch counters. What you can read are the counters of the network cards
(NICs) of nodes you already hold, and that is what this command does:

1. `squeue -h -t R,PD -o ... -u YOU` lists your jobs. Only jobs in the state `RUNNING` are used; with
   none, the answer is `measured: false` with the note `No measurement: no running job of yours.`
   and no `srun` runs. A job array task is sampled by its own job id (`srun` does not take the
   `7_3` form). Heterogeneous jobs (ids such as `123+0`) are not sampled, and a note says how many
   were left out.
2. For each of up to 16 jobs (the largest first; `skipped_jobs` counts the rest), CRAB runs
   `srun --overlap --time=MINUTES --kill-on-bad-exit=1 --jobid JOB --ntasks-per-node=1 -N NODES
   python -m crab traffic --sample --interval SECONDS`. `--overlap` shares the job's resources, so
   the step starts at once and takes none from the job. Four steps run at a time. Each step has a
   limit of `SECONDS + 30` seconds, so the whole call takes at most `ceil(jobs / 4) * (SECONDS +
   30)` seconds. `--time` is the same limit given to Slurm, in whole minutes and at least 1, so a
   step that CRAB gave up on does not keep running on the nodes; `--kill-on-bad-exit=1` ends the
   step when one node's task fails.
3. On every node the step reads the NIC counters, sleeps `SECONDS`, reads them again and prints one
   JSON line. CRAB turns each pair of readings into rates.

A node that two of your jobs share is reported once, for the larger job. A step that fails (a
timeout, a non-zero exit, no `srun`) puts the nodes that gave nothing under `failed` with the reason
and keeps the nodes that answered. A node is never in both `hosts` and `failed`: if one step
answered for it, it is measured, even when another step missed it.

What is read, from files every user can read:

| NIC | Counters | Notes |
|-----|----------|-------|
| InfiniBand and RoCE ports (`kind` `"infiniband"`) | `/sys/class/infiniband/<dev>/ports/<p>/counters/`: `port_xmit_data`, `port_rcv_data` and `port_xmit_wait` | Named `<dev>:<p>`, such as `mlx5_0:1`. The data counters count 4-byte words; CRAB multiplies by 4. `link_layer` says `"InfiniBand"` or `"Ethernet"` (RoCE). Omni-Path ports (`hfi1_*`) count flits, not words: they are listed with `null` rates and the note `Omni-Path counters are not converted`. |
| Ethernet interfaces (`kind` `"ethernet"`) | `/sys/class/net/<if>/statistics/`: `tx_bytes` and `rx_bytes` | Loopback, virtual devices (no `device` link), IPoIB interfaces and the interface of a RoCE port (it is on the same PCI device as an InfiniBand device, and its traffic is in the port counters) are skipped. There is no `port_xmit_wait`: `xmit_wait_per_s` is `null`. |
| Slingshot (`kind` `"cxi"`) | none | `/sys/class/cxi/<dev>` is listed so you see the NIC, but no counter is read: the file format is not verified on a real system. The note says so. |

`port_xmit_wait` counts clock ticks in which the port had data to send but no credit to send it:
the back-pressure of a congested link. A rate well over zero on a busy port is a sign of
congestion; the number has no fixed unit across hardware, so compare ports of one cluster.

A rate is `null` instead of a guess when it cannot be worked out: a counter that went backwards
between the two readings (a wrap or a reset), a 32-bit legacy counter stopped at its maximum
(4294967295), or a NIC that has no such counter. A note says which.

Without `--json` the answer is a table (host, NIC, Gb/s out and in, `port_xmit_wait` per second; at
most 40 rows), then the failures, how many running jobs were not sampled, whether the admin file was
read, and the notes.

The JSON has these keys, always all of them:

| Key | Meaning |
|-----|---------|
| `schema` | The contract schema, as everywhere. |
| `traffic_version` | Version of this payload, `1`. |
| `generated_at` | When the answer was made (UTC, such as `2026-01-01T00:00:00Z`). |
| `interval_s` | The seconds between the readings. |
| `measured` | `true` when at least one NIC of one node has a rate (zero counts: an idle NIC was measured). A node that answered but has no usable counter (a Slingshot NIC, a saturated counter, no NIC) is still in `hosts`; when no NIC at all gave a rate, `measured` is `false` and a note says so. |
| `hosts` | One entry per node that answered: `{"nics": [...], "job": "<id>"}`. A NIC has `name`, `kind`, `gbps_out`, `gbps_in` (gigabits per second), `xmit_wait_per_s` and `link_layer`. |
| `links` | The links of the admin file, as `{"a", "b", "load", "xmit_wait"}`, else an empty list. |
| `links_source` | `"admin-file"` when the file was read and understood, else `null`. |
| `links_generated_at` | The file's own `generated_at`, else `null`. |
| `links_stale` | `true` when the file is older than 10 minutes or its age is unknown. The links are still passed on. |
| `failed` | `{"host", "job", "reason"}` for each node that gave no counters; `host` is `null` when a job's node list could not be read. |
| `skipped_jobs` | How many running jobs beyond the first 16 were not sampled. |
| `notes` | Plain-text remarks: no running job, heterogeneous jobs left out, a NIC problem (naming the first five NICs it hit), no NIC with a rate, an unreadable or stale admin file. |

A preset that does not exist or does not parse is an error: exit 1, and `--json` gives
`{"schema": 2, "error": "..."}`. A failed `squeue` gives the normal answer with `measured: false`
and the note `No measurement: squeue is unavailable or failed.`. A login name that cannot be
determined gives `{"schema": 2, "available": false, "note": "..."}`, and so does a local preset.

```bash
crab traffic
crab traffic -p PRESET --interval 5 --json
```

`crab traffic --sample` is internal: it is what each node runs, and prints one JSON line with the
node's name and both readings.

## `crab status`

Shows the state of jobs by id.

```bash
crab status [--json] [JOB_ID ...]
```

| Argument | Meaning | Default |
|----------|---------|---------|
| `JOB_ID ...` | Job ids to query: `local-<n>` or all digits. | none |
| `--json` | Print JSON instead of text. | off |

A job id is `local-<n>` for a job of the [local scheduler](../using/running-without-slurm.md) or
all digits for a Slurm job. Local ids are answered from this machine's state, so a local job can
only be queried on the host that submitted it. Slurm ids are asked of `squeue` first and then of
`sacct`.

```text
  local-3      RUNNING      (local)
  4711         COMPLETED    (sacct)
```

The columns are the id, the state and where the state came from. The states are Slurm's
(`PENDING`, `RUNNING`, `COMPLETED`, `FAILED`, `CANCELLED`, `TIMEOUT`, and so on), and a local job
can also be `LOST`; see [the local states](../using/running-without-slurm.md#states). An id that
no scheduler knows is `UNKNOWN`.

With `--json` the answer is `{"schema": 2, "jobs": [...]}`, one entry per id in the order given.
An entry has:

| Field | Meaning |
|-------|---------|
| `job_id` | The id as given. |
| `state` | The state. |
| `source` | Where it came from: `squeue`, `sacct`, `local`, `none` (Slurm does not know the id) or `invalid`. |
| `exit_code` | The exit code, when the scheduler reports one (`sacct`'s `ExitCode` column as it prints it, or a local job's worker exit code). |
| `error` | Only when the id could not be resolved: why. The state is then `UNKNOWN`. |

`error` appears for an id of any other shape (`source` is `invalid`) and for a local record that
cannot be used, such as one written on another host or damaged (`source` is `local`). One bad id
does not fail the rest. The text output does not show `error`.

```bash
crab status local-3 4711
```

## `crab history`

Lists the past experiments recorded in the `metadata.csv` registries.

```bash
crab history [-s SYSTEM] [--json]
```

| Flag | Meaning | Default |
|------|---------|---------|
| `-s`, `--system` | Read only this system's registry. | every system under `data/` |
| `--json` | Print JSON instead of text. | off |

It reads the registries under the `data/` folder of the CRAB checkout and does not read a custom
`datapath`. A system with no registry adds nothing, and the command still exits 0. With `--json`
the answer is `{"schema": 2, "experiments": [...]}`. Each experiment has the registry's columns
(`job_name`, `experiment_name`, `timestamp`, `numnodes`, `ppn`, `apps_list`, `status`, `tags`,
`relative_path`, `total_runs`, `failed_runs` and `seed`) plus `system` and `absolute_path`, the
experiment's folder. `seed` is the experiment's random-layout seed, or an empty string when there
is none (also for a registry written by an older CRAB, which has no `seed` column).

```text
$ crab history
1 experiment(s):
  [COMPLETED] leonardo/interference/a2a_vs_g500  2026-06-09_14-30-05  apps=alltoall_b graph500
```

```bash
crab history -s leonardo --json
```

See [Reading results](../using/results.md#read-from-the-command-line) for the registry and what to
do with the folders it lists.

## `crab cancel`

Cancels one job.

```bash
crab cancel [--json] JOB_ID
```

| Argument | Meaning | Default |
|----------|---------|---------|
| `JOB_ID` | The job to cancel: `local-<n>` or all digits, as for `crab status`. Required. | none |
| `--json` | Print JSON instead of text. | off |

A Slurm job is cancelled with `scancel`. A local job is sent a termination signal, and its
applications are stopped some seconds later (see [Checking and cancelling a
job](../using/running-without-slurm.md#checking-and-cancelling-a-job)).

With `--json` the answer is `{"schema": 2, "job_id": ..., "cancelled": true|false, "detail": ...}`.
A job that is already finished or does not exist, an id of any other shape, and a local record that
cannot be used all answer `cancelled: false` with a `detail` that says why, instead of failing.
`scancel` is never run for an id that is not all digits.

```bash
crab cancel 4711
crab cancel local-3 --json
```

## `crab logs`

Prints the end of a job's captured logs.

```bash
crab logs --data-dir DIR [--experiment NAME | --layout] [--json]
```

| Flag | Meaning | Default |
|------|---------|---------|
| `--data-dir` | The job's data directory. Required. | none |
| `--experiment` | Read this experiment's per-app error logs (`error_app_<i>.log`) instead of the job's Slurm logs. | the job's `slurm_output.log` and `slurm_error.log` |
| `--layout` | Print the `layout` record saved in the job's `crab_run.json` (where each group's nodes landed) instead of the logs. Cannot be combined with `--experiment`. | the job's `slurm_output.log` and `slurm_error.log` |
| `--json` | Print JSON instead of text. | off |

Each file is cut to its last 200,000 bytes, and the text output marks a cut. A job log that is not
written yet is reported as such, not as an error. With `--experiment`, an experiment folder with no
`error_app_<i>.log` files prints that nothing failed, and a folder that does not exist under `DIR`
is an error (exit 1).

With `--layout`, a job folder with no `crab_run.json`, or a file with no `layout` in it (the job used
no `layout` block), is a normal answer and exits 0. So does a file that is over 4,000,000 bytes, cannot
be read or is not a JSON object: the record is reported as missing, with the reason. The text output is
the record pretty-printed, or one line saying there is none.

With `--json`:

| Mode | Fields |
|------|--------|
| job logs | `data_dir`, and `stdout` and `stderr`, each with `path`, `exists`, `content` and `truncated`. |
| `--experiment` | `data_dir` (the experiment's folder) and `files`, one entry per error log: `app_id`, `path`, `exists`, `content` and `truncated`. |
| `--layout` | `data_dir`; `layout`, the record as the engine wrote it (`requested`, `groups`, `met`, `reasons`, `achieved`, `facts` and, for a random order, `seed`) or `null` when there is none; and `note`, `null` unless a `crab_run.json` exists but could not be used, then a sentence saying why. |

```bash
crab logs --data-dir data/leonardo/interference_2026-06-09_14-30-05-123456
crab logs --data-dir data/leonardo/interference_2026-06-09_14-30-05-123456 --experiment a2a_vs_g500
crab logs --data-dir data/leonardo/interference_2026-06-09_14-30-05-123456 --layout --json
```

See [Reading results](../using/results.md#read-from-the-command-line).

## `crab parse`

Runs a wrapper's parser on saved output, with the same checks a run uses.

```bash
crab parse [--stderr FILE] [--dir DIR] [--args ARGS] [--set KEY=VALUE ...] [--json | --check EXPECTED_JSON] WRAPPER OUTPUT
```

| Argument | Meaning | Default |
|----------|---------|---------|
| `WRAPPER` | The wrapper file. A relative path is looked up on the wrapper search path first (`local/wrappers/`, then `CRAB_PATH_WRAPPERS` or `wrappers/`); when nothing there matches, the file you typed is used, relative to the folder you run `crab parse` in. Required. | none |
| `OUTPUT` | A file holding the application's stdout. Required. | none |
| `--stderr` | A file holding its stderr. | none |
| `--dir` | The folder holding files the application wrote. | the folder of `OUTPUT` |
| `--args` | The app's `args` string from the config. | none |
| `--set` | An extra app config key, as `KEY=VALUE`. Repeatable. | none |
| `--json` | Print the rows as JSON. `--check` takes precedence. | CSV |
| `--check` | Compare the rows with this JSON list and exit 1 on a difference. | no comparison |

It prints the rows as CSV, or with `--json` as `{"rows": [...], "legacy_shape": false}`. With
`--check` it prints `ok: N rows match FILE` for a match, and lists the differences on stderr and
exits 1 otherwise. A parse error exits 2 with the reason.

```bash
crab parse myapp/myapp.py output.txt --args "-n 4" --json
crab parse myapp/myapp.py samples/example/stdout.txt --check samples/example/expected.json
```

See [Writing a wrapper](../extending/wrappers.md).

## `crab wrappers`

Lists, inspects, updates, tests and creates wrappers.

```bash
crab wrappers list [--json]
crab wrappers show [--json] [--source] RELPATH
crab wrappers status [--json]
crab wrappers pull [--json]
crab wrappers test [--strict] [--json] [APP ...]
crab wrappers new [--name NAME] [--local | --dir DIR] APP
```

| Subcommand | What it does |
|---|---|
| `list` | Every wrapper on the search path, and where its binary comes from: `config`, `receipt`, `path`, `missing`, or `error` when the lookup itself failed. Wrappers that cannot be loaded are listed with the error. |
| `show` | Describes one wrapper by its path under the wrappers folders (the first folder holding it wins; an old `suite/name.py` path resolves to the file's new group folder). Only files `list` shows qualify. Reports what it is (the module docstring, else the first paragraph of the nearest `README.md` under the wrappers folder, with its source), the declared metrics (name, unit, role, convergence flag), the executable and where its binary comes from, and, for a file committed in a git clone, that clone's commit and a GitHub URL to the file at it (null for the URL when `origin` is not on GitHub). `samples` lists the sample cases that name this wrapper (`name`, `args`, and `kind`: `rows`, `error` or `invalid`), and `local` is true when the file sits in `local/wrappers`, the first search folder. With `--source` the JSON also has `code`: `text` (at most 256 KiB, cut at the limit) and `truncated`; human output prints the text. A wrapper whose file is a symlink out of its folder is described but its source is refused. Exits 2 for an unknown wrapper, an absolute path, or a path with `..`. |
| `status` | Reports the shared wrappers clone (the folder `crab update` manages): its commit (with the commit's subject line) and branch, the tracked files with local edits (staged or not; untracked files are not listed), the commit GitHub's `origin` has for that branch (`git ls-remote`, 20 s timeout, never prompting for credentials), and `state`: `up to date`, `behind`, `ahead`, `diverged`, or `unknown` when the folder is not a clone, has no commits, or GitHub cannot be reached (`upstream.error` says why). It reads without writing and never fetches, so `behind` without counts means GitHub has commits this clone has not fetched; counts appear once the commit is local. `upstream.url` is the `origin` URL without any `user:password@` part. A detached HEAD is compared with `origin`'s HEAD. Exits 0 even when the folder is missing or GitHub is unreachable. |
| `pull` | Fast-forwards the shared wrappers clone with `git pull --ff-only`, or clones it when the folder is missing (the same code as the wrappers part of `crab update`). Reports `action` (`updated`, `up to date`, `cloned`) with the old and new commit; for a folder that is not a clone it reports `action: "skipped"` with a `detail` and exits 0. Exits 1, changing nothing, when tracked files have local edits or the pull fails (for example a diverged clone, or a detached HEAD, which is not on a branch). |
| `test` | Runs the sample cases (`<app>/samples/<case>/`) of the named apps, or of all apps, and compares each result with its `expected.json`. With `--strict`, a wrapper that no case covers fails unless `unverified.txt` in its folder lists it. Exits 1 on any failure. With `--json` it prints `results` (one row per case: `status`, `label`, `detail`, and `wrapper`, the wrapper's path under its folder, empty when `case.json` cannot be read) and `failed` (the count), and exits 0 even when cases fail; an unknown app still exits 2. |
| `new` | Creates `APP/NAME.py` (default name: the app), a README and a passing example sample, in the shared wrappers folder, in `local/wrappers/` with `--local`, or in `DIR`. |

| Flag | Subcommands | Meaning | Default |
|------|-------------|---------|---------|
| `--json` | `list`, `show`, `status`, `pull` | Print JSON instead of text. | off |
| `--strict` | `test` | Fail on wrappers with no sample unless `unverified.txt` lists them. | off |
| `--name` | `new` | The wrapper's file name. | the app name |
| `--local` | `new` | Create it in `local/wrappers/` (private, untracked). | the shared wrappers folder |
| `--dir` | `new` | Create it in this wrappers folder instead. | the shared wrappers folder |

`RELPATH` is a wrapper path relative to the wrappers folders, such as `blink/alltoall/a.py`. `APP`
is an app folder name, such as `hpl`; for `test`, name none to test every app.

```bash
crab wrappers list
crab wrappers new myapp --local
crab wrappers test myapp --strict
```

See [Writing a wrapper](../extending/wrappers.md).

## `crab receipts`

Manages benchmark [receipts](../extending/receipts.md). It has one subcommand, `set`.

### `crab receipts set`

Records where a benchmark's binary lives, without the interactive wizard.

```bash
crab receipts set --binary PATH [--pre-run CMD ...] [--launcher srun|mpirun] [--allow-missing] [--json] ID
```

| Argument | Meaning | Default |
|----------|---------|---------|
| `ID` | The wrapper's `benchmark_id`. Required. | none |
| `--binary` | A command name on `PATH` (stored as typed), or the full path to the executable. Required. | none |
| `--pre-run` | A command to run before each launch. Repeatable. | none |
| `--launcher` | `srun` or `mpirun`. Sets this benchmark's launcher kind, which overrides the preset's `launcher` for this benchmark. Any other value is refused. | the launcher of the setup recipe whose `benchmark_id` is `ID` (`mpirun` for `qe-v6` and `qe-v7`), else no override: the wrapper's `launcher_hint`, then the preset's launcher |
| `--allow-missing` | Record the path even if it does not exist here. Without it, a `PATH` that does not exist is refused. | off |
| `--json` | Print the saved receipt as JSON. | off |

It writes `local/receipts/ID.json`. The path is stored absolute: `~` is expanded and a relative
path is made absolute from the folder you run the command in, before the existence check. A
command name such as `xhpl` that is found on `PATH` is stored as typed; a name that is a file in the
current folder means that file. In a launcher line of several words, every path is made absolute.

```bash
crab receipts set mybench --binary /scratch/me/mybench/bin/mybench
crab receipts set mybench --binary /scratch/me/mybench/bin/mybench --launcher mpirun --json
```

See [Receipts](../extending/receipts.md#registering-an-installed-binary-with-crab-receipts-set).

## `crab presets`

Inspects presets. It has one subcommand, `show`.

### `crab presets show`

Explains one preset: the preset as CRAB will use it, the file each value came from, what is still
unset and what to write to set it.

```bash
crab presets show [--json] NAME
```

| Argument | Meaning | Default |
|----------|---------|---------|
| `NAME` | The preset to explain: a shared preset, one of your own, or a variant that extends one. Required. Tab-completes known presets. | none |
| `--json` | Print JSON instead of text. | off |

The text starts with the name, and `(extends <name>, ...)` when the preset is a variant. Then each
field follows with `(from <file>)`: the shared file, or the file of your overrides that last set
it. A list that several files built, such as `header`, names all of them. The next line is `needs
setup:` with what is unset, then the snippet to paste into `<overrides folder>/<name>.json`; when
nothing is unset it says so and names that file as the place for personal changes. `notes`, when
the preset has them, are printed after the fields.

With `--json` the answer is an object with these keys:

| Key | Meaning |
|-----|---------|
| `schema` | The `--json` contract version. |
| `name` | The preset name. |
| `preset` | The resolved preset, as an object. `extends` is not in it. |
| `sources` | Where each value came from, as file paths. The keys are a top-level field (`scheduler`), `env.<KEY>`, `sbatch --<option>`, `launchers.<kind>.<field>` and `launchers.<kind>.flags --<option>`. A value that several files built (`header`, `notes`, `launchers.<kind>.export`, flag items without `--name=value`) is a list of paths. |
| `extends` | The names the preset extends, nearest first; empty when it extends none. |
| `needs` | The unset marks, as labels (see [`crab info`](#crab-info)). |
| `notes` | The preset's `notes`; empty when it has none. |
| `override` | `path`, the file to write (`<overrides folder>/<name>.json`), and `snippet`, the override to put in it: the marked items when something is unset, otherwise `{"<name>": {}}`. |

Unlike `crab run`, it does not refuse a preset with an unset mark. An unknown name, an invalid
preset file or an old override file is an error: the message goes to stderr and the exit status is
1, or with `--json`, `{"schema": 2, "error": "..."}` on stdout and the same exit status.

```bash
crab presets show leonardo
crab presets show leonardo --json
```

See [Your overrides](../using/presets.md#your-overrides).

## `crab update`

Updates this install and its wrappers checkout. By default it goes to the release; `--head`
follows the branches instead.

```bash
crab update [--head | --to-release] [--json]
```

| Flag | Meaning | Default |
|------|---------|---------|
| `--head` | Follow the branch HEAD of both CRAB and the wrappers, not the release. For developers. | off |
| `--to-release` | Same as the default, kept so older scripts keep working. Cannot be combined with `--head`. | on |
| `--json` | Print the result as JSON. Both the `crab` and the `wrappers` block carry `ref`, `"release"` or `"head"`. | off |

- Release (the default). A checkout moves to the newest release tag of its line (`vX.Y.Z`, or
  `vX.Y.Z+sbatchman` on the SbatchMan line); with no tag at all it stays on its branch and
  fast-forwards it. The wrappers clone moves to the tag `vX.Y.Z` of the CRAB version the update
  ends on, so the two always match. The dashboard's installer runs `crab update --to-release`
  after cloning.
- Wrappers tag missing. If the wrappers repository has no tag `vX.Y.Z` yet, an existing
  wrappers clone stays where it is, the command prints `no wrappers tag vX.Y.Z yet, left at
  <commit>`, and it still succeeds (action `kept`). A wrappers clone made by this run reports
  `cloned` with the same line in its detail and stays on the default branch.
- `--head`. CRAB fast-forwards its branch (`git pull --ff-only`) and the wrappers clone runs
  `git pull --ff-only` on its checked-out branch. A wrappers clone a release update left on a tag
  goes back to the default branch first. A CRAB checkout left on a release tag by a release
  update is refused, before anything changes: run `git checkout <branch>` in the checkout, then
  `crab update --head`.
- Pip install. When CRAB was installed with pip or pipx there is no git checkout to move, so
  CRAB itself is left alone and the output says to run `pipx upgrade crab-hpc`. The wrappers
  clone under the install's home is still cloned or moved, to the tag of the installed version
  (or to the branch with `--head`). The `crab` block reads `"mode": "pip"` with a `hint`.
- Dependencies are reinstalled only when `pyproject.toml` changed. An old `crab` distribution
  (the name before `crab-hpc`) is uninstalled first.
- It stops without changing anything if tracked files have local edits, in the CRAB checkout or
  in the wrappers clone. Keep per-machine changes
  in `local/`. If the edited file is `config/presets.json` or `src/crab/presets.json`, which
  CRAB 1.2 removed because the presets moved to crab-wrappers, the message gives the steps to
  migrate it: put your changes as patches in `local/presets/<name>.json`, run `git checkout` on the
  edited file, then run `crab update` again.
- Presets. The shared presets are `presets/*.json` in the wrappers clone, so they move with it, to
  the tag of the CRAB version the update ends on (or to the branch with `--head`). A clone left on
  a tag from before presets moved has no presets until `crab update` moves it. Your own override
  files are not touched; see [Your overrides](../using/presets.md#your-overrides).
- The wrappers folder is cloned if it is missing, and left alone if it is part of the CRAB
  checkout or holds files of its own.

```bash
crab update
crab update --head
crab update --json
```

Progress output. `crab update`, `crab wrappers pull`, `crab wrappers status` and the first-use
wrappers clone show what they wait for on stderr, for example `Pulling updates: waiting for git
pull from <repository> (12 s, gives up after 120 s)`. On a terminal this is one line that updates
in place. When the output goes to a file or a pipe, you get one line at the start, then at 10 s, at
30 s and every 30 s after, and a closing line such as `Pulling updates: done in 41 s` when the step
took 2 s or more. With `--json` nothing extra is printed, so stdout stays JSON. The repository
address in the line never includes a user name or password. A git step gives up after 120 s (20 s
for the `crab wrappers status` check of GitHub).

## `crab probe`

Describes the node it runs on (GPUs, RDMA NIC ports, NUMA domains) as a preset
[`topology`](presets.md#topology) block. The block is built from Linux sysfs alone, so building it needs no vendor tool. A live run
(no `--sysfs`, no `--node-file`) on a node with NVIDIA GPUs also runs `nvidia-smi` to count the GPUs this
process sees, only to add a warning; without `nvidia-smi` the probe still works
and the block is the same. Run it on a compute node, inside an allocation: a login node has other hardware. Review what it prints, then
paste the block into a preset override.

```bash
crab probe [--sysfs DIR] [--node-file FILE] [--save] [--json]
crab probe --missing [-p PRESET] [--json]
crab probe --submit -p PRESET [--kind ID ...] [--dry-run] [--json]
crab probe --check (-p PRESET | --topology-file FILE) [--sysfs DIR] [--node-file FILE] [--json]
```

| Flag | Meaning | Default |
|------|---------|---------|
| `--sysfs DIR` | The sysfs root to read, for a copy of `/sys`. | `/sys` |
| `--node-file FILE` | Rebuild the block from a file saved with `crab probe --json`, without reading sysfs. Use it to build a block on another machine. | none |
| `--save` | Also keep the answer in the probe cache, `data/probes/<host>.json` under the CRAB root, where [`crab fabric --node`](#crab-fabric-node) finds it. The file also holds the time and the node's hardware profile (one `sinfo` call; left out when `sinfo` is missing), so the probe can stand in for other nodes of the same hardware. A failed write prints a message on stderr and does not fail the probe. | off |
| `--check` | Check this node against a topology instead of describing it (see [`crab probe --check`](#crab-probe-check)). | off |
| `--missing` | List the cluster's hardware kinds and which of them were measured (see [Measure a cluster](#measure-a-cluster)). Run it on a login node. | off |
| `--submit` | Submit one short job for each hardware kind that was not measured. Needs `-p`. | off |
| `--kind ID` | With `--submit`: measure this kind, by the id `--missing` prints. Repeat it for several. A kind named here is measured even if it already was. | every unmeasured kind |
| `--dry-run` | With `--submit`: print each job script and the node minutes, submit nothing and write nothing. | off |
| `-p`, `--preset` | With `--check`: the preset whose `topology` to check against. With `--missing` and `--submit`: the preset whose account and partition rules the jobs use. | none |
| `--topology-file FILE` | With `--check`: a topology block, or a `crab probe --json` file, to check against. | none |
| `--json` | Print `{"node": ..., "topology": ..., "warnings": [...]}` as JSON. `node` is the raw data and holds the hostname; `topology` does not. | off |

The raw `node` also carries detail for a view of the node's interior. The `topology` block does not use it,
and each key is left out when its source cannot be read:

- `cpu`: `model`, `sockets`, `cores_per_socket`, `threads_per_core` and `socket_cpulists` (the cores of each
  socket). The counts come from sysfs; the model name from `/proc/cpuinfo`, read only on a live run.
- `memory`: `total_kb` and `numa_kb` (per NUMA domain), from sysfs.
- `numa_distances`: for each NUMA domain, its distance to every domain (`node*/distance` in sysfs).
- `cpu.l3`: each level 3 cache once, with its `size_kb` and the `cpus` that share it.
- On each entry of `gpus` and `nics`, `pcie`: the link the device can train at, `gt_s` (GT/s for each lane)
  and `width` (lanes), from `max_link_speed` and `max_link_width`. The current values are not read: an idle
  device lowers them.
- `nvlink`, on a live run with NVIDIA GPUs: `nvidia-smi nvlink -s` as `gpu`, `links` (active links) and
  `gb_s` (GB/s of each link), one entry for each GPU and speed.
- `gpu_info` and `gpu_links`, on a live run on a node with NVIDIA GPUs and `nvidia-smi`: `gpu_info` lists each
  GPU's `index`, `name`, `memory_mib` and `pci` address; `gpu_links` is the `nvidia-smi topo -m` matrix
  (`NV#` for NVLink counts, `PIX`, `PXB`, `PHB`, `NODE`, `SYS` for PCIe distance) between GPUs and between
  GPUs and NICs, with the CPU and NUMA affinity of each GPU. A run with `--sysfs` or `--node-file` stays
  offline and has neither key. If `nvidia-smi` does not answer within 20 s they are left out and a warning
  says so.

What goes into the block:

- GPUs are the display and 3D controllers of NVIDIA, AMD and Intel (an Intel VGA device is an
  integrated GPU and is skipped), numbered in PCI bus order. When a node has GPUs of several vendors, the
  most common vendor is kept and the others are named in a warning.
- NIC ports are the active ports under `/sys/class/infiniband`, named as UCX names them
  (`mlx5_0:1`), with their NUMA domain, PCI slot (`card`), rate and link layer. A port that is not
  active is left out and named in a warning. Other NIC families (Slingshot `cxi`, for example) are not
  read.
- `near_gpu` and `dist` give each NIC its closest GPU and the distance class between them
  (`PIX`, `PXB`, `PHB`, `NODE` or `SYS`). They are left out when the PCI
  tree is not visible (some virtual machines and containers hide it), and a warning says so. The classes
  are worked out from the PCI tree, not read from `nvidia-smi`. On a GPU node with four GPUs and four
  InfiniBand ports all 16 pairs matched `nvidia-smi topo -m`; other layouts have not been compared yet.
- `nic_env` is set to `UCX_NET_DEVICES` when NIC ports were found. Change it if the stack selects NICs
  in another way.

On a live node (no `--sysfs` and no `--node-file`) it also warns, in the text output and under `warnings`
in `--json`:

- when `SLURMD_NODENAME` does not name this host. Slurm sets it for the tasks it starts, so its absence
  means the command probably describes a login node. It is a doubt, not a verdict: probing by ssh into an
  allocated node, or on a workstation without Slurm, triggers it too, and the command does not exit
  non-zero for it;
- when `nvidia-smi` sees a different number of GPUs than sysfs lists. A Slurm job that asked for part of
  the node sees only its own GPUs while sysfs lists them all, so with fewer visible, probe on a
  whole-node allocation. With more visible, the block is missing some.

Exit codes: 0 on a valid block, also for a node with no GPU or no active port, which is a valid thing to
describe (a warning names it); 1 when the sysfs folder or the node file cannot be read or does not
parse, with a one-line message; 2 for bad arguments. `--check` exits 1 on any problem.

### Measure a cluster

The dashboard can only draw the inside of a node that was measured, or one the site's documentation
describes. A *hardware kind* is every node with the same CPUs, memory, GRES and features; a saved
probe of one node stands for its kind. There are three ways to get one:

1. **Nothing to do.** When a CRAB job starts on Slurm, before its first application, it probes one node
   of each kind of the job that has no saved probe yet: `srun --overlap --jobid JOB -w NODE -N1 -n1
   timeout -k 2 20 python -m crab probe --json` (`--overlap` shares the job's resources, `-w NODE` picks
   the node, `-N1 -n1` is one task, `timeout -k 2 20` ends it after 20 s and kills it 2 s later). No new probe starts after 30 s. It
   logs one line and never fails the run. A probe from a job that was not given every GPU of the node is
   not saved. Set `global_options.measure_nodes` to `false` to turn it off.
2. **`crab probe --submit`** submits the jobs for the kinds nobody ran on (see the end of this section).
3. **`crab probe --save`**, run by hand on a node.

`crab probe --missing` lists the kinds:

```text
$ crab probe --missing -p mylab
3b1f0c9a  180 nodes  64 CPUs, 250 GB  measured on node0012, 2026-03-01T10:00:00Z
7d22a4e1  16 nodes  128 CPUs, 500 GB, 4 x a100  not measured; e.g. node0181 (idle)
1 kinds not measured: crab probe --submit -p PRESET
```

A kind counts as measured when the cache holds a probe of the same kind, of one of its nodes, or of a
node with the same CPUs, memory and GRES but other features (the line says so). With `--json` the answer
is `{"schema", "available", "kinds", "missing"}`; each kind has `id`, `key`, `cpus`, `memory_mb`, `gres`,
`gpus`, `gpu_type`, `features`, `partitions`, `nodes` (how many), `state` (`"measured"`, `"queued"` when
its probe job is in the queue, or `"missing"`), `measured` (`host`, `probed_at`, `other_features`), `job`,
`example` (a node to measure, `null` when every node of the kind is closed to you or down) and
`example_idle`. A site that hides node details, or a local preset, gives `available: false` and a `note`.

`crab probe --submit -p mylab` submits one job for each kind in state `missing`: one whole node
(`--exclusive`, plus `--gres=gpu:N` on GPU nodes) for 2 minutes (`--time=00:02:00`), named
`crab_probe_<id>`, pinned with `--nodelist` to an idle node of the kind (or one that will free up). It
runs `crab probe --json --save` and is written and submitted the way CRAB submits a run, with its script
and logs under `data/probes/jobs/`. The preset's `header` and its account and other `sbatch` directives
are used; those that set the job's size, time, memory, placement or name are dropped. If the preset's
partition does not hold the node, the job names a partition that does and that a plain `sinfo` shows you,
and drops the preset's QOS. A kind with a probe job already queued, or with no node open to you, is
skipped and the output says why. The cost is at most 2 node minutes for each job.

```bash
crab probe --submit -p mylab --dry-run   # print the scripts and the node minutes, submit nothing
crab probe --submit -p mylab             # submit them
```

`-p mylab` names the preset. `--submit --json` answers `{"schema", "dry_run", "jobs", "skipped",
"node_minutes"}`: each job has `kind`, `node`, `partition` (`null` when the preset's or the default one
serves), `job_id` and, on a dry run, `script`; each skipped kind has `kind` and `reason`.

### `crab probe --check`

Placement trusts a preset's `topology`, and facts go stale: a port goes down, a node loses a GPU, a job
holds two of the four GPUs. UCX and CUDA only warn about such things, so `--check` fails instead. It reads
this node and compares it with the topology of a preset (`-p`) or of a file, and exits 1 after naming each
thing that does not hold:

- a NIC port of the topology that is missing, not active, or in another PCI slot;
- a different number of GPUs, or a GPU in another PCI slot;
- fewer GPUs visible to the job than the topology lists (`nvidia-smi -L`), which is what a Slurm job
  that asked for part of the node sees; the message says to ask for the whole node;
- NUMA domains that differ from the topology's.

```text
$ crab probe --check -p mylab
problem: mlx5_2:1 is not active (1: DOWN)
```

With `--node-file`, the node is read from a saved `--json` file, and the job-level checks (visible GPUs,
allowed cores) are skipped because they describe a running job.

## `crab worker` (internal)

Hidden subcommand executed *by the generated Slurm job* on the compute nodes: the second phase of
the [two-phase model](../concepts/architecture.md#the-two-phase-execution-model). It reads the
config the orchestrator wrote into the work directory and runs the experiments.

```bash
crab worker --workdir <dir> [--log-level LEVEL]
```

| Flag | Meaning | Default |
|------|---------|---------|
| `--workdir` | The prepared work directory. Required. | none |
| `--log-level` | Log verbosity, as for `crab run`. | `INFO` |

!!! danger "Do not run `crab worker` by hand"
    It is invoked automatically inside the batch job and expects a fully prepared work directory
    (`config.json` + `environment.json`) and an allocation. It is hidden from the command list and
    is not a user-facing command.
