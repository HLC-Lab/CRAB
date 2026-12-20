# Choose nodes for a layout group

A [layout](../glossary.md#layout) group names a set of nodes for an app: how many, and optionally
where they sit. Typing that by hand means knowing the cluster's switch names. The **Choose on
cluster** action lets you select the nodes on the [cluster map](fabric.md) instead, and writes the
group for you.

The dashboard writes the group so that the config still runs on another cluster whenever it can.
You choose how the selection is kept, and a line under the choice says where CRAB would run it.

## Open the picker

1. Connect the cluster on the **Remotes** page (see [Connect a cluster](dashboard.md#connect-a-cluster)).
   With several clusters connected, the picker uses the one under **Wrappers from** on an
   experiment, and the first one otherwise.
2. On the **Author** page, open **Layout** in the left rail.
3. Add a group with **+ Add group** and give it a name.
4. Click **Choose on cluster** at the end of the group's row. The button stays off until a cluster
   is connected and the group has a name.

A dialog opens with the cluster's map. It is the same map as on the fabric page, with the same
[State, Jobs and Traffic modes](fabric.md), filters, hostlist box and keyboard. If the group
already has `hosts`, they start selected. A line under the title says when some of them are not on
this cluster.

Select the nodes you want. The footer then offers the ways to keep the choice.

## Keep the choice as

The footer offers only the ways that are true of your selection, the strongest first. The first one
is chosen until you pick another.

| Choice | Offered when | What it writes into the group |
|--------|--------------|-------------------------------|
| **On one leaf switch** | All the selected nodes are on one [leaf switch](../glossary.md#leaf-switch). | `nodes` and a `switch` label. |
| **Within one cell** | The nodes are on several leaves of one [cell](../glossary.md#cell), and the cluster has more than one cell. | `nodes` and `within`. |
| **These exact hosts** | Always. | `nodes` and `hosts`. |
| **Count only (placement is dropped)** | Always. | `nodes` only. |

The names follow the cluster: if the preset's [`fabric_levels`](../reference/presets.md#fabric_levels)
names the leaf level `tor` and the level over it `rack`, the choices read `On one tor` and
`Within one rack`. Without such names the leaf level reads `leaf switch` and the level over it `cell` (`group` on a
dragonfly).

### On one leaf switch

The group gets a label, not a switch name. The first leaf you pick is `switch1`, the next leaf (for
another group) is `switch2`, and so on. The same label always means the same leaf, so the config
means the same thing on any cluster: "these nodes share a leaf".

```json
"a": { "nodes": 4, "switch": "switch1" }
```

When several groups are picked on one cluster, the picker also writes the distance between their
labels into the layout's `switches` rules: `near` when the two leaves are one switch apart, `far`
when they are as far apart as the cluster allows. A distance that is neither is not written, and a
note says so.

```json
"switches": { "switch2": { "from": "switch1", "distance": "near" } }
```

### Within one cell

The group's hosts must sit under one switch one level over the leaves, on any number of leaves.
CRAB fills one leaf after another.

```json
"a": { "nodes": 16, "within": "near" }
```

### These exact hosts

The group is given the host names you selected.

```json
"a": { "nodes": 4, "hosts": ["node0001", "node0002", "node0003", "node0004"] }
```

!!! warning "Exact hosts tie the config to one cluster"
    A config with `hosts` only works where those host names exist. The dialog says
    `This config then only runs on <cluster>.` when you choose this form. Use it for a deliberate
    pin, for example to repeat a run on the same nodes. A host the job does not get counts as an
    unmet rule (see [Switch labels](../reference/configuration.md#switch-labels)).

### Count only

The group keeps how many nodes you selected, and nothing about where they are. The group is then
placed wherever the scheduler puts it. A note under the group says that its placement was dropped.

```json
"a": { "nodes": 4 }
```

## What it does to the rest of the layout

- The picker writes `nodes` in the group's row and clears its `%` share, so a group is either a
  count or a share.
- Other groups you picked earlier on the same cluster are written again together with this one, so
  their labels stay in step. A group you edited by hand since is left alone.
- A label that a group you typed already uses is not reused: the picker moves to the next free
  `switchN`.
- The notes the picker wrote (a pin, a dropped placement, a distance it could not write) show under
  the group's row until you edit that group.
- Nothing is written until you click **Use N nodes**. **Cancel** leaves the layout as it was.

Two groups cannot share a node, and groups must have different names: the dialog says so, and
writes nothing.

## The preview line

Under the choices, one line says what CRAB would do with the draft. It comes from
[`crab validate`](../reference/cli.md#crab-validate) on the cluster, with the preset's switch facts,
run on a copy of your draft with this pick applied. The dashboard does not work out the placement
itself: the line is the engine's own answer. It is asked about 0.8 seconds after the selection stops
changing, and it reads, for example:

```
Would run on 4 nodes, 1 leaf, all idle
Would run on 16 nodes, 3 leaves in 1 cell, 2 busy, expected start 14:30
```

`busy` counts the picked nodes that are not idle, and `expected start` is when Slurm expects them
to be free, in the cluster's own clock. The words `leaf` and `cell` follow the cluster's level
names.

Other lines the preview can show:

| Line | Meaning |
|------|---------|
| `Checking with crab validate…` | The question is on its way. |
| `Not met: <reasons>` | The layout cannot be met on this cluster. The reasons are the engine's, for example `not enough nodes: ...`. |
| `The preview runs once the config has no errors. First: <error>` | `crab validate` found an error in the draft, so it did not pick nodes. This is the usual line for a draft that is not finished: no app yet, a missing path, a field out of range. Fix the first error and the preview comes back. |
| `No preset on this cluster's profile, so CRAB cannot preview the pick.` | The cluster's profile has no preset, so there are no switch facts to check against. |
| `CRAB could not read the cluster's switches: <why>` | The cluster gave no switch facts. |
| `Preview failed: <why>` | The check itself failed (a lost connection, for example). The selection can still be applied. |

**These exact hosts** and **Count only** give no placement line, because they have no
switch label or `within` for CRAB to resolve.

## See also

- [Layout](../reference/configuration.md#layout) and
  [Switch labels](../reference/configuration.md#switch-labels): what `switch`, `within`, `hosts`
  and `switches` mean to the engine.
- [The cluster map](fabric.md): the map the dialog shows.
- [Node layout by groups and switch labels](../dev/dashboard/decisions/adr-050-node-layout-groups-and-switch-labels.md)
  and [ADR-052](../dev/dashboard/decisions/adr-052-node-selection-becomes-an-abstract-layout.md).
