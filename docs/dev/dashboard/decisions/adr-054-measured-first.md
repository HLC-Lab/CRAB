# ADR-054 · Measure the hardware first, and say where every fact comes from

- **Date:** 2026-12-24
- **Status:** accepted

## Context

`crab probe` describes a node completely in seconds, but only through the user's own running job on it
or `crab probe --save` run by hand, so a new machine showed guesses or nothing. The switch wiring cannot
be read by a user on the large sites tried (`/dev/infiniband/umad*` is root only), so measuring covers
the nodes, not the network.

## Decision

- A Slurm job probes one node of each unmeasured hardware kind (profile key) before its first app, as a
  step of the job with its own time limit. `global_options.measure_nodes: false` turns it off.
- `crab probe --missing` lists the kinds; `--submit` sends one 1-node, 2-minute job per unmeasured kind
  through the scheduler's usual submit, under the preset's account and partition rules.
- A probe stands for: its node, the same profile key, then the same CPUs, memory and GRES under other
  features (`probe-cache-hardware`), since sites split identical nodes by admin tags.
- The fabric payload carries `facts`: per item a source (scheduler, measured, preset, none) and a detail.
  It is outside the fabric hash.
- A node profile carries `network_ports` when a probe stands for it: its active InfiniBand ports (on a
  node with no InfiniBand, the Ethernet ports the probe lists as RDMA), the rate of each, the node probed
  and when. The node's own cables are shown from it, ahead of the preset's `node_links`; where the two
  differ, `note` says what the preset wrote. The cables between switches stay what somebody documented.

## Alternatives considered

- Read the wiring with `ibnetdiscover`: needs root on the sites tried.
- A daemon or an admin-run collector: CRAB runs as the user and needs no AI or admin to describe a system.
- Probe only when the dashboard asks: leaves a new machine blank until someone knows to ask.

## Consequences

A job on a new kind starts a few seconds later, once. A probe of a same-hardware node with other features
could differ (another firmware or cabling); the note says it is that case.
