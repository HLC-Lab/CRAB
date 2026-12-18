# Writing experiment configs

These patterns express a study: measuring an application, adding interference, chaining runs. The
[Configuration schema](../reference/configuration.md) lists every `global_options` key, the defaults
and the layout and scheduling rules.

In the [victim / aggressor](../glossary.md#victim) model, a victim is measured and runs to
completion (`end: ""`). An aggressor generates interference and is force-killed once the victims
finish (`end: "f"`).

## Pattern 1: a single measured application (baseline)

One victim, collected, on all nodes. Run it first to get a baseline before you add interference.

```json
{
  "global_options": { "name": "baseline", "numnodes": "4", "ppn": "1" },
  "experiments": {
    "a2a_alone": {
      "apps": {
        "0": { "path": "blink/alltoall/alltoall_comm_only.py", "args": "-msgsize 8192 -iter 1000",
               "collect": true, "start": "0", "end": "" }
      }
    }
  }
}
```

## Pattern 2: victim vs aggressor (the core use case)

Run a measured victim alongside an aggressor to quantify interference. Put each in its own layout
group so each gets its own nodes, and mark the aggressor `end: "f"` so it's killed as soon as the
victim finishes.

```json
{
  "global_options": {
    "name": "interference",
    "numnodes": "8", "ppn": "1",
    "layout": {
      "groups": {
        "victim":    { "share": 50 },
        "aggressor": { "share": 50 }
      },
      "order": "interleaved"
    }
  },
  "experiments": {
    "a2a_vs_g500": {
      "apps": {
        "0": { "path": "blink/alltoall/alltoall_comm_only.py", "args": "-msgsize 8192 -iter 1000",
               "collect": true, "start": "0", "end": "", "on": ["victim"] },
        "1": { "path": "graph500/g500_wrapper.py", "args": "",
               "collect": false, "start": "0", "end": "f", "on": ["aggressor"] }
      }
    }
  }
}
```

`order: "interleaved"` interleaves the two groups' nodes so the victim and aggressor share the
network fabric, which is the contention you want to measure.

## Pattern 3: sequential / dependent runs

Use `start: "sN"` to launch an application only after application N has finished. This chains
applications in sequence within one experiment.

```json
"apps": {
  "0": { "path": "blink/alltoall/alltoall_comm_only.py", "args": "-msgsize 8 -iter 1000",    "collect": true, "start": "0",  "end": "" },
  "1": { "path": "blink/alltoall/alltoall_comm_only.py", "args": "-msgsize 1024 -iter 1000", "collect": true, "start": "s0", "end": "" },
  "2": { "path": "blink/alltoall/alltoall_comm_only.py", "args": "-msgsize 65536 -iter 1000","collect": true, "start": "s1", "end": "" }
}
```

Here app 1 starts when app 0 ends, and app 2 when app 1 ends, a message-size sweep run one after
another. (This is the shape used in `examples/blink-congestion-analysis/incast_burst_grid.json`.)

All three run on the same nodes: a chained app reuses the nodes of the app it waits for, so only
app 0 takes a share of the job's nodes. Under a layout a chained app also inherits its head's
groups, so a chain cannot move to other nodes; to start an app after another one on other nodes,
run it in another experiment. Two apps cannot both start after the same app, because they would
share its nodes at the same time. CRAB reports that before submitting. Details:
[Scheduling](../reference/configuration.md#scheduling-start-and-end).

## Pattern 4: timed termination

Give `end` a number to stop an application after a fixed number of seconds, which is useful for a
long-running aggressor you want bounded regardless of the victim:

```json
"1": { "path": "graph500/g500_wrapper.py", "args": "", "collect": false, "start": "5", "end": "60" }
```

This app starts 5 seconds in and is terminated after 60 seconds.

## Pattern 5: several experiments in one run

Put multiple named experiments in one config to run a baseline and a co-run back-to-back; they
execute sequentially and each writes its own results. Use `local_options` to vary settings per
experiment.

```json
"experiments": {
  "baseline":     { "description": "victim alone",        "apps": { "0": { "path": "blink/alltoall/alltoall_comm_only.py", "args": "-msgsize 8192 -iter 1000", "collect": true, "start": "0", "end": "" } } },
  "with_aggressor": {
    "description": "victim + aggressor",
    "local_options": {
      "layout": {
        "groups": { "victim": { "share": 50 }, "aggressor": { "share": 50 } }
      }
    },
    "apps": {
      "0": { "path": "blink/alltoall/alltoall_comm_only.py", "args": "-msgsize 8192 -iter 1000", "collect": true,  "start": "0", "end": "",  "on": ["victim"] },
      "1": { "path": "graph500/g500_wrapper.py",   "args": "",               "collect": false, "start": "0", "end": "f", "on": ["aggressor"] }
    }
  }
}
```

## Pattern 6: apps sharing nodes, with different ranks per node

Give the job one layout group with all its nodes and let every app share it, so the apps run at
the same time on each node and compete inside it. Each app can have its own `ppn`: here the victim
runs one rank per node and the aggressor eight, on cores of their own.

```json
{
  "global_options": {
    "name": "intra_node",
    "numnodes": "2", "ppn": "1",
    "layout": {
      "groups": { "all": { "nodes": 2 } },
      "cores": "disjoint"
    },
    "sbatch_directives": ["--exclusive"]
  },
  "experiments": {
    "a2a_vs_a2a": {
      "apps": {
        "0": { "path": "blink/alltoall/alltoall_comm_only.py", "args": "-msgsize 8192 -iter 1000",
               "collect": true, "end": "" },
        "1": { "path": "blink/alltoall/alltoall_comm_only.py", "args": "-msgsize 8192 -iter 1000",
               "end": "f", "ppn": "8" }
      }
    }
  }
}
```

Neither app sets `on`, so both get the `all` group. The batch job asks Slurm for 9 tasks per node
(1 + 8), and under `srun` each app is started with flags that keep it on its own cores; see
[Shared nodes under `srun`](../reference/configuration.md#shared-nodes-under-srun).

## Recipe: two apps sharing one node

To measure two apps interfering on a single node, set `numnodes: "1"` and give the layout one
group of one node. Apps that set no `on` get every group, so both run on that node at the same
time.

```json
{
  "global_options": {
    "name": "one_node",
    "numnodes": "1", "ppn": "1",
    "layout": {
      "groups": { "node": { "nodes": 1 } },
      "cores": "disjoint"
    },
    "sbatch_directives": ["--exclusive"]
  },
  "experiments": {
    "pair": {
      "apps": {
        "0": { "path": "blink/alltoall/alltoall_comm_only.py", "args": "-msgsize 8192 -iter 1000",
               "collect": true, "end": "", "ppn": 1 },
        "1": { "path": "blink/alltoall/alltoall_man.py",
               "args": "-endl -msgsize 2097152 -blength 0.01 -bpause 0.001",
               "collect": false, "end": "f", "ppn": 1 }
      }
    }
  }
}
```

- `layout.groups.node` has `nodes: 1`, the one node both apps share.
- `layout.cores: "disjoint"` (the default) keeps the two apps on different cores; `"shared"` lets
  them use the same cores on purpose.
- App 0 is the collected victim, which runs to its own end. App 1 is the aggressor, killed when
  the victim finishes (`end: "f"`), and each app sets `ppn: 1`.
- `sbatch_directives: ["--exclusive"]` adds `--exclusive`, so the node is this job's alone while
  both apps share it.

The batch job asks Slurm for the sum of the apps' `ppn`, here 2 tasks per node, and under `srun`
CRAB passes the explicit step flags in
[Shared nodes under `srun`](../reference/configuration.md#shared-nodes-under-srun). The same
layout runs on a local preset for a quick check on this machine.

## One network interface per app

To make each app use a different network card, set the interface in the app's `env` and pin the
app to cores close to that card. With Open MPI or any other UCX-based MPI, `UCX_NET_DEVICES`
takes `<hca>:<port>`:

```json
"apps": {
  "0": { "path": "blink/alltoall/alltoall_comm_only.py", "collect": true, "end": "",
         "cpus": "0-3",   "env": { "UCX_NET_DEVICES": "mlx5_0:1" } },
  "1": { "path": "blink/alltoall/alltoall_comm_only.py", "end": "f",
         "cpus": "16-19", "env": { "UCX_NET_DEVICES": "mlx5_1:1" } }
}
```

Choose `cpus` from the cores that sit on the same NUMA node as the card:

- the list is in `/sys/class/infiniband/<hca>/device/local_cpulist` (for example
  `cat /sys/class/infiniband/mlx5_0/device/local_cpulist`);
- `lstopo` shows the same layout as a diagram, and on GPU nodes `nvidia-smi topo -m` shows which
  cores are close to which GPU and card.

Under Slurm, `cpus` needs `--exclusive` among the `sbatch_directives`. The `env` of each app is
recorded in the job's `crab_run.json` next to its launch, so the results show which interface
each app used. A complete config is `examples/leonardo/congestion/corun_nics.json`.

## One network interface per rank

To spread the ranks of one app over several cards, list the cards in the app's `nics` instead of
setting `UCX_NET_DEVICES` in `env`. Rank `i` on a node uses `nics[i % len(nics)]`. Take an app with
4 ranks per node on a node with 4 cards. Cores 0-3 sit next to `mlx5_0`, cores 4-7 next to
`mlx5_1`, and so on. Bind one core per rank:

```json
"0": {
  "path": "blink/alltoall/alltoall_comm_only.py", "collect": true, "end": "",
  "ppn": 4,
  "cpus": "0,4,8,12",
  "nics": ["mlx5_0:1", "mlx5_1:1", "mlx5_2:1", "mlx5_3:1"]
}
```

Both lists are in rank order, so rank 0 runs on core 0 and uses `mlx5_0:1`, rank 1 on core 4 with
`mlx5_1:1`, and so on. Pick each core from the cards' `local_cpulist`, as in
[One network interface per app](#one-network-interface-per-app). Under Slurm, `cpus` needs
`--exclusive` among the `sbatch_directives`.

To check the result, open `bindings_app_<id>.log` in the experiment directory. Next to the
launcher's binding report, it has one line per rank:

```text
crab: node01 local rank 0 -> UCX_NET_DEVICES=mlx5_0:1
crab: node01 local rank 1 -> UCX_NET_DEVICES=mlx5_1:1
```

`nics` and `env.UCX_NET_DEVICES` on the same app are refused. The data directory must be on a
shared filesystem; see [NICs per rank](../reference/configuration.md#nics-per-rank-nics).

## Placement that runs on any cluster

`cpus` and `nics` name the cores and devices of one machine, so a config that uses them runs on that machine.
To write a config that runs on different clusters, say what you want with `bind` and leave the devices to
the preset:

```json
"0": {
  "path": "blink/alltoall/alltoall_comm_only.py",
  "args": "-msgsize 16777216 -iter 20 -warmup 5 -grty 1 -gpu",
  "collect": true,
  "bind": { "gpu": "per-rank", "nic": "nearest", "cores": "nearest" }
}
```

Each rank gets its own GPU, the NIC nearest to that GPU and a core on the same NUMA domain. The cluster's
preset supplies the facts, a [`topology`](../reference/presets.md#topology) that `crab probe` writes for a
node (see [Describing your nodes](presets.md#describing-your-nodes-topology)). A request the cluster cannot meet,
such as four GPUs per node on a node that has two, stops the run before it is submitted and says what the
topology has.

For the control run, set `"nic": "default"`: nothing is set for the NIC and UCX picks its own, and the GPUs and
cores stay the same. [`examples/placement/`](https://github.com/HLC-Lab/CRAB/tree/develop/examples/placement)
has the pair. The [reference](../reference/configuration.md#placement-by-intent-bind) lists every `bind` value.

Apps that run at the same time on a node get different GPUs. Here two apps share the nodes (see
[Shared nodes](../reference/configuration.md#shared-nodes)) and each binds `"gpu": "per-rank"` with two ranks
per node, on a node with four GPUs:

```json
"0": { "path": "blink/alltoall/alltoall_comm_only.py", "ppn": 2, "bind": { "gpu": "per-rank" } },
"1": { "path": "blink/allgather/allgather_comm_only.py", "ppn": 2, "bind": { "gpu": "per-rank" } }
```

App 0 gets GPUs 0 and 1 and app 1 gets GPUs 2 and 3. If the apps need more GPUs than the node has, the run
stops before it is submitted. To put them on the same GPUs on purpose, set `"gpu": "shared"` on both.

## Choosing a layout

| Layout | Keys | Use when |
|------|------|----------|
| Linear | `order: "linear"` (default) | Each group gets a contiguous block of nodes. |
| Interleaved | `order: "interleaved"` | Groups are spread round-robin across nodes (more fabric sharing). Add `stride` to assign several nodes per turn. |
| Random | `order: "random"` | Shuffle the node list before splitting. Without a `seed`, CRAB draws one for each experiment and records it; set `seed` to repeat a layout. |
| Named groups | `groups` + app `on` | You want victim and aggressor groups, each with its own `nodes` or `share`. |
| Switch labels | `groups.<name>.switch` + `switches` | You want groups placed on leaf switches, with an optional `near` or `far` distance rule. |
| Within one cell | `groups.<name>.within: "near"` | You want a group of many nodes kept under one switch one level up from the leaves, on any number of leaves. |

Each group in `layout.groups` gives either `nodes` or `share`; each app's `on` lists the groups it
runs on, and an app without `on` gets every group. See
[Layout](../reference/configuration.md#layout).

## Tuning convergence

CRAB repeats each experiment until its convergence-target metrics stabilize. The knobs:

- `minruns` / `maxruns`: the floor on successful runs and the ceiling on all runs, failed ones included.
- `alpha` / `beta`: the confidence level and the relative width threshold (CI width `< beta × mean`).
- `convergeall`: require every metric to converge, not only those flagged `conv` in the wrapper.
- `timeout`: a wall-clock cap that ends the experiment regardless of convergence.

Start with the defaults (`minruns: 10`, `maxruns: 20`, `alpha`/`beta`: `0.05`) and tighten `beta`
if you need narrower intervals. See [Convergence](../glossary.md#convergence), and
[Methodology](../concepts/methodology.md#how-many-runs-the-convergence-check) for what the check
computes.

## Browse real examples

The `examples/` directory has working configs per system (`examples/local/`, `examples/cluster_di/`,
`examples/leonardo/`, `examples/blink-congestion-analysis/`) covering baselines, interleaved tests,
sequential sweeps, and aggressor mixes. Copy one and adapt it. The
[examples guide](https://github.com/HLC-Lab/CRAB/tree/master/examples) says in which order to
read them, which one runs on a laptop, and how to adapt one to your cluster. Representative examples:

- `examples/leonardo/congestion/noise_heatmap.json`: A2A victim-vs-aggressor sweep across message
  sizes and noise intensities (named groups in `layout`).
- `examples/leonardo/congestion/layout_effect.json`: same workload with four different placement
  layouts, set in `local_options.layout` per experiment.
- `examples/leonardo/congestion/co_scheduling.json`: interleaved co-runs of two groups.
