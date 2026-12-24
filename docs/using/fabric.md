# The cluster map

The cluster map draws one cluster's switches and nodes on a canvas. You can see which nodes are
free, which jobs run where and how busy the cables are, and you can select nodes on it. The
selection becomes a Slurm hostlist you can copy, or a [layout](../glossary.md#layout) group (see
[Choose nodes for a layout group](choosing-nodes.md)).

The map is part of the [web dashboard](dashboard.md). It reads the cluster with the cluster's own
`crab` command and never reads Slurm text itself, so what it shows is what
[`crab fabric`](../reference/cli.md#crab-fabric), [`crab jobs`](../reference/cli.md#crab-jobs)
and [`crab traffic`](../reference/cli.md#crab-traffic) print.

## Open it

1. On the **Remotes** page, [connect](dashboard.md#connect-a-cluster) the cluster.
2. Click **Fabric** in the cluster's row.

The page is at `/remotes/<name>/fabric`, where `<name>` is the cluster's name in the dashboard.
The mode you pick (State, Jobs or Traffic) is kept in the address as `?mode=jobs` or
`?mode=traffic`, and an open node view as `?node=<host>`, so a reload or a shared link comes back to
the same view.

The top bar shows the cluster and its size (`4,248 nodes · 23 cells · 396 leaves` on a large
cluster), when the node states were read (`State from 14:32`), the mode switch, **↻ Refresh** and
**Groups**. The switch tree is saved on your laptop and reused; **↻ Refresh** reads it from the
cluster again. When the page shows the saved copy, the bar says `Saved copy from <date>`. **Groups**
shows or hides the side panel. The panel is open by default when the window is wide enough.

## What the map shows

Each [leaf switch](../glossary.md#leaf-switch) is a bar with one port for each node. Each node
hangs from its own port on a short cable. The leaf has one heavier cable, the uplink, to the switch
over it. Nodes are never wired to each other: every cable runs from a node to its leaf, or from a
switch to the switch one level up. On a large cluster the leaves are grouped into
[cells](../glossary.md#cell).

The map draws only the links CRAB can state: the switch tree Slurm reports, and the
[joins](../reference/presets.md#joins) a preset documents. It draws three kinds of thing over the
nodes:

| On the map | What it means |
|------------|---------------|
| Box | A real switch, from the preset or from the scheduler's leaf switches. |
| Thin bar with a dot under each link | A joint: the scheduler's tree names something there, but nothing says it is a switch. A link ends on the bar because which switch it uses is not known. It carries no counts. |
| Chord between two groups | The two groups reach each other directly, with no switch between them. Used when the groups stand [on a ring](#groups-that-all-reach-each-other). |
| Double line with a dot for each group | The same, where there is no ring: two groups, or groups nested inside larger ones. The caption between the two lines gives the links between each pair and in all, when the preset says them. |

Where there is a double line, pointing at a group lights its own links to it and every other
group's, and its card gives the links between each pair once. The double line has a card of its own.
When two rows of groups make the nodes larger, the groups are set in two rows with the bar or double
line between them. Leaves of very unlike sizes in one group stand largest first.

### Groups that all reach each other

A dragonfly, a dragonfly+ or a Slingshot machine whose groups are all joined to each other is drawn
as a ring, from three groups on. The groups stand in order, clockwise, on two facing arcs, and one
chord joins every pair across the middle. Each group turns its inner side to the middle: its spine
switches when the preset gives their number, otherwise a joint.

- At rest the chords are faint. With more than 40 groups they can no longer be told apart and read
  as one even fill, with a caption in the middle.
- Pointing at a group lights its chords. Its card stands in the middle and gives the links to each
  other group, or says that the count is not known.
- Choosing the nodes of two groups lights their chord, with its count beside it.
- Zoomed into a group, a lit chord that leaves the window is named after the group at its other end.
- In the Jobs mode a job spread over several groups lights the chords between them. In the Traffic
  mode a chord takes the estimate for its pair of groups where there is one.
- With the arrow keys, left and right step along an arc, up and down cross to the other one.

CRAB draws a chord for every pair because the join says every pair is linked. How many links a pair
has, and which spine each one ends on, is shown only when the preset says it.

A group that only holds switches, such as a dragonfly group, is a frame and never a box. A number
is shown only when the preset or the scheduler gives it.

A large tree with a core level draws each core switch as a thin line across the top of the map,
with its name at the left and the cables that reach it ending on a mark in its middle. Zoom in until
the line is tall enough to carry the name, for example `core 3.4`. A smaller machine draws its core
switches as boxes. Where a preset gives a switch count for a group, the map draws that many switches
in a row over the group's leaves. Which of them a link leaves from is not known, so links to another
group start at a bar over the row.

How much you see depends on the zoom:

| Zoom | What is drawn |
|------|---------------|
| Whole machine | One frame for each cell (or group, on a dragonfly), with its leaves and nodes as small tiles. |
| A cell | Its leaf switches, their uplinks and the cables to the core. A leaf switch is named, with how many nodes and uplinks it has when there is room. |
| Nodes | Each node's name and state, from a somewhat larger size the job and user on it, and larger still its hardware and links. |
| One node, large enough to read its smallest text | The inside of the node: its CPUs, memory, GPUs and network cards, and how they are wired. |

A node shows every network cable it has: the active ports of the high speed network that
`crab probe` found on a node of its kind, else the count the preset writes (`node_links`), else one
line. Its card says `measured` for the first, and says what the preset writes when that differs.
From far out the cables are drawn as one line, and the two nodes of one tray that share a port show
one line to the switch.

A cluster with no cells, such as a lab of a few nodes, shows its nodes straight away.

To move around:

- Scroll to zoom and drag to pan.
- Click a cell, a leaf or a node to go one level in. A click on a node also selects it, and a click
  on a node that already fills the map opens the [node view](#the-node-view).
- Click empty space, or press Esc, to go one level out.
- **+**, **−** and **Fit** in the corner zoom in, zoom out and show the whole map again.
- While you are zoomed in, a small overview in the corner shows which part of the machine you see;
  drag in it to move there.

Every wire inside a node comes from the preset or a probe. Where the wiring is not known, the parts
are drawn dashed and the drawing says so. The inside fades in once and then only grows with the
zoom. The line at its foot says where it comes from: a probe of this node or of one with the same
hardware, the site's documentation, or the scheduler alone.

The **Network from** label in the top left corner of the map opens **Where this comes from**: a short table that says,
for the tree, the shape of the network, the nodes and the cables, whether each was read from the
scheduler, measured, taken from documentation or is not known.

A cluster of up to 160 nodes is drawn as cards, and its nodes are grouped by hardware. Under one
leaf switch (or in a flat cluster) the nodes with the same GPUs, cores and memory form one labelled
block, such as "2× Quadro RTX 6000 · 64 cores · 256 GB · 7 nodes", with the GPU nodes first, then
the nodes with the most memory, then the rest. Memory that differs by a few MB is one size. A thick
trunk runs from the switch bar to each block, and a thin cable from there to every node. A card
shows the node name, its state as a stripe on its left edge with a glyph and the word, a box for each
GPU, and the cores and memory as bars against the largest node. Zooming in on a card brings in the
inside of the node. A cluster of one hardware kind is drawn as one grid, without blocks.

A flat cluster has no switch on the map unless its preset describes one with
[`fabric_physical`](../reference/presets.md#flat-cluster-with-one-switch): the switch is then drawn
with its port count and rate, and its card says the switch is described, not measured.

The layout follows the cluster's shape, as the preset declares it (see
[`fabric_hint`](../reference/cli.md#declared-layout)):

- A tree, the default, is drawn as cells and leaves.
- A dragonfly is drawn as a ring of groups, see
  [Groups that all reach each other](#groups-that-all-reach-each-other).
- A tree with more than cells, leaves and nodes is drawn as frames inside frames, one for each level,
  and the levels need not be equally deep.
- A torus or a mesh, of one to six dimensions, is drawn as a grid of nodes, with one panel for each
  plane of the dimensions past the second. Pointing at a node shows its neighbours, those reached around the
  edge included, and the links to them. It has no cable load in the Traffic mode yet.
- When nothing says how the switches are wired, the map draws the blocks and says the wiring is not
  described. It never draws a link nobody declared or measured.

Hover to see a card. What the pointer picks follows the zoom: from far out a whole cell, closer a
leaf, then a single node. Hold Ctrl (Cmd on macOS) to pick the smallest thing under the pointer at
any zoom. A pointed cell lights its frame and its cables to the core, and the rest of the map stays
as it was.

The card gives a few facts for what you point at: for a node its state, hardware, leaf and the
switches over it; for a leaf or a cell how many nodes it has and how many are in use, with its
cables; for a cable where it runs from and to. The side panel adds where the network description
comes from and the host names of the pointed group. The key at the bottom left of the map names what
the colours, glyphs and cables mean.

### The cable key

| Cable | What it is |
|-------|------------|
| node cable | From a node to its port on a leaf switch. |
| switch uplink | From a switch to the switch one level up. |
| direct link | From a group towards the other groups: a chord of the ring, or a strand to the double line. |
| local link | A link between two leaf switches of one group, drawn as an arc over the leaves. |
| global link | A link between two groups of a dragonfly, declared by the preset. |
| torus link | A link between neighbouring nodes of a torus. |

The key lists only the kinds of cable on screen at the current zoom.

## State mode

State mode colours each node by what Slurm says about it. Every state also has a glyph, so the map
reads without colour:

| State | Glyph |
|-------|-------|
| idle | ○ |
| mixed | ◐ |
| allocated | ● |
| reserved | ◆ |
| drained | ╱ |
| down | ✕ |
| off | − |
| other | ? |
| no state | · |

`no state` means the node is in none of the states Slurm reported. The key adds the number of nodes
in each state. The states are read again every 45 seconds while the page is open and the browser
tab is visible.

A preset that does not use Slurm has no node states: every node shows `no state`, and a line says so.

## Jobs mode

Jobs mode colours each node by the user whose job holds it. Your jobs have a colour of their own,
and so do the six users holding the most nodes; everyone else shares one calm colour. Neighbouring
jobs of one user differ a little in shade. A node several jobs share has its top right corner folded
off. Its hover card names the first few jobs and counts the rest; the node view lists all of them,
with the GPU share where Slurm reports one and the time left.

The side panel becomes the jobs rail. It starts with how many nodes are busy and how many of them
are shared, and has three tabs:

- **Running**, the largest jobs first. The tasks of an array job fold into one row with their number;
  the arrow opens it.
- **Pending**, with how long each job waits. The reasons are summed first in plain words (`wait on
  priority`, `wait on another job`); click one to keep only those jobs.
- **Users**, with the nodes, running jobs and pending jobs of each.

**mine**, **crab** (jobs CRAB submitted) and a search box for the id, user or name narrow the list. A
dashed outline on the map marks the nodes Slurm plans to give a pending job.

Point at a job or a user, or at a node on the map, to light its nodes and dim the rest. Click a row to
select its nodes. Shift-click adds them to the selection, and Alt-click takes them out.

The queue is read every 30 seconds while this mode (or the Traffic mode, or an open node view) is
showing. A poll brings only the jobs that changed.

**Your own running jobs** carry a second line in the rail: the CPU time of each step, the peak
memory and the energy (for example `batch 00:12:05 · peak 3.1 GiB · 4.2 kJ`). The node view of one
of your jobs shows the same line, with a thin bar for the peak memory against the node's memory.
The numbers are asked for (`sstat` and `sacct`) only while Jobs mode, or a node of your own job, is
open; a site that denies either leaves it out.

**The machine pulse** is one line in the page header: the running and waiting jobs of the whole
machine and the scheduler's backfill cycle (`2,852 running · 4,819 waiting · cycle 25 s`). Hover it
for each partition's nodes, CPUs and GPUs. It is read when the page opens, every minute while the
tab is visible, and on **Refresh**. A site that does not let you read the scheduler's counters
shows no line; the reason is the tooltip of the note under the header.

**Where would it land?** at the top of the rail asks Slurm where a job of a given shape would run,
without submitting anything (`sbatch --test-only`). Give the number of nodes, the GPUs per node
(the most a node here has, to start with) and the time limit, then press **Ask**. The answer says
when Slurm expects to start it, in the cluster's own clock (`in 2 d 7 h · Wed 16:16`), the partition
and how many nodes, and the nodes it would take are outlined with a bold dashed line on the map.
When Slurm refuses the shape, its message is shown as it is. **Clear** takes the outline away. It is
an estimate: the queue moves, and the nodes can be different when the job really starts.

!!! note "Some sites show you only your own jobs"
    Some sites set Slurm's `PrivateData=jobs`, so `squeue` lists only your jobs and the machine
    looks emptier than it is. The rail then says `This cluster shows only your jobs`. Treat a free
    node on such a cluster with care: it can be busy with someone else's job.

## Traffic mode

Traffic mode colours and thickens the cables by how loaded they are. A tag in the corner of the
map, `source`, says where the numbers come from:

| Source | Where the numbers come from |
|--------|-----------------------------|
| measured | Counters read on the network cards of the nodes of your own running jobs, and the per-link loads an administrator publishes (see [Admin link loads](../reference/configuration.md#admin-link-loads)). Shown as a share of the link rate. |
| estimated | Worked out in the browser from which running jobs span which cables. A job of *N* nodes is taken to send the same amount between every two of its nodes, so a cable carries more load when more of a job sits on each side of it. A job inside one leaf loads nothing. Between groups that reach each other directly, two groups' traffic is shared over the links the preset counts for that pair; without the count, those links get no colour. These numbers are relative to the busiest cable, never Gb/s. |
| none | There is nothing to measure and nothing to estimate. Every cable is dashed. |

When both a measurement and an estimate exist, the measurement is drawn, and the side panel offers
a **measured** and an **estimated** button to switch. A dashed cable means no data for that cable:
nothing was measured there, or its share is not known.

A measurement runs [`crab traffic`](../reference/cli.md#crab-traffic), which uses `srun --overlap`
inside your own running jobs. It submits no job and takes no resources from them, but it can take
a minute. The next one starts 20 seconds after the last one ends, and only while this mode is
open. With no running job of yours there is nothing to measure, and the map uses the estimate when
there is one.

With measured numbers, a node's own cable shows the rate of its busiest network card. Hover a node
to see each card's Gb/s out and in.

The side panel lists, for each kind of cable, how many are loaded and the busiest one, and the notes
and failures of the measurement (a node that gave no counters, a link file that is out of date).

## Select nodes

The map, the group list, the hostlist box and the result bar all read and write one selection.

On the map:

| Action | Effect |
|--------|--------|
| Click a node | Select it, replacing the selection, and zoom in on it. |
| Shift-click a node, a leaf or a cell | Add it to the selection. |
| Alt-click | Take it out of the selection. |
| Click empty space | Go one level out; on the whole map, clear the selection. |
| Shift-drag | Draw a box and add the nodes in it. |
| Alt-Shift-drag | Draw a box and take the nodes in it out. |
| Double-click a node | Open the [node view](#the-node-view). |

Beside the map:

- **Groups** (the side panel) lists the switches as a tree with their node counts and how many are
  idle. Click a row to select the group, or take it out when it is fully selected. Double-click a
  row to zoom the map to it. The tree is also the way to select with the keyboard (see
  [Keyboard](#keyboard)).
- **Hostlist** is a text box that always shows the selection as a compact Slurm hostlist, such as
  `node[0001-0180]`. Type or paste a hostlist and the selection follows after a short pause, or at
  once when you press Enter. A list that cannot be read only says why, and the selection stays as it
  was. Names that are not nodes of this cluster are listed under the box, and the others are still
  selected.
- The filters over the map dim the nodes that do not match: **Partition**, **GPU type**,
  **Feature** and **Idle now**. Chosen values inside one filter add up (any of them), and the
  filters together narrow (all of them). **Select matching** selects the nodes that pass, and
  **Clear filters** removes the filters. A filter with a single value on this cluster is left out,
  because it would filter nothing.
- The result bar at the bottom says what the selection is (`10 nodes · 1 cell · 1 leaf ·
  4 GPUs/node`) and how many selected nodes are in each state. **Copy hostlist** puts the hostlist
  on the clipboard. **Undo** and **Redo** step back and forward through your selection changes
  (the button's tooltip names the step). **Clear** empties the selection.

## The node view

Double-click a node, or press Enter while the pointer is over a node (or when exactly one node is
selected). A drawer opens over the map, and on a narrow window it fills the screen. **Close** or
Esc closes it and puts the focus back where it was.

The view draws the inside of the node:

- The network cards at the top, with the leaf switch each port plugs into.
- The PCIe switches, and the GPUs with their NVLinks. An NVSwitch is drawn as one bar when every
  GPU pair is linked through it.
- The CPU sockets, each with its NUMA domains, its cores and its memory.

Hover or focus a part to light the parts it is wired to. A line under the drawing names the part and
says where each fact came from.

The facts come from three places:

- Slurm gives the state, the CPU and GPU counts, the memory and the features.
- The preset's [`topology`](../reference/presets.md#topology) block, when it has one.
- A probe, which gives the NUMA layout, the network cards and how the GPUs are wired
  (`nvidia-smi topo -m`). A live probe runs through a job of yours that is already on the node. A
  node with no job of yours uses the last probe saved for that node, else the last one saved for a
  node of the same hardware. The line under the drawing says which.

What none of them knows is said as missing, with the reason, and is never drawn as if it were known.
**Matrix** shows the raw `nvidia-smi topo -m` table instead of the drawing; it is off when the probe
has no such table. **Refresh** asks the cluster again.

## Keyboard

Everything the pointer does has a keyboard way. The map announces the number of selected nodes to
screen readers each time a selection changes on it.

**Group list** (focus a row first):

| Key | Effect |
|-----|--------|
| Up, Down | Move to the previous or next row. |
| Home, End | Move to the first or last row. |
| Right | Open the group; on an open group, step into its first child. |
| Left | Close the group; on a closed one, step out to its parent. |
| Space | Select the group, or take it out when it is fully selected. |
| Enter | Zoom the map to the group. |
| Ctrl-Z | Undo the last selection change. |
| Ctrl-Y or Ctrl-Shift-Z | Redo it. |

**Map** (focus the canvas first, by clicking it or tabbing to it):

| Key | Effect |
|-----|--------|
| `+` or `=` | Zoom in. |
| `-` | Zoom out. |
| `0` | Fit the whole map. |
| Arrow keys | Step to the neighbouring group, leaf or node; the map follows. |
| Enter | Open the node view of the node under the pointer, else of the one selected node. |
| Esc | Clear the selection; with nothing selected, go one level out. |
| Ctrl-Z, Ctrl-Y, Ctrl-Shift-Z | Undo and redo. |

**Page:**

| Key | Effect |
|-----|--------|
| `/` | Focus the hostlist box. |
| Esc | Close the node view. |

The **State**, **Jobs** and **Traffic** switch is three toggle buttons, so Tab and Space or Enter
work on them.

## Where the data comes from

What the map draws is measured first: a node's inside comes from a `crab probe` of that node or of one
with the same hardware, and only where nobody measured one does the site's documentation (the preset)
stand in, marked as such. CRAB jobs measure the kinds they run on; for the rest, run
[`crab probe --submit`](../reference/cli.md#measure-a-cluster) on the cluster. Switch wiring cannot be read
by an ordinary user on the clusters CRAB was tried on, so it comes from the scheduler's switch tree and
from the documentation. The `facts` of [`crab fabric`](../reference/cli.md#crab-fabric) say for each
thing which of these it is.

The dashboard runs these commands on the cluster, through the connection you made in
[Connect a cluster](dashboard.md#connect-a-cluster). Each one adds `--preset` with the profile's
preset when it has one.

| Command | Used for |
|---------|----------|
| `crab fabric --json` | The switch tree and the hardware profiles. `--json` prints one line of JSON. |
| `crab fabric --state --json` | The state of every node. `--state` prints the states instead of the tree. |
| `crab fabric --node HOST --json` | The node view. `--node HOST` describes the one node `HOST`. |
| `crab jobs --json` | The jobs rail and the Jobs mode. `--usage` adds the usage of your own running jobs. |
| `crab fabric --pulse --json` | The machine pulse in the header. `--pulse` prints the scheduler's counters and the partitions' totals. |
| `crab fabric --forecast --json` | "Where would it land?". `--forecast` runs `sbatch --test-only` for the shape, with `--nodes`, `--gpus-per-node` and `--time`. |
| `crab traffic --json` | The measured traffic. |
| `crab probe --missing --json` | The hardware kinds and which were measured. `--missing` lists them. |
| `crab probe --submit --json` | One job of 1 node for 2 minutes per unmeasured kind, after you confirm. `--submit` sends them, `--kind ID` picks one, `--dry-run` only shows them. |

What a site can hide or leave out changes what the map shows:

- **No switch tree.** When Slurm prints no switch topology (the topology plugin is missing), CRAB
  uses the preset's [`switches`](../reference/presets.md#switches) map, and without one the whole cluster is a
  single flat group. The map then has no cells: it is one block with all the nodes. The `notes` of
  the answer say which source was used.
- **Only your jobs.** A site that sets `PrivateData=jobs` shows you only your own jobs, so the Jobs
  mode and the traffic estimate see only those. The rail says so.
- **No Slurm.** A preset that does not use Slurm has no node states, no queue and no running jobs
  to measure. The map shows the hosts of the preset, and the states, jobs and traffic say they are
  not available.
- **Slingshot cards.** The measurement lists a Slingshot network card but reads no counter from it,
  because the file format is not verified. Its cable is dashed.

### A site that hides node details

Some sites set Slurm's `PrivateData=nodes`, so a normal user cannot read node details: `sinfo` and
`scontrol show node` fail with `Access/permission denied`. The dashboard reads the cluster's
[fabric](../glossary.md#fabric) with [`crab fabric`](../reference/cli.md#crab-fabric), and on such
a site that data has the switch tree and nothing more:

- The hosts and the switches over them are known, from `scontrol show topology`. Partitions, GPU
  counts, hardware and the state of other people's nodes are unknown, and the answer says so
  (`node_facts: "hidden"` and a note) instead of showing them as empty or idle.
- Only the nodes of your own running jobs have a state (allocated). The state answer is marked
  `partial`: a host with no state is unknown, not free.
- One node can still be described when you have a running job on it: the dashboard probes it
  through your job (`srun --overlap`, no new job) and takes the cores, memory, GPUs and network
  cards from the probe. On a node you have no job on, only a probe cached earlier can say anything.
- Checking a layout that needs CRAB to pick nodes (`switch` labels or `within`) cannot work there:
  the check says that CRAB cannot pick nodes before the run.
- If the switch tree cannot be read either, there is no fabric to show, and the note names both
  causes.

#### What you can still see

Such a site often hides other people's jobs too (`PrivateData=jobs`, `usage`, `users`). A normal
user can still read four things, and the dashboard's API serves each of them:

- **The machine's load.** [`crab fabric --pulse`](../reference/cli.md#crab-fabric-pulse) reads
  `sdiag` and `scontrol show partition`: how many jobs run and wait on the whole machine, how long
  the scheduler's cycles take, and the node, CPU and GPU count and time limit of each partition.
  It names no job and no user. A part the site refuses is empty, with its reason.
- **A forecast.** [`crab fabric --forecast`](../reference/cli.md#crab-fabric-forecast) asks
  `sbatch --test-only` when and on which nodes a job of a given shape (nodes, GPUs, time, QoS,
  account) would start. Nothing is submitted. A refusal, such as a QoS limit, comes back as a
  reason.
- **Your own jobs' usage.** [`crab jobs --usage`](../reference/cli.md#live-usage-of-your-own-jobs)
  adds the live CPU and memory of each step (`sstat`) and the energy used so far (`sacct`) to your
  own running jobs.
- **A probe inside your job**: the node probe from the list before this one.

Everything else about the other users' jobs and the nodes' state stays unknown, and the answers
say so instead of showing it as empty.

## See also

- [Choose nodes for a layout group](choosing-nodes.md): the same map as a picker for the Layout pane.
- [`crab fabric`](../reference/cli.md#crab-fabric), [`crab jobs`](../reference/cli.md#crab-jobs) and
  [`crab traffic`](../reference/cli.md#crab-traffic): the commands behind the map, and their JSON.
- [ADR-051](../dev/dashboard/decisions/adr-051-fabric-facts-as-a-tree-of-levels.md): why the fabric
  is a tree of levels.
