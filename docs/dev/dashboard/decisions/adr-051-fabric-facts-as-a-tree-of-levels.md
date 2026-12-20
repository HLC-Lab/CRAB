# ADR-051 · Fabric facts are a tree of typed levels from declared sources

- **Date:** 2026-12-18
- **Status:** accepted

## Context

The dashboard has to show and select nodes on clusters from a 4-node lab to tens of thousands of
nodes. The engine knew each host's switch chain (ADR-050, ADR-043) but nothing typed above the
leaf, and nothing about the GPUs, memory or state of each node. A picker needs all of it, in a
shape that is small to send and cheap to cache, and the dashboard must not parse scheduler text
itself.

## Decision

**One generic tree, built by `crab fabric`.**

- **The model.** Levels from the leaf up, named by the preset's `fabric_levels` (default `leaf`,
  `level1`, ...). Groups, one per switch, each with a parent, a host list and a count. Hardware
  profiles, one per distinct kind of node, each with a host list. There is no per-system code: a
  fat tree, a dragonfly and a lab of four hosts are the same structure.
- **Declared sources, in order.** The scheduler's switch tree (`scontrol show topology`), else
  the preset's `switches` map, else one flat group. Hardware and state come from one grouped
  `sinfo` call, with host lists collapsed. Never a query for each node.
- **State apart from structure.** Node state is its own payload, `crab fabric --state`: one host
  list for each state bucket and a UTC time. The static fabric has no state, so a client can
  cache it and compare its `hash` to see that nothing changed.
- **The engine is the authority.** The backend forwards `crab fabric` and the frontend never
  parses scheduler text. `CONTRACT_SCHEMA` stays as it is; the fabric payload has its own
  `fabric_version`.
- **Later facts join by source.** Facts measured later, such as a probe job, arrive as another
  `source` label on the same model. They do not need a new model.

## Alternatives considered

- Per-system plugins (one for each topology family): code instead of data, and each system needs
  someone to finish it.
- A graph of switches and links: the data is a containment tree; links between groups are an
  overlay for later.
- `scontrol show node` for each node: megabytes of text at 20,000 nodes, and a load on the
  scheduler daemon.
- Node state inside the static payload: it would change the hash every poll and defeat the
  cache.
- Torus coordinates now: no cluster in use needs them yet; they can join the same model as
  another kind of level when one does.

## Consequences

Torus machines show a flat view, or the preset's `switches` map, until a layout for them exists.
A switch with hosts is a leaf; any other switch sits at its height over the deepest leaf under
it, so an uneven tree (a leaf straight under the top switch) keeps its top at the top. A switch
that has hosts and is also an uplink stays a leaf and a note says so. A switch under two parents at the same level keeps the parent of the first host in natural
order, with no note. A preset `switches` map that names hosts the scheduler does not list adds a
note to the fabric. See [`crab fabric`](../../../reference/cli.md#crab-fabric).

## Layout hints (amended 2026-12-20)

The dashboard has to draw machines that are not fat trees, so the payload can say how: a
`layout_hint` (`tree` by default, `dragonfly`, `torus`, or `flat` for one group), optional `links`
(cables between groups that are not parent and child, such as dragonfly global links) and optional
`coords` (torus positions). Slurm prints only a containment tree, so the hint, the links and the
coordinates are declared by the preset (`fabric_hint`, `fabric_torus_dims`) and carry
`source: "preset"`; they are never presented as measured. The keys are additive: `fabric_version`
stays `1`, a reader ignores keys it does not know, and an older payload without them reads as `tree`
(or `flat`). This supersedes the rejected "torus coordinates now" alternative above: they join the
same model as an optional key, not as another kind of level. See
[`crab fabric`](../../../reference/cli.md#declared-layout).
