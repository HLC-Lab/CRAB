# Fabric fixtures

## `three_level_161_leaves_topology.txt`

A real `scontrol show topology` capture from a production GPU system whose Slurm hides node
details from users (`PrivateData=nodes`): 3 levels, 161 leaf switches, 7 612 hosts.

- Level 0: 161 leaf switches (90 with 72 hosts, 70 with 16 hosts, one with 12 hosts).
- Level 1: 10 switches (3 above 30 leaves each, 7 above 10 leaves each).
- Level 2: one top switch, `core`, above the 10 level-1 switches and, directly, above the
  12-host leaf (the login and data hosts). That leaf skips level 1, so the tree is uneven.
- Link speed is 1 on every switch.

There is no `sinfo` capture for this system: `sinfo` and `scontrol show node` are denied to
users there. Only the switch tree is known.

The text is anonymised: hosts are `node0001`... in order of first appearance on a leaf line,
leaf switches `sw001`..., level-1 switches `spine01`..., and the top switch keeps the generic
word `core`. Counts, levels and link speeds are exactly the captured ones. Hosts that were
separate hostlist ranges per rack are now consecutive, so each list is shorter than the original.

Used by `tests/test_fabric_capture_three_level.py`.
