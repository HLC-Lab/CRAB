# ADR-050 · Node layout by groups and switch labels

- **Date:** 2026-12-07
- **Status:** accepted

## Context

One test file must run unchanged on clusters with different topologies and schedulers. Today it can
pin apps to literal node names or to per-app node indices, which ties it to one cluster, and neither
says anything about switches: two nodes may sit under one leaf switch or two cells apart, and
benchmarks that co-run apps care. Slurm's `--switches` can express it, but it may be dropped
silently at job start, so the file would claim a placement the job never had. The `allocation`
block (modes, `split`, `partitions`) says how many nodes each app gets, not which ones.

## Decision

**A `layout` block in `global_options`, with per-app `on`.**

```json
"global_options": {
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
"apps": {
  "0": { "path": "...", "on": ["A", "B"] },
  "1": { "path": "...", "on": ["A", "C"] }
}
```

- **`groups`** are named node sets. Each takes `nodes` (a count) or `share` (a percentage of
  `numnodes`, which is the sum when every group uses counts).
- **`switch`** is an abstract label, not a device name. The same label means the same leaf switch,
  different labels mean different leaves, and no label means anywhere. Among valid choices CRAB
  picks the most compact one.
- **`switches`** (optional) is a map of allowed distances between labels: `near` and `far`.
  Distance is how high traffic climbs between two switches, that is, their lowest common switch.
  Omitted means as near as possible. A distance the fabric does not offer is refused, or reduced
  with `strict: false`, and the record gives the achieved distance.
- **`hosts`** takes literal node names. It is allowed, but `crab validate` reports the file as tied
  to one cluster.
- **`order`** is `linear` (default), `interleaved`, or `random` with `seed`, for groups with no
  label.
- **`strict`** defaults to true. Unmet labels refuse; false runs on the best placement and records
  the gap.
- **`idle_wait`** (minutes, default 60 when the layout uses switch labels, 0 otherwise) makes a run
  wait for a met pick whose nodes are all idle before it submits, so other users' jobs cannot take
  them; `crab run --idle-wait` overrides it for one run. When the wait runs out, CRAB submits on
  the nodes that free first. A waited-on job still PENDING two minutes after submit is cancelled
  and picked again within the same wait.
- **`on`** lists the groups an app runs on. An app without `on` gets every group. Apps naming the
  same group run together on its nodes. Chained apps inherit their predecessor's groups, as they
  inherit its nodes.

**Facts come from the scheduler first, then the preset.** CRAB reads the switch tree and node
states from the scheduler, else a preset `switches` map (host to label). Without either, labels
are refused with a message naming the missing source; counts still work. Same split as ADR-043:
intent in the config, hardware facts in the preset.

**Nodes are picked before submit, then checked at job start.** CRAB finds hosts that meet the labels
among usable nodes, idle first, and submits with an explicit node list. At job start it maps the
job's real hosts back to groups by the same rule, so a plain submission works too, and checks the
labels. Requested and achieved layout are both written to `crab_run.json`: group, hosts, leaf, the
level above, and whether the request was met.

## Alternatives considered

- Per-app node indices: portable, but blind to switches, and a group would depend on the
  scheduler's node order. This is the old `on_nodes` form.
- Host names in the file: one cluster only. The `hosts` key keeps this available where it is
  wanted, and marks the file.
- Slurm `--switches`: can be dropped silently at job start, so the file would describe a placement
  the job never had.
- Heterogeneous jobs, one allocation per group: CRAB's job model is one allocation per job.

## Consequences

Easier: one file runs on clusters with different switch trees, and the placement is checked and
recorded rather than assumed. Harder: a cluster needs either a readable switch tree or a preset
`switches` map before labels mean anything.

The `allocation` block, its modes, `split` and `partitions` are to be removed. Until then a file
cannot use `layout` and `allocation` together. Chained apps keep the rule of ADR-032: they run on
their predecessor's nodes.

Torus machines have no switches, so labels do not apply there; a file with labels is refused, or
reduced when `strict` is false, and counts still work. A launcher that cannot share a node between
apps cannot run two apps that name the same group.
