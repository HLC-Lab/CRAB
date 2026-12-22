#!/usr/bin/env bash
# The final runs one after the other: wait for an empty queue, set the state (state.py), submit its
# config, wait for the job, show its results (results.py).
#   examples/nplb/run_all.sh [STATE...]     e.g. sr-off_ar-off_nplb-on; default: the three with AR
#                                           off after the first run (sr-on_ar-off_nplb-on). The AR
#                                           states are named by hand: the leaves refuse AR while
#                                           they have more than one rail-group
# Run state.py once before, so that the switch password is kept. It stops when a state cannot be set and
# prints how to go on; a run with failed tests does not stop it. It goes on when the terminal closes;
# Ctrl-C stops it (a submitted job goes on). Everything it prints is also in
# <checkout>/local/nplb-work/run_all.log. Exit 0 at the end, 1 when it stopped.
# Env: SBATCH_PARTITION and NODES (set by lab_setup.sh), RUN_ALL_WAIT (seconds between looks, default 30).
set -u
trap '' HUP

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
checkout=$(cd "$here/../.." && pwd)
wait_s=${RUN_ALL_WAIT:-30}
states=("$@")
if ((${#states[@]} == 0)); then
    states=(sr-on_ar-off_nplb-off sr-off_ar-off_nplb-off sr-off_ar-off_nplb-on)
fi
for state in "${states[@]}"; do
    if [[ ! -f $here/final/$state.json ]]; then
        echo "run_all: no config final/$state.json" >&2
        exit 1
    fi
done
if [[ -z ${NODES:-} || -z ${SBATCH_PARTITION:-} ]]; then
    echo "run_all: run '. examples/nplb/lab_setup.sh' first" >&2
    exit 1
fi
mkdir -p "$checkout/local/nplb-work"
exec > >(tee -a "$checkout/local/nplb-work/run_all.log") 2>&1

say() { echo "[$(date +%H:%M)] $*"; }
wait_empty() { # an error of squeue counts as busy
    local jobs
    until jobs=$(squeue -h -p "$SBATCH_PARTITION" 2>&1) && [[ -z $jobs ]]; do sleep "$wait_s"; done
}

cd "$checkout" || exit 1
for i in "${!states[@]}"; do
    state=${states[i]}
    say "$((i + 1)) of ${#states[@]}: $state, waiting for an empty queue"
    wait_empty
    if ! "$here/state.py" "$state" </dev/null || ! .venv/bin/crab run -p nplb_h100_gpu "$here/final/$state.json"; then
        say "STOPPED before $state. To go on: examples/nplb/run_all.sh ${states[*]:i}"
        exit 1
    fi
    sleep "$wait_s"
    wait_empty
    "$here/results.py"
done
say "ALL DONE"
