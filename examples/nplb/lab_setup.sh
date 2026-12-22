# Installs this checkout on the NPLB H100 lab and loads its environment (Open MPI path, proxy,
# the lab presets, CRAB's virtual environment). Source it from the checkout root, in bash:
#
#     . examples/nplb/lab_setup.sh
#
# Then `crab run -p nplb_h100_gpu examples/nplb/final/<state>.json` submits a test.
# Running it again only reloads the environment. It also looks up the lab's Slurm partition (the last
# one named h100_4nodes*), exports it as SBATCH_PARTITION, which wins over the preset's, and puts its
# nodes in NODES.

_lab_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)

# The lab's proxy and PyPI settings live outside the repository (see examples/nplb/env.sh).
if [ ! -f "$_lab_root/local/nplb_env.sh" ] && [ -f /root/crab/CRAB/local/nplb_env.sh ]; then
    mkdir -p "$_lab_root/local"
    cp /root/crab/CRAB/local/nplb_env.sh "$_lab_root/local/nplb_env.sh"
fi

mkdir -p "$_lab_root/local/presets"
cp "$_lab_root"/examples/nplb/presets/*.json "$_lab_root/local/presets/"

. "$_lab_root/examples/nplb/env.sh"

# The wrappers at a fixed release, so later changes to them never reach this test.
if [ ! -d "$_lab_root/wrappers" ]; then
    git clone -q -b v1.7.1 https://github.com/HLC-Lab/crab-wrappers.git "$_lab_root/wrappers"
fi

if [ ! -x "$_lab_root/.venv/bin/crab" ]; then
    make -C "$_lab_root" core
fi

. "$_lab_root/.venv/bin/activate"
cd "$_lab_root" || true

_lab_part=$(sinfo -h -o %R 2>/dev/null | grep '^h100_4nodes' | sort -u | tail -n 1)
if [ -n "$_lab_part" ]; then
    export SBATCH_PARTITION="$_lab_part"
    NODES=$(sinfo -h -N -p "$_lab_part" -o %N | sort -u | paste -sd' ' -)
    export NODES
    echo "partition: $SBATCH_PARTITION"
    echo "nodes: $NODES"
else
    echo "warning: no h100_4nodes* partition; pick one from sinfo and export SBATCH_PARTITION=<name>"
fi
unset _lab_root _lab_part
