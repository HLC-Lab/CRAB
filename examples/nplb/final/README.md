# Final 4-node NPLB tests

This folder holds one config per network state: selective repeat (SR), adaptive routing
(AR) and NPLB, each on or off. All 8 run the same experiments. The file name is the state, and so is
the results folder: `data/nplb_h100_gpu/sr-on_ar-off_nplb-on_<date>_<time>/`. CRAB does not set or
read the network state, so set it on the NICs and the switches before each run.

```bash
crab run -p nplb_h100_gpu examples/nplb/final/sr-on_ar-off_nplb-on.json
```

Before the first run, check the nodes and do the short rehearsal (`check.json`: the same tests with
two sizes and one run each, a few minutes). `results.py` shows the newest run on one screen, also for
the runs after it:

```bash
examples/nplb/check.sh
crab run -p nplb_h100_gpu examples/nplb/final/check.json
examples/nplb/results.py
```

The files work with any 4 nodes. In host name order, the victim runs on the first and third node and
the aggressor on the second and fourth, 8 ranks per node, one GPU and its nearest NIC port per rank.
Nodes of one leaf pair have neighbouring names, so both apps cross the spines and meet on the same
leaf switches, where NPLB can act.

There are 12 experiments: 4 victims, each alone, against a steady all-to-all and against a bursty
one (10 ms bursts, 10 ms pauses, 16 MiB messages). The victims are a pairwise exchange, all-to-all,
all-gather and all-reduce on GPU memory, at 64 KiB, 1 MiB, 16 MiB and 64 MiB. The files are written by
[`make_final.py`](../make_final.py); change the data there and run it again.

| File | Selective repeat | Adaptive routing | NPLB |
|------|------|------|------|
| `check.json` | as it is | as it is | as it is |
| `sr-on_ar-on_nplb-on.json` | on | on | on |
| `sr-on_ar-on_nplb-off.json` | on | on | off |
| `sr-on_ar-off_nplb-on.json` | on | off | on |
| `sr-on_ar-off_nplb-off.json` | on | off | off |
| `sr-off_ar-on_nplb-on.json` | off | on | on |
| `sr-off_ar-on_nplb-off.json` | off | on | off |
| `sr-off_ar-off_nplb-on.json` | off | off | on |
| `sr-off_ar-off_nplb-off.json` | off | off | off |
