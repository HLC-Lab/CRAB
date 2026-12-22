#!/usr/bin/env bash
# The final runs one after the other: wait for an empty queue, set the state (state.py), submit its
# config, wait for the job, show its results (results.py).
#   examples/nplb/run_all.sh [STATE...]        e.g. sr-off_ar-off_nplb-on; default: the five after the first
#                                              run (sr-on_ar-off_nplb-on), few changes, AR last;
#                                              the switches refuse AR and NPLB together
#   examples/nplb/run_all.sh --try [STATE...]  no run: set each state and measure for a minute what
#                                              net_check.py --quick shows, then one table; default: all six
# Run state.py once before, so that the switch password is kept. A state that cannot be set is skipped and
# named at the end; a run with failed tests does not stop the others. At the end the network goes back to
# sr-on_ar-off_nplb-on, as the lab gave it. It goes on when the terminal closes; Ctrl-C stops it (a
# submitted job goes on). Everything it prints is also in <checkout>/local/nplb-work/run_all.log.
# Exit 0 when every state was done and the network is back, else 1.
# Env: SBATCH_PARTITION and NODES (set by lab_setup.sh), RUN_ALL_WAIT (seconds between looks, default 30).
set -u
trap '' HUP

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
checkout=$(cd "$here/../.." && pwd)
wait_s=${RUN_ALL_WAIT:-30}
start=sr-on_ar-off_nplb-on
try=
[[ ${1:-} == --try ]] && try=1 && shift
states=("$@")
if ((${#states[@]} == 0)); then
    states=(sr-on_ar-off_nplb-off sr-off_ar-off_nplb-off sr-off_ar-off_nplb-on sr-on_ar-on_nplb-off
        sr-off_ar-on_nplb-off)
    [[ -n $try ]] && states=("$start" "${states[@]}")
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
skipped=()
table=()
for i in "${!states[@]}"; do
    state=${states[i]}
    say "$((i + 1)) of ${#states[@]}: $state, waiting for an empty queue"
    wait_empty
    if ! "$here/state.py" "$state" </dev/null; then
        say "SKIPPED $state: it cannot be set"
        skipped+=("$state")
        table+=("$(printf '%-22s CANNOT BE SET' "$state")")
    elif [[ -n $try ]]; then
        table+=("$(printf '%-22s %s' "$state" "$("$here/net_check.py" --quick 2>&1 | tail -n 1)")")
        echo "${table[-1]}"
    elif ! .venv/bin/crab run -p nplb_h100_gpu "$here/final/$state.json"; then
        say "SKIPPED $state: it was not submitted"
        skipped+=("$state")
    else
        sleep "$wait_s"
        wait_empty
        "$here/results.py"
    fi
done
wait_empty
say "back to $start"
back=0
"$here/state.py" "$start" </dev/null || back=1
((${#table[@]})) && printf '%s\n' "" "${table[@]}"
((back)) && say "NOT back to $start: run examples/nplb/state.py $start"
if ((${#skipped[@]})); then
    say "DONE, but not these: ${skipped[*]}"
    exit 1
fi
say "ALL DONE"
exit "$back"
