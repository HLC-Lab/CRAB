# ADR-053 · The fabric states its joins, and what is not known stays unknown

- **Date:** 2026-12-23
- **Status:** accepted

## Context

The fabric of ADR-051 is a containment tree. The dashboard drew a cable for every tree edge, so it
showed things that do not exist: a top switch over cells that are wired to each other directly (a
dragonfly reads as a tree in Slurm, with one made-up root), one "uplink" from a leaf that has
eighteen, and, under the dragonfly hint, one cable for each pair of cells, a number nobody gave.

## Decision

The payload says what is linked to what, apart from the tree.

- **`joins`.** Each join links two sets (nodes, the switches of a level, or the groups of a
  level), inside one group of a level or across several, with a pattern, optional counts and rate,
  and its `source`.
- **Three sources, the better one first.** Joins the preset writes (`fabric_physical.joins`) and
  the one a layout hint adds; joins derived from the preset's counts; the scheduler's tree.
- **No count, no number.** A tree edge has `links: null`. A derived join does not divide a total
  over switches unless there is one switch on each side. When a group has fewer uplinks per switch
  than there are switches above, the pattern is `unknown`, not `every`.
- **`groups[].switch`.** A join across the groups of a level means the levels above are
  containers (`false`): no box, no cable, no load. A leaf or a documented group is `true`; a group
  only the tree names is `null`.
- **The scheduler's own word for a dragonfly.** `TopologyParam=dragonfly` gives the hint when
  the preset has none. The configuration is read once an hour, not on each poll.

`fabric_version` stays `1`: `joins` and `switch` are added keys. `links` stays in the payload,
empty, until no reader uses it; the invented pairs of the dragonfly hint are gone. The same change
covers two other statements the payload got wrong: nodes of hidden partitions now have facts, with
`no_access` saying which the user cannot use, and a preset's description of a node is used only on
a node it can describe.

## Alternatives considered

- A list of cables between named switches: nobody publishes which spine meets which, and a
  large machine has hundreds of thousands of them.
- A machine kind per topology (fat tree, dragonfly, torus) with its own rules: code for each
  family instead of data, against ADR-051.
- Dropping the made-up root from the tree: it is what Slurm says, placement uses the tree, and a
  group that is only a frame says the same to a reader.

## Consequences

A reader draws from `joins` and `switch`, not from the tree alone. A cluster with no preset shows
its tree with no counts. Rails, a torus of switches and other wirings fit the same fields; a list
of explicit pairs would need a new key.
