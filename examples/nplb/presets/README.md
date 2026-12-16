# NPLB presets

The preset of the NPLB H100 test cluster, as a file to copy into your overrides folder. CRAB ships
no preset for it. See [section 2 of the NPLB campaign README](../README.md#2-preset) for the
commands and the other launcher choices.

| File | What it does |
|------|--------------|
| `nplb_h100.json` | The complete preset `nplb_h100` of the 4-node H100 test cluster: Slurm partition `h100_4nodes`, Open MPI's `mpirun` (dialect `openmpi4`) over UCX, `--allow-run-as-root`. `bringup.sh` runs its jobs with `-p nplb_h100`. |
| `nplb_h100_gpu.json` | The preset `nplb_h100_gpu`: the same as `nplb_h100`, plus the CUDA-aware `mpirun` (`launchers.mpirun.command`, `/root/crab/lab/ompi-cuda/bin/mpirun`) and an `env` `LD_LIBRARY_PATH` that puts the lab's CUDA-aware UCX, CUDA 12.3 (and 12.8, for a node that lost 12.3) and that Open MPI first, so Blink `-gpu` runs launch through it. It needs `~/crab/lab/ompi-cuda` and `~/crab/lab/ucx-cuda` built on the nodes. Use it as `-p nplb_h100_gpu`. |

Copy both files together into the overrides folder (`local/presets/` in a checkout, `~/.config/crab/presets/` in a
pip install; `crab info` prints the one in use), then check it with `crab presets show nplb_h100`.
For another cluster, copy it under a new file name, rename the preset and change the partition.

## Topology and switch facts (`nplb_h100_gpu`)

`nplb_h100_gpu` carries the `topology` and `switches` map of one lab node type, so `bind` and
`layout` need no device or host names in a test config.

What was measured in October on the lab nodes (probe and LLDP, as recorded in `gpu_set.py`): 8 H100
GPUs and 16 ConnectX-8 ports per node; GPUs 0-3 and their ports are on NUMA 0 (socket 0) and GPUs
4-7 on NUMA 1 (socket 1); the f0 port of GPU i is the i-th entry of `NICS` (`mlx5_0:1`, `mlx5_2:1`,
`mlx5_4:1`, `mlx5_8:1`, `mlx5_10:1`, `mlx5_12:1`, `mlx5_14:1`, `mlx5_16:1`), behind the same PCIe
switch as its GPU. The pods (leaf pairs) are node110 on Leaf5/Leaf6, node114 and node115 on
Leaf1/Leaf2, node116 and node117 on Leaf3/Leaf4, with two spines above all leaves.

What is derived or still to confirm:

- The f1 port names are the next `mlx5` index of each card (`mlx5_1:1`, `mlx5_3:1`, `mlx5_5:1`,
  `mlx5_9:1`, `mlx5_11:1`, `mlx5_13:1`, `mlx5_15:1`, `mlx5_17:1`): **derived, confirm with `crab probe` on a lab node**.
- The `numa` core ranges assume 40 cores per socket (`0-39` socket 0, `40-79` socket 1): only the
  eight card cores (0-3 and 40-43) were measured, so the core ranges are to be confirmed with
  `crab probe`.
- The `card` labels (`00:00` to `07:00`) only pair the two ports of each card for
  `bind.nic.ports: 2`; replace them with the PCI slots `crab probe` reports.
- The `switches` map gives each node its pod as a single leaf label. CRAB's preset map has one
  label per host, so the two spines are the implied common level above two distinct pod labels,
  which is what a `layout` `near` rule asks for.
