# Configuration schema

This is the complete reference for a CRAB experiment config: the JSON file you pass to
`crab run`. It is [system-independent](../concepts/system-dependent-vs-independent.md): the same
file runs on any cluster by selecting a different preset.

For the conceptual walkthrough of writing one, see
[Writing experiment configs](../using/writing-configs.md). It is the exhaustive field list.

## The experiment hierarchy

A run config describes a small nesting of levels. From outermost to innermost:

```text
Job: one `crab run`: one config file → one Slurm job → one output directory
│     (named by global_options.name)
├─ Experiment "baseline"          an entry in `experiments`; experiments run sequentially
│    ├─ Run 1, Run 2, …           repetitions (minruns…maxruns), for statistical convergence
│    └─ apps 0, 1, 2, …           entries in `apps`; all run concurrently within each run
└─ Experiment "with_aggressor"
     └─ …
```

| Level | Where it lives | Notes |
|-------|----------------|-------|
| [Job](../glossary.md#job) | the whole config file | One `crab run` = one Slurm job = one `data/<system>/<name>_<timestamp>/` directory. Named by `global_options.name`. |
| [Experiment](../glossary.md#experiment) | a key under `experiments` | Run one after another, in sorted key order. Has its own `apps`; can override options via `local_options`. |
| [Run](../glossary.md#run) | runtime only (not in the JSON) | One repetition of an experiment. Repeated until `minruns` runs succeed (at most `maxruns` runs), stopping early on convergence. |
| [Application](../glossary.md#application) | a key under an experiment's `apps` | The processes launched concurrently within each run. |

!!! note "Runs and apps are orthogonal"
    Each *run* executes all of the experiment's *apps* once, together; runs are repetitions for
    statistics, apps are the concurrent workload measured in every run. A 3-app experiment with
    10 runs launches those 3 apps together, ten times.

## Top-level shape

A config has two main top-level keys, `global_options` and `experiments`, and an optional
`schema_version`.

```json
{
  "schema_version": 2,
  "global_options": { ... },
  "experiments": {
    "experiment_name": {
      "description": "...",
      "local_options": { ... },
      "apps": { ... }
    }
  }
}
```

`schema_version` names the format of the file. The dashboard writes `2`. A config without it, or
with `1`, is read the same way. A config with a version newer than the installed CRAB understands
is refused before anything runs, with a hint to run `crab update`.

!!! note "Checked before anything runs"
    Values CRAB would otherwise misread are errors before the job starts: `convergeall`,
    `retain_files`, `save_app_output` and `collect` must be `true` or `false` (the strings `"true"` and `"false"` are
    accepted too), `outformat` must be `csv`, `layout` must be a valid block with its `groups`,
    `order`, `cores` and other keys (see [Layout](#layout)), and every app needs a `path`.
    `allocation` in `global_options` or an experiment's `local_options`, the app key `partition`,
    and the old flat allocation keys (`allocationmode`, `partitionsplit`, `partitionlayout`,
    `allocationsplit`) are refused with the equivalent `layout` form; see [Layout](#layout).

    The launcher options and the preset are checked too. These are errors:

    - `launcher` is not `srun`, `mpirun` or `direct`, or `launcher_flags` is not a list of strings;
    - `sbatch_directives`, or the preset's `sbatch`, set `nodes`, `N`, `ntasks-per-node`, `ntasks`
      or `n`, which CRAB sets itself from `numnodes` and the apps' `ppn`;
    - a `ppn` (in `global_options`, `local_options` or an app) that is not a positive integer;
    - the `srun` launcher on a preset whose scheduler is `local` ("the srun launcher needs a Slurm
      preset");
    - the `direct` launcher with `numnodes`, or the `ppn` of any app, greater than 1 ("the direct
      launcher runs a single process");
    - `numnodes` greater than the number of hosts of a `local` preset.

    `sbatch_directives` on a `local` preset only log a warning: the local scheduler ignores them.

    Some other patterns only get a warning in the log: layout group shares that sum to less than
    100, an app with `collect: true` and an `end` of `"f"` or a number (see
    [`end`](#the-apps-block)), `numnodes`, `walltime` or `sbatch_directives` inside an
    experiment's `local_options`, and any experiment key other than `description`,
    `local_options` and `apps`.

!!! note "Legacy single-experiment form"
    A config can instead use a top-level `applications` block in place of `experiments`. CRAB
    wraps it automatically into a single experiment named `default_ex`. Write new configs with the
    explicit `experiments` form.

## `global_options`

Settings applied to the whole run. An experiment can override most of these in its own
`local_options` (see [Per-experiment overrides](#per-experiment-overrides-local_options)).

| Key | Type | Default | Meaning |
|-----|------|---------|---------|
| `numnodes` | int | required; sum of `layout.groups` when every group gives `nodes` | Total nodes: allocated for the Slurm job, or the first `numnodes` hosts of a local preset. When every group in `global_options.layout` gives `nodes`, it is optional and defaults to their sum; with a `share` group it is required. |
| `ppn` | int | `1` | Ranks per node, for every app that does not set its own. Drives the launcher's total task count. See [Ranks per node](#ranks-per-node-ppn). |
| `measure_nodes` | bool | `true` | Before the first application of a Slurm job, probe one node of each hardware kind of the job that has no saved probe, for the dashboard (see [Measure a cluster](cli.md#measure-a-cluster)). It costs a few seconds once per kind and never fails the run. `false` turns it off. |
| `name` | string | `""` | Human-readable run name; prefixes the output directory (`<name>_<timestamp>`). |
| `datapath` | string | `<CRAB_ROOT>/data` | Root directory for results. `~` and `$VAR` are expanded; a relative path is relative to CRAB's home (the repository root in a checkout), not to the folder you run `crab` from. |
| `layout` | object | none | Named node groups and where their hosts sit, plus `order`, `cores` and switch rules. Without any layout, each chain head gets an even, disjoint, linear block of nodes. See [Layout](#layout). |
| `minruns` | int | `10` | Minimum successful runs before convergence is checked. A failed run does not count. |
| `maxruns` | int | `20` | Hard cap on runs, failed ones included. |
| `timeout` | float | `1200.0` | Wall-clock budget for the experiment, in seconds. |
| `convergeall` | bool | `false` | If true, every metric must converge; otherwise only metrics flagged `conv` in the wrapper. |
| `alpha` | float | `0.05` | Confidence-interval significance level. |
| `beta` | float | `0.05` | Convergence threshold: CI width must be smaller than `beta × mean`. |
| `outformat` | `csv` | `csv` | Output file format. `csv` is the only format. |
| `retain_files` | bool | `true` | Keep per-run working directories. If `false`, successful runs' scratch dirs are deleted. It does not touch the saved app output (`save_app_output`) nor the artifacts a wrapper asked to keep. |
| `save_app_output` | bool | `true` | Save each app's stdout and stderr for every run, successful or failed, to `<experiment>/logs/run_<n>/app_<i>.out` and `app_<i>.err` (UTF-8). Both files exist for an app that ran, even when empty; an app that did not run gets none. A write error is logged and does not fail the run. `false` saves nothing. Needs the CRAB release after 1.5.1: an older CRAB ignores the option and does not save the output. |
| `tags` | string | `none` | Free-form label recorded in the run registry (`metadata.csv`). |
| `launcher` | string | the preset's `launcher` | How each application starts: `"srun"`, `"mpirun"` or `"direct"`. See [Presets](presets.md). |
| `launcher_flags` | list of strings | the preset's flags for that launcher | Replaces the preset's flags for the chosen launcher; `[]` means no extra flags. |
| `walltime` | string | `00:10:00` | The job's time limit, in the formats of Slurm's `--time`. Under Slurm it is the base `--time` value (overridable via `sbatch_directives`). Under a local preset CRAB enforces it itself and ends the job `TIMEOUT`; see [Running without Slurm](../using/running-without-slurm.md#walltime). |
| `extrainfo` | string | `job` | Short token used to build the Slurm job name. |
| `sbatch_directives` | list \| dict | `[]` | User Slurm directives. See [sbatch directives](#sbatch-directives). |

!!! info "Launcher options"
    `launcher` and `launcher_flags` can also be set per experiment in `local_options`. The
    launcher kind of each app is the first of these that is set:

    1. the benchmark's [receipt](../extending/receipts.md) `launcher_override`;
    2. the experiment's `launcher` option;
    3. the wrapper's `launcher_hint` (see [Writing a wrapper](../extending/wrappers.md)), for a
       program that only works with one launcher;
    4. the preset's `launcher`.

    When the receipt or the wrapper's hint chose a kind other than the preset's, the flags come
    from the preset, not from `launcher_flags`. A hint of `srun` is ignored under a local preset.

### Ranks per node (`ppn`)

`ppn` is the number of ranks an app starts on each of its nodes. It is a positive integer and can
be set in three places; the most specific one wins, and without any the app gets `1`:

1. the app's own `ppn` (in its entry of `apps`);
2. the experiment's `local_options.ppn`;
3. `global_options.ppn`.

So a victim with one rank per node can share its nodes with an aggressor that runs several:

```json
"global_options": { "numnodes": "4", "ppn": "1", "layout": { "groups": { "all": { "nodes": 4 } } } },
"experiments": {
  "pair": {
    "apps": {
      "0": { "path": "blink/alltoall/alltoall_comm_only.py", "collect": true },
      "1": { "path": "blink/alltoall/alltoall_comm_only.py", "end": "f", "ppn": "8" }
    }
  }
}
```

An app's total ranks are its `ppn` times the number of nodes it runs on.

The batch job's `--ntasks-per-node` is the largest per-node load over the experiments, which
CRAB computes: on each node, apps that share it add up, and apps that start after another one on
its nodes (`start: "sN"`, see [Scheduling](#scheduling-start-and-end)) count once per chain, at
the chain's largest `ppn`. Experiments run one after the other, so the job takes the largest of
their loads. It cannot be set by hand: `--ntasks-per-node` in `sbatch_directives` is an error (see
[sbatch directives](#sbatch-directives)). When the load cannot be worked out (for example
`numnodes` is missing), CRAB uses `global_options.ppn`.

What is recorded. The `ppn` column of `metadata.csv` holds the experiment's value
(`local_options.ppn` if set, else `global_options.ppn`). Each app's own `ppn` and its `env` are in
the job's `crab_run.json`, under `launches`, so the results show what each app ran with; see
[What a run records about its launches](../using/running-without-slurm.md#what-a-run-records-about-its-launches).

### Layout

A `layout` block in `global_options` names node groups, places their hosts and maps apps to them. To pick a group's nodes on a map in the dashboard, see [Choose nodes for a layout group](../using/choosing-nodes.md).
Without a `layout` anywhere, each chain head gets an even, disjoint, linear block of the job's
nodes, in app order: with 4 nodes and three apps where app 1 starts after app 0, apps 0 and 1 get
the first 2 nodes and app 2 gets the last 2. An app that would get 0 nodes is refused.

| Key | Type | Default | Meaning |
|-----|------|---------|---------|
| `groups` | object | required | Named node sets, group name to group object. Each group gives exactly one of `nodes` or `share`, and optionally `switch`, `within` or `hosts`. |
| `switches` | object | `{}` | Distance rules between switch labels, label to `{ "from": "<label>", "distance": "near" | "far" }`. See [Switch labels](#switch-labels). |
| `order` | string | `"linear"` | How groups get hosts when no group has a switch label or `within`: `"linear"` (contiguous blocks in group order), `"interleaved"` (round-robin), or `"random"` (shuffled node list, then linear). |
| `seed` | int | none | Integer seed for the shuffle with `order: "random"`; allowed only there. Without it CRAB draws one for each experiment and records it. See [Repeating a random layout](#repeating-a-random-layout). |
| `stride` | int | `1` | Nodes per turn with `order: "interleaved"`, at least 1; allowed only there. |
| `cores` | string | `"disjoint"` | How co-running apps on shared nodes use cores: `"disjoint"` or `"shared"`. See [Shared nodes](#shared-nodes). |
| `strict` | bool | `true` | When a switch label, `within`, distance rule or fixed host is not met: `true` refuses the job before any experiment runs; `false` runs on the best placement and records the gap. |
| `idle_wait` | number | `60` with switch labels or `within`, `0` otherwise | Minutes to wait for the nodes picked by a switch layout to be idle before submitting. `crab run --idle-wait` overrides it for one run. Only a Slurm job whose layout uses switch labels or `within` waits. |

A group object has these keys:

| Key | Meaning |
|-----|---------|
| `nodes` | Positive integer number of nodes for the group. |
| `share` | Percentage greater than 0 and at most 100. Groups with `nodes` are taken first; `share` groups split the nodes left by the largest-remainder method. Shares sum to at most 100; a sum under 100 logs a warning and leaves the remaining nodes idle. Give exactly one of `nodes` or `share`, not both. |
| `switch` | Switch label of the group, a non-empty string such as `"switch1"`; see [Switch labels](#switch-labels). |
| `within` | `"near"`: all of the group's hosts sit under one switch one level up from the leaves, on any number of leaves; see [Switch labels](#switch-labels). Needs switch facts. Not with `switch` or `hosts`. |
| `hosts` | List of literal host names for the group. Use with `nodes` (its length must equal `nodes`), not with `share`. The group gets those hosts, and a host the job does not have is an unmet rule; this ties the config to those host names. |

When every group uses `nodes`, `numnodes` is optional and defaults to their sum; when given it
must equal the sum. When any group uses `share`, `numnodes` is required and the shares split it
after the fixed groups.

Apps pick groups with `on`, a non-empty list of group names from the layout, without repeats. The
app gets the hosts of its groups in the order it names them, without duplicates. An app without
`on` gets every group. Apps whose groups overlap share those nodes, and CRAB treats them as
co-running on them. `on` without a layout is refused, as is `on` on an app that starts after
another (`start: "sN"`): a chained app inherits the nodes and groups of its head, transitively.

Two apps on disjoint halves:

```json
{
  "global_options": {
    "numnodes": "8",
    "layout": {
      "groups": { "victim": { "share": 60 }, "aggressor": { "share": 40 } }
    }
  },
  "experiments": {
    "pair": {
      "apps": {
        "0": { "path": "blink/alltoall/alltoall_comm_only.py", "on": ["victim"] },
        "1": { "path": "blink/alltoall/alltoall_man.py", "on": ["aggressor"] }
      }
    }
  }
}
```

Two apps sharing all nodes, each with its own cores (set `cores: "shared"` to let them overlap):

```json
{
  "global_options": {
    "numnodes": "4",
    "layout": {
      "groups": { "all": { "nodes": 4 } },
      "cores": "disjoint"
    }
  },
  "experiments": {
    "co_run": {
      "apps": {
        "0": { "path": "blink/alltoall/alltoall_comm_only.py", "collect": true, "end": "" },
        "1": { "path": "blink/alltoall/alltoall_man.py", "end": "f", "ppn": 7 }
      }
    }
  }
}
```

Both apps omit `on`, so both get the `all` group.

A victim and an aggressor sharing one node across two switches: group A sits on `switch1`, groups
B and C on `switch2`, and each app takes A plus one of the others.

```json
{
  "global_options": {
    "numnodes": "3",
    "layout": {
      "groups": {
        "A": { "nodes": 1, "switch": "switch1" },
        "B": { "nodes": 1, "switch": "switch2" },
        "C": { "nodes": 1, "switch": "switch2" }
      },
      "switches": { "switch2": { "from": "switch1", "distance": "near" } },
      "strict": true
    }
  },
  "experiments": {
    "shared_node": {
      "apps": {
        "0": { "path": "blink/alltoall/alltoall_comm_only.py", "on": ["A", "B"] },
        "1": { "path": "blink/alltoall/alltoall_man.py", "end": "f", "on": ["A", "C"] }
      }
    }
  }
}
```

App 0 gets the A and B hosts, app 1 gets the A and C hosts, so they co-run on the one node of A.
Both apps get two nodes, and the distance rule places `switch2` next to `switch1`; see
[Switch labels](#switch-labels).

### Experiment-level layout

An experiment can set `local_options.layout` to re-split the job's nodes for that experiment. That
layout replaces `global_options.layout` when there is one (the merge is shallow) and sizes its
groups from the job's `numnodes`. It takes `groups` with `nodes` or `share`, `order`, `seed`,
`stride`, `cores` and `strict`. It refuses `switches`, `idle_wait`, a group's `switch`, a
group's `within` and a group's `hosts`, with a message that says they are only allowed in `global_options`: those pick
which cluster hosts the job gets, and nodes are picked once before submit. App `on` names groups
of the experiment's own layout.

### Switch labels

A group's `switch` is an abstract label, not a device name. The same label means one leaf switch,
different labels mean different leaves, and a group with no label can sit anywhere. A group with
`hosts` names fixed hosts instead; they must be in the job's node list. Among placements that
satisfy the rules, CRAB picks the most compact: leaves under the lowest shared switch first.
Groups with no label take the remaining hosts, nearest to the labelled leaves.

A group's `within: "near"` keeps its hosts under one switch one level up from the leaves (a "cell"
on a three-level fabric) without naming a leaf: the group can have any number of leaves, and
CRAB fills one leaf after another. It is the way to ask for a whole cell, since a label is one
leaf. Two `within` groups can share a cell or sit apart; a group no cell can hold is unmet. It cannot
be combined with `switch` or `hosts`, and on a two-level fabric or a preset map every placement
meets it.

```json
"layout": { "groups": { "all": { "nodes": 8, "within": "near" } } }
```

`switches` holds optional distance rules between two labels:

| Key | Values |
|-----|--------|
| `from` | A label used by a group. |
| `distance` | `"near"` asks for two leaves one switch apart; `"far"` asks for the fabric's largest distance, at least 2. |

Every label named in a rule must be used by some group, and the two labels of a rule must differ.
Without a rule, CRAB still prefers the nearest valid placement. A distance the fabric cannot
offer is refused with `strict: true` (the default), or accepted with `strict: false`, which runs on
the best placement and records why the request was not met.

Switch facts come from the scheduler's switch tree (`scontrol show topology` under Slurm), when it
lists every job node, else from the preset's [`switches` map](presets.md#switches). Without either,
a layout with switch labels or `within` is refused with a message naming the missing source; counts and
orders still work. A preset map holds only leaf labels, so different labels are one switch apart:
it supports `near`, not `far`.

Under Slurm, a job-level layout with switch labels or `within` picks its hosts before submit from the usable
nodes, idle ones first and otherwise the hosts that free first, and submits an explicit
`--nodelist`. A `--nodelist` or `--switches` written in `sbatch_directives` leaves the choice to
Slurm. At job start CRAB maps the hosts the job got back to groups by the same rule and checks
the labels and `within` groups. A group with `hosts` gets those hosts when the job has them; a host the job lacks is
an unmet rule.

### Fabric hints in a preset

Two optional preset keys tell the dashboard how to draw the machine. They change no placement and
no job: they only add to what `crab fabric` prints. Slurm prints only a containment tree, so a
link or a torus position is declared here, never measured.

| Preset key | Values |
|------------|--------|
| `fabric_hint` | `"tree"` (the default), `"dragonfly"` or `"torus"`; any other value is refused when the preset loads. |
| `fabric_torus_dims` | The grid as 1 to 6 positive integers (a ring is 1, a 3D torus 3). Required with `"torus"`, refused without it. |
| `fabric_torus_wrap` | Whether the axes close into a loop: `true` (the default), `false` for a mesh, or one boolean per axis, e.g. `[true, false, true]`. Only with `fabric_torus_dims`. |

```json
{
  "scheduler": "slurm",
  "fabric_hint": "torus",
  "fabric_torus_dims": [8, 8, 4]
}
```

With `"dragonfly"`, `crab fabric` adds one global link between every two top-most groups of the
tree. With `"torus"` it gives each host a grid position, row-major in host order; dims that hold
fewer slots than the fabric has hosts are an error. See
[`crab fabric`](cli.md#declared-layout) for the payload keys.

### Admin link loads

An administrator who can read the switch counters can publish them for the dashboard. The preset
names the file in one optional key:

| Preset key | Values |
|------------|--------|
| `fabric_counters` | The path of the admin file, on the cluster. A leading `~` is expanded. A value that is not a non-empty string is refused when the preset loads. |

```json
{
  "scheduler": "slurm",
  "fabric_counters": "/shared/crab/fabric-counters.json"
}
```

[`crab traffic`](cli.md#crab-traffic) reads the file on every call and passes its links on. The file
is JSON, written by a job the administrators run (CRAB never writes it):

```json
{
  "generated_at": "2026-01-01T00:00:00Z",
  "links": [
    { "a": "sw0029", "b": "cell001", "load": 0.35, "xmit_wait": 120 },
    { "a": "cell001", "b": "top", "load": 0.62 }
  ]
}
```

| Field | Meaning |
|-------|---------|
| `generated_at` | When the file was written, ISO 8601. A time without a zone is read as UTC. A file older than 10 minutes, or without a usable time, is marked stale (`links_stale`); its links are still passed on. |
| `links` | The links. Each needs `a` and `b`, non-empty text naming the two ends (a group id of `crab fabric`, or a switch name), and `load`, a number from 0 (idle) to 1 (saturated). `xmit_wait` is optional: the link's congestion counter rate, a number of 0 or more. |

A link that does not meet this is skipped, and one note counts how many. A missing, unreadable,
oversized (over 8 MiB), malformed file, or a path that is not a regular file (a directory or a
pipe), gives a note and no links: it never fails the command.

### Repeating a random layout

Without a `seed`, CRAB draws one for each experiment when it sets the experiment up, uses it for
the shuffle, and records it. A `seed` you give is used as given. All the runs of an experiment use
the same layout: it is computed once per experiment, not once per run.

The seed and each app's nodes are in the job's `crab_run.json`, under `allocations`, and the run
log prints them (`Allocation: random, seed 123456`, then one `App <id>: <nodes>` line per app); see
[`crab_run.json`](../using/results.md#crab_runjson). The `seed` column of `metadata.csv` holds the
experiment's random-layout seed. To repeat a layout, put the recorded seed into the experiment's
`layout` and run on the same node list:

```json
"layout": { "groups": { "a": { "share": 50 }, "b": { "share": 50 } }, "order": "random", "seed": 123456 }
```

What `crab_run.json` records. Each experiment's entry under `allocations` holds `mode` (the
layout's `order`, or `"layout"` when a job-level switch layout placed its hosts), `seed` when the
mode is `random`, and each app's `nodes` under `apps`, keyed like `launches`. A job-level `layout`
also writes a top-level `layout` block once: `requested` (the block as written), `groups` (group
name to hosts), `met`, `reasons`, `achieved` (each host with its leaf switch and the next switch
up, and the distance between each pair of labels), `facts` (`"slurm"`, `"preset"` or `null`,
where the switch facts came from) and `seed` when a random order ran. A strict layout whose
placement is not met writes this block to `crab_run.json` before the job stops.

### Shared nodes

Apps share nodes when their groups overlap: they name the same group in `on`, or they omit `on`
so each gets every group. Apps whose nodes overlap run on the same hosts, which measures
interference inside a node: they compete for memory bandwidth, caches and the network card.
`layout.cores` says how they share the cores:

| `cores` | Behaviour |
|---------|-----------|
| `"disjoint"` (default) | Apps on the same nodes run on different cores. |
| `"shared"` | Apps can run on the same cores, so the result measures how the operating system schedules them as much as the hardware. CRAB warns about it. |

`cores` is one key for the whole layout, whether it is in `global_options` or an experiment's
`local_options`. A chained app (`start: "sN"`) runs on its head's nodes and cores. The allowed
values are `"disjoint"` and `"shared"`; any other value is refused before submit.

Which cores each app gets. CRAB decides this before the job starts, from the apps' [`cpus`
lists](#core-lists-and-environment-per-app-cpus-and-env) and the layout's `cores`:

- An app with `cpus` is bound to exactly those cores, on every host it runs on.
- With `cores: "disjoint"` on a local preset, apps that have no `cpus` are split
  automatically. In app order they get consecutive blocks of `ppn` cores that no other app of the
  group uses, counted from core 0 of the host and skipping the cores that some `cpus` list
  names. A host's core count is the one in the preset's `hosts`, or this machine's CPU count for a
  bare `localhost`; with several hosts the smallest count is used. CRAB warns that this split
  ignores NUMA and NIC locality: set `cpus` per app to control it.
- With `cores: "shared"`, nothing is split. An app with `cpus` is still bound to them, and the
  lists can overlap. An app without `cpus` is left unbound (`mpirun` is told not to bind it), so
  that two launches do not both pile onto the first cores of the node.
- Under Slurm there is no automatic split: the `srun` launcher gives each app its own cores with
  the flags in [Shared nodes under `srun`](#shared-nodes-under-srun).

Binding to a `cpus` list is done by the `mpirun` and `srun` launchers (the exact flags are in the
[presets reference](presets.md#the-mpirun-launcher)). The `direct` launcher does not bind.

#### Shared nodes under `srun`

An app that shares nodes with another app and runs at the same time is started with explicit step
flags. Without them, each `srun` step would ask for the job's whole task budget and Slurm would
run the steps one after the other, with no error. The flags depend on the cores setting:

| Core setting | Flags added to the app's `srun` line |
|---|---|
| `cores: "disjoint"`, no `cpus` | `--exact --mem=0 --cpu-bind=verbose,cores` |
| `cpus` given | `--overlap --cpu-bind=verbose,map_cpu:<cpus>` |
| `cores: "shared"`, no `cpus` | `--overlap --cpu-bind=verbose,none` |

All three also get `--ntasks-per-node=<the app's ppn>`. Notes:

- `verbose` makes `srun` print each rank's CPU mask into the app's log, so you can check where
  the ranks ran.
- Apps that do not share nodes keep the plain `srun` line, with two exceptions: an app with
  `cpus` is bound to them (`--cpu-bind=verbose,map_cpu:<cpus>`, without `--overlap`), and an app
  whose `ppn` differs from the job's `--ntasks-per-node` gets `--ntasks-per-node=<its ppn>`.
- `--exact --mem=0` gives each such app its cores and the node's memory, so it overrides a
  `--mem` or `--mem-per-cpu` in the `srun` flags.
- CRAB's binding replaces any `--cpu-bind` in `launchers.srun.flags` or `launcher_flags` for the
  apps it binds. The pre-submit check warns about it, so it shows when you submit.
- `cpus` under Slurm needs `--exclusive` among the `sbatch_directives` or the preset's `sbatch`;
  see the `cpus` errors in
  [Core lists and environment per app](#core-lists-and-environment-per-app-cpus-and-env).
- `mpirun` is unchanged: it binds as described in the
  [presets reference](presets.md#the-mpirun-launcher).

These are errors, reported before anything is submitted:

- two apps that run on the same nodes at the same time, with `cores: "disjoint"`, whose `cpus`
  lists share a core (the message names the core); give each its own cores or set `cores` to
  `"shared"`;
- apps without `cpus` that need more cores than the host has left, with `cores: "disjoint"` on a
  local preset (for example three apps with `ppn` 8 on a host of 16 cores): lower `ppn`, use
  fewer apps, or set `cpus`;
- `cpus` under Slurm when `--exclusive` is not among the `sbatch_directives` or the preset's
  `sbatch` (without it the cores are not yours alone);
- under Slurm, apps that share nodes with `cores: "disjoint"` where some set `cpus` and others do
  not (the message names the apps without): an `--overlap` step does not reserve its cores, so a
  step without `cpus` could be given them; set `cpus` on every app of the group, or on none.

## `experiments`

A dictionary mapping an experiment name to its definition. Experiments run sequentially, in
sorted key order.

| Key | Type | Meaning |
|-----|------|---------|
| `description` | string | Optional free-text note (stored in the run's `config.json`). |
| `local_options` | object | Per-experiment overrides of `global_options` (see [Per-experiment overrides](#per-experiment-overrides-local_options)). |
| `apps` | object | The applications to run concurrently in this experiment. |

### Per-experiment overrides (`local_options`)

Any `global_options` key can be repeated in an experiment's `local_options`; the experiment's
value wins for that experiment (the framework merges `{**global, **local}`). Use this to vary,
say, `layout`, `ppn` or `timeout` between experiments in the same run.

An experiment's `layout` replaces the job's layout and re-splits the job's nodes for that
experiment. It takes groups with `nodes` or `share`, `order`, `seed`, `stride`, `cores` and
`strict`; it refuses the job-level `switches`, `idle_wait`, group `switch` and `hosts`; see
[Experiment-level layout](#experiment-level-layout).

!!! warning "`numnodes`, `walltime` and `sbatch_directives` are job-level"
    They are written once into the batch script when the job is submitted, so putting them in
    `local_options` has no effect (CRAB warns). `ppn` is the exception: an experiment can set its
    own, and the job's `--ntasks-per-node` is sized to the largest load; see
    [Ranks per node](#ranks-per-node-ppn).

### The `apps` block

A dictionary keyed by numeric string IDs (`"0"`, `"1"`, …). CRAB takes the apps in numeric
key order, and `start: "sN"` counts positions in that order from 0, so number the apps from
`"0"` without gaps: then N is also the key of the app being waited for. Each value describes one
application:

| Key | Type | Default | Meaning |
|-----|------|---------|---------|
| `path` | string | required | Path to the [wrapper](../glossary.md#wrapper) module. A relative path is looked up in `local/wrappers/`, then in each folder of `CRAB_PATH_WRAPPERS` (or `wrappers/`); see [Where CRAB looks for wrappers](../extending/wrappers.md#where-crab-looks-for-wrappers). Nothing is looked up relative to the working directory, and `~` is not expanded. `crab validate` and `crab run` refuse a path that names no file. |
| `binary` | string | none | The application's executable for this app: a full path (`~` and `$VAR` are expanded where the job runs) or a command name on `PATH`. A relative path such as `bin/xhpl` is refused by `crab validate` and `crab run`. Takes precedence over the wrapper's receipt and `PATH` lookup. |
| `args` | string | `""` | Command-line arguments passed to the executable. |
| `collect` | bool | `false` | Whether to parse and store this app's metrics. |
| `start` | string | `"0"` | When to start the app. See [Scheduling](#scheduling-start-and-end). |
| `end` | string | `""` | When to stop the app. See [Scheduling](#scheduling-start-and-end). |
| `on` | list of strings | every group of the layout | The layout groups this app runs on, by name. Needs a layout; refused on an app with `start: "sN"`, which inherits its head's nodes and groups. See [Layout](#layout). |
| `ppn` | int | the experiment's, else the global one | Ranks per node for this app. See [Ranks per node](#ranks-per-node-ppn). |
| `cpus` | string | none | The cores this app's ranks are bound to, such as `"0-15,32"`: one core per rank. See [Core lists and environment per app](#core-lists-and-environment-per-app-cpus-and-env). |
| `env` | object | `{}` | Environment variables set for this app's ranks only. See [Core lists and environment per app](#core-lists-and-environment-per-app-cpus-and-env). |
| `nics` | list of strings | none | One NIC per rank: rank `i` on a node uses `nics[i % len(nics)]`. See [NICs per rank](#nics-per-rank-nics). |
| `gpus` | list of integers | none | One GPU per rank: rank `i` on a node gets the GPU `gpus[i % len(gpus)]`. See [GPUs per rank](#gpus-per-rank-gpus). |
| `bind` | object | none | Which cores and NICs the ranks get, stated without naming a device, so the same file runs on different clusters. See [Placement by intent](#placement-by-intent-bind). |

!!! tip "Extra keys become wrapper attributes"
    Any key in an app entry that is **not** one of `path`, `args`, `collect`, `start`, `end`,
    `cpus`, `env`, `ppn`, `nics`, `gpus`, `bind` or `on` is injected as an attribute onto the
    wrapper instance (this includes `binary`). This lets a wrapper accept custom configuration
    straight from the JSON without framework changes.

### Core lists and environment per app (`cpus` and `env`)

`cpus` is a string of comma-separated items, each a core number `N` or a range `A-B` with
`A` at most `B`: `"0-15,32"`, `"4"`, `"0-3, 8-11"`. The cores are sorted, and a core listed
twice is an error. It must list at least the app's own `ppn` cores (one per rank), and the same
list is used on every host the app runs on. The `mpirun` and `srun` launchers bind the ranks to
it; see [Shared nodes](#shared-nodes) for `cores`, the automatic split of apps without `cpus`,
and the flags `srun` gets. The `direct` launcher does not bind.
Other errors:

- `cpus` on an app with `start: "sN"`: it runs on the cores of the app it waits for, so set
  `cpus` there (its `ppn` cannot exceed the number of those cores);
- `cpus` under Slurm without `--exclusive` among the `sbatch_directives` or the preset's `sbatch`.

`env` is an object of strings. Each key has to be a valid shell variable name (letters, digits
and underscores, not starting with a digit), and cannot be one of the removed `CRAB_*` launch
keys listed in the [presets reference](presets.md#removed-keys). The app's launch script exports
the variables right before the launch line, so they reach that app's ranks and no other app's, and
they win over a variable of the same name in the preset's `env`. A value is exported as written,
without shell expansion. With `mpirun` on Open MPI, CRAB also names these variables in `-x` so
that remote ranks receive them; Hydra passes the whole environment. Each app's `env` is recorded
in `crab_run.json` with its launch.

```json
"0": {
  "path": "blink/alltoall/alltoall_comm_only.py",
  "collect": true,
  "cpus": "0-3",
  "env": { "OMP_NUM_THREADS": "1" }
}
```

To give each app its own network interface, see
[One network interface per app](../using/writing-configs.md#one-network-interface-per-app).

### NICs per rank (`nics`)

`nics` is a non-empty list of NIC device names, such as `["mlx5_0:1", "mlx5_1:1"]`. Each name
can contain only letters, digits and `_ . : -`. Under any launcher, the app's ranks on a node
are numbered from 0 (their local rank), and rank `i` gets `UCX_NET_DEVICES` set to
`nics[i % len(nics)]`: with more ranks than NICs the list wraps around. A name that is not a
string of those characters, an empty list or a value that is not a list is refused before the
job is submitted. So is an app that sets both `nics` and `env.UCX_NET_DEVICES` (`nics and env
UCX_NET_DEVICES both set the NIC; keep one`). An app chained with `start: "sN"` can set its own
`nics`.

```json
"0": {
  "path": "blink/alltoall/alltoall_comm_only.py",
  "collect": true,
  "ppn": 4,
  "cpus": "0-3",
  "nics": ["mlx5_0:1", "mlx5_1:1", "mlx5_2:1", "mlx5_3:1"]
}
```

For each app with `nics`, CRAB writes a small script, `.wrappers/app_<id>_rank.sh` in the run
directory, and launches the app through it. The script reads the rank's local rank from the
launcher's environment:

| Launcher | Variable read |
|----------|---------------|
| `srun` | `SLURM_LOCALID` |
| `mpirun` | the first one set of `OMPI_COMM_WORLD_LOCAL_RANK`, `MPI_LOCALRANKID`, `PMI_LOCAL_RANK`, `PALS_LOCAL_RANKID` |
| `direct` | none: the single process is rank 0 |

If the variable is missing, empty or not a number, the rank prints an error and exits with status
1 instead of guessing a NIC.

Each rank also writes one line to its standard error before it starts the app:

```text
crab: <host> local rank <r> -> UCX_NET_DEVICES=<nic>
```

Under `srun` and `mpirun` that output is kept in `bindings_app_<id>.log` in the experiment
directory, next to the launcher's own binding report, so the results show which card each rank
used. The app's `nics` is also recorded in `crab_run.json` with its launch (`null` when the app
sets none).

With `cpus`, the cores are handed to the ranks in order (one core per rank, in rank order under
`srun`'s `map_cpu`). List the cores in the same order as the NICs to keep each rank next to its
card; CRAB sorts the cores, so write them in ascending order and order the NICs to match.

The script lives in the run directory, under CRAB's data directory, and every node must read it:
the data directory has to be on a shared filesystem, as it already has to be for the results.
For a worked example, see
[One network interface per rank](../using/writing-configs.md#one-network-interface-per-rank).

### Placement by intent (`bind`)

`cpus` and `nics` name cores and devices of one machine. `bind` says what you want, and CRAB works out
the cores and devices from the `topology` of the preset you run with
([`topology`](presets.md#topology); `crab probe` prints one for a node):

```json
"0": {
  "path": "blink/alltoall/alltoall_comm_only.py",
  "ppn": 4,
  "bind": { "cores": "nearest", "nic": "spread" }
}
```

| Key | Values |
|---|---|
| `nic` | `"default"` sets nothing and is the control run. `"nearest"` is the NIC nearest to the rank's GPU or core, `"far"` one in another NUMA domain, `"spread"` goes round robin over all NICs, `"single"` gives every rank the same one. `{"pick": "nearest", "ports": 2}` gives each rank both ports of its card; `{"tag": "x"}` takes the NICs the preset labelled `x`; `"exclusive": true` in the object form refuses a NIC shared by two ranks, and keeps the NIC to its app on a node (see Apps that run at the same time, later in this section). |
| `cores` | `"launcher"` (the default) leaves the cores to the launcher. `"nearest"` gives each rank a physical core, taking apps that share nodes in order and never the same core twice. Without a GPU, when the NIC is picked with `"tag"` or `"spread"`, each rank takes a core in the NUMA domain of its NIC when it has a free one, and says so in a warning when it does not. `{"smt": true}` also uses SMT siblings. |
| `gpu` | `"none"` (the default) and `"all"` set nothing, so every rank sees every GPU. `"per-rank"` gives rank `i` the `i`-th free GPU of the order the `order` key sets, skipping the GPUs held by apps that run beside it on the node, and refuses a ppn greater than the free count; `"shared"` goes round robin over all the GPUs and holds none. |
| `order` | `"pack"` (the default) or `"spread"`, the order in which GPUs are taken. |

`"nearest"` and `"far"` need something to be near to: a GPU, or `cores: "nearest"`. A request the
preset's topology cannot meet stops the run before it is submitted, and the message says what the topology
has, for example how many free cores a NUMA domain has left. The same checks run again in the worker.

**Apps that run at the same time.** Apps that run at the same time on a node get different GPUs. With
`bind.gpu: "per-rank"`, an app takes the GPUs of the node in the usual `order`, skipping the GPUs that an
earlier app of another chain holds on a node they share. What an app holds is its `per-rank` GPUs and its
literal `gpus`; `"shared"`, `"all"` and `"none"` hold nothing. When too few are free, the run stops before it
is submitted:

```text
app 1: bind.gpu per-rank needs 2 GPUs per node (ppn 2), 1 of the topology's 4 are free (3 held by other apps on the node); lower ppn or use bind.gpu "shared".
```

To put apps on the same GPUs on purpose, use `"gpu": "shared"`. An app chained with `start: "sN"` runs after
its head on the head's nodes, so it can use the GPUs and NICs of its own head; it avoids those of the apps
that run beside it.

The NIC follows the GPU under `"nearest"`, so disjoint GPUs give different NICs where the node pairs them.
The other picks can share a NIC between apps on purpose. `"exclusive": true` keeps the NIC to its app on a
node: a later app cannot name a NIC an exclusive app holds, and an exclusive app cannot take a NIC an
earlier app uses. The messages are `app 1: NIC nic0:1 is held exclusively by app 0 (bind.nic exclusive) on
the same node` and `app 1: bind.nic exclusive: NIC nic0:1 is also used by app 0 on the same node`. It only
checks apps that name NICs, that is a `bind.nic` pick other than `"default"` or a literal `nics`: an app with
`"nic": "default"` lets UCX choose, and it can still use a port an exclusive app holds.

None of this depends on `layout.cores`. GPUs and NICs are placed the same whether co-running apps share
cores (`"cores": "shared"`) or not, and `bind.cores: "nearest"` still avoids the cores earlier apps hold.

`bind` and a literal key on the same axis are refused: `bind.cores` with `cpus`, `bind.nic` with `nics` or the
NIC variable in `env`, `bind.gpu` with `gpus` or the GPU variable in `env`. `bind.gpu` also refuses `--gpus-per-task` and
`--gpu-bind` among the sbatch directives: Slurm renumbers the GPUs it binds, so the indexes would point at other GPUs. Unlike a literal `cpus`, which CRAB sorts, the cores `bind` picks keep the order of
the ranks. A preset without a `topology` cannot run a `bind` that asks for anything.

**Node check.** Before the first run of an experiment whose apps use `bind`, CRAB runs a short check on every
node they use, started through the experiment's launcher with one task per node. Each node must match the
preset's `topology` where the placement relies on it (the NIC ports named are up and in the right PCI slot,
the GPU count and slots, the GPUs the job can see, the cores it can use, the NUMA layout), and all nodes must
agree with each other. A node that gives no answer, or whose check crashed, is asked once more, since the
first step of a job can miss a node. If anything is still off the experiment stops before its first run, and
the error names each problem with its node. When the problem is a NIC port, the message ends with the apps
and local ranks that need the port (for example `needed by app 0 local rank 2`). The raw output of every attempt is kept in `node_check.log` in
the experiment's folder. A node that cannot count the visible GPUs (for example there is no `nvidia-smi`, as on AMD or Intel
nodes) does not fail the check: the node says so in a note, kept in the log and in the placement record.
[`crab probe --check`](cli.md#crab-probe-check) runs the same check on one node by hand.

### GPUs per rank (`gpus`)

`gpus` is a list of GPU indexes, one per rank like `nics`: rank `i` on a node gets `gpus[i % len(gpus)]`. The
index is the position of the GPU in PCI bus order, which is the order of `nvidia-smi` and of a preset's
[`topology`](presets.md#topology). The shim sets, for NVIDIA, `CUDA_VISIBLE_DEVICES` and
`CUDA_DEVICE_ORDER=PCI_BUS_ID` (so the index means PCI order); for AMD `ROCR_VISIBLE_DEVICES`; for Intel
`ZE_AFFINITY_MASK`. The vendor comes from the preset's `topology`, and is NVIDIA without one. The same
launch shim as `nics` does it, and one line per rank goes to its standard error:

```text
crab: <host> local rank <r> -> UCX_NET_DEVICES=<nic> CUDA_VISIBLE_DEVICES=<gpu>
```

An app that sets both `gpus` and the GPU variable in `env` is refused. The NIC variable a preset's
`topology` names (`nic_env`) replaces `UCX_NET_DEVICES` in `nics`, in the shim and in the check. `crab_run.json` holds
the app's `gpus` with its launch (`null` when it sets none). The indexes are the node's: the job must see all the GPUs
of the node (for example `--gres=gpu:4` for a four-GPU node), not a subset that Slurm renumbers.

## Scheduling (`start` and `end`)

The `start` and `end` strings encode the victim/aggressor model and timed/sequential execution.

`start` sets when the app launches:

| Value | Meaning |
|-------|---------|
| `"0"` or a number | Delay in seconds from the start of the run before launching. |
| `"sN"` | Start only after application N has finished (a dependency, enabling sequential chains). The app runs on application N's nodes (see the paragraph "Which nodes a chained app uses"). |

`end` sets when the app is stopped:

| Value | Meaning | Role |
|-------|---------|------|
| `""` (empty) | Wait for the app to finish on its own. | [Victim](../glossary.md#victim) |
| `"f"` | Force-terminate once all non-`f` apps have finished. | [Aggressor](../glossary.md#aggressor) |
| a number | Terminate after that many seconds. | Timed |

An app is stopped by killing it, and the output of a killed app is not collected. An app with
`collect: true` that is still running when `f` or a timed `end` stops it has no data for that
run; CRAB warns about this combination before the run starts.

Which nodes a chained app uses. An app with `start: "sN"` runs on the nodes of application N,
which application N has released. This carries along a chain: in `0` → `s0` → `s1` all three apps
run on app 0's nodes, and only app 0 gets a share of the job's nodes. Under a layout, a chained
app also inherits its head's groups, and `on` on it is refused.

An app with `start: "sN"` cannot start until application N has finished. If application N has
`end: "f"`, it is stopped only once every other app is done, so the run waits for the experiment
`timeout` unless application N exits on its own. CRAB warns about this before the run starts: give
application N a numeric `end` instead.

These are errors, reported before anything is submitted:

- two apps that would both run on the same app's nodes after it (for example two apps with
  `start: "s0"`): they would run at the same time on those nodes; give one of them a different
  `start`;
- `"sN"` naming an application that does not exist;
- start values that wait on each other in a cycle.

## sbatch directives

`global_options.sbatch_directives` lets you add or override Slurm `#SBATCH` lines. The preferred
form is a list of complete directives:

```json
"sbatch_directives": ["--account=MY_PROJECT", "--qos=normal", "--exclusive"]
```

A legacy dict form is also accepted (`true` → bare flag, `false` → omitted, value → `--key=value`):

```json
"sbatch_directives": { "time": "00:20:00", "exclusive": true }
```

!!! warning "CRAB protects some directives"
    `--nodes` (`-N`), `--ntasks-per-node` and `--ntasks` (`-n`) are computed by the framework:
    `--nodes` from `numnodes`, and `--ntasks-per-node` as the largest per-node load of the apps'
    `ppn` (see [Ranks per node](#ranks-per-node-ppn)). Setting one in `sbatch_directives`, or in
    the preset's `sbatch`, stops the run before anything is submitted, with a message that names
    `numnodes` or `ppn` instead.
    Overriding `--output`/`--error` is allowed but warned about, since it redirects CRAB's
    standard logs. Directives containing newlines are rejected. System-level directives from the
    preset are merged in with lower priority than your config's directives.

## Worked example: victim vs aggressor on interleaved halves

```json
{
  "global_options": {
    "name": "congestion_study",
    "numnodes": "8",
    "ppn": "1",
    "layout": {
      "groups": {
        "victim":    { "share": 50 },
        "aggressor": { "share": 50 }
      },
      "order": "interleaved"
    },
    "minruns": "10",
    "maxruns": "30",
    "timeout": "1200.0",
    "outformat": "csv",
    "sbatch_directives": ["--exclusive", "--time=00:20:00"]
  },
  "experiments": {
    "a2a_vs_graph500": {
      "description": "All-to-all victim against a Graph500 aggressor, interleaved nodes.",
      "apps": {
        "0": {
          "path": "blink/alltoall/alltoall_comm_only.py",
          "args": "-msgsize 8192 -iter 1000",
          "collect": true,
          "start": "0",
          "end": "",
          "on": ["victim"]
        },
        "1": {
          "path": "graph500/g500_wrapper.py",
          "args": "",
          "collect": false,
          "start": "0",
          "end": "f",
          "on": ["aggressor"]
        }
      }
    }
  }
}
```

This allocates 8 nodes and splits them 50/50 into two groups, placed interleaved. It runs an
all-to-all *victim* (collected) on the `"victim"` group against a Graph500 *aggressor*
(force-killed when the victim finishes) on the `"aggressor"` group, and repeats between 10 and 30
runs until the victim's convergence-target metric stabilizes.

For where the resulting files land, see [Architecture → Output layout](../concepts/architecture.md#output-layout).
