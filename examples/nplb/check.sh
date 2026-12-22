#!/usr/bin/env bash
# Everything to check before the final tests, in about a minute. It mounts the shared folder where it is
# missing (mount.sh) and changes nothing else.
#   examples/nplb/check.sh [HOST...]     (default: the nodes in $NODES, set by lab_setup.sh)
# Steps: 1 shared folder, 2 node grid (node_tools.sh check: Slurm state, ports, GPUs, GPUDirect, MPI, UCX,
# Blink, SR), 3 each node against the preset's topology (crab probe --check), 4 nothing else running on
# the GPUs, 5 Blink programs of the tests, 6 MPI starts a process on every node, 7 Slurm queue.
# The last line is the verdict and names the failed steps. Exit 0 when all pass, 1 otherwise, 2 without hosts.
# Env: SSH (default ssh), LAB (default /root/crab/lab), PRESET (default nplb_h100_gpu).
set -u

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
checkout=$(cd "$here/../.." && pwd)
lab=${LAB:-/root/crab/lab}
read -ra hosts <<<"${*:-${NODES:-}}"
if ((${#hosts[@]} == 0)); then
    echo "check: no hosts; run '. examples/nplb/lab_setup.sh' first" >&2
    exit 2
fi
failed=()
on() { ${SSH:-ssh} -o BatchMode=yes -o ConnectTimeout=5 "$@" </dev/null 2>&1; }
cut_lines() { cut -c1-100 | head -n "$1"; }

echo "1. shared folder"
"$here/mount.sh" "${hosts[@]}" || failed+=(1)

echo "2. nodes"
grid=$("$here/node_tools.sh" check "${hosts[@]}" 2>/dev/null) || failed+=(2)
grep -v '^[[:space:]]*$' <<<"$grid" | cut_lines 16

echo "3. ports, GPUs and cores as in the preset"
for h in "${hosts[@]}"; do
    if out=$(on "$h" "cd $checkout && timeout 60 .venv/bin/crab probe --check -p ${PRESET:-nplb_h100_gpu}"); then
        echo "$h OK"
    else
        failed+=(3)
        echo "$h FAIL, $(grep -c '[^[:space:]]' <<<"$out") lines:"
        grep '[^[:space:]]' <<<"$out" | sed 's/^problem: //' | paste -sd';' | fold -w 98 | head -n 4
    fi
done

echo "4. GPUs free"
for h in "${hosts[@]}"; do
    if ! busy=$(on "$h" "nvidia-smi --query-compute-apps=pid,name,used_memory --format=csv,noheader"); then
        failed+=(4)
        echo "$h FAIL ${busy%%$'\n'*}"
    elif [[ -n $busy ]]; then
        failed+=(4)
        echo "$h FAIL $(wc -l <<<"$busy") processes, first: ${busy%%$'\n'*}"
    fi
done
[[ " ${failed[*]:-} " == *" 4 "* ]] || echo "all OK"

echo "5. Blink programs"
missing=
for p in pairwise_b alltoall_comm_only allgather_comm_only allreduce_b; do
    [[ -x $lab/blink-gpu/build-cuda/bin/$p ]] || missing+=" $p"
done
if [[ -n $missing ]]; then failed+=(5) && echo "FAIL missing:$missing"; else echo "all OK"; fi

echo "6. MPI start on every node"
list=$(IFS=, && echo "${hosts[*]}")
out=$(timeout 90 "$lab/ompi-cuda/bin/mpirun" --allow-run-as-root --host "$list" -np ${#hosts[@]} \
    "$checkout/.venv/bin/python" -c 'import crab, socket; print("started on", socket.gethostname())' 2>&1)
if (($(grep -c '^started on' <<<"$out") == ${#hosts[@]})); then
    echo "all OK"
else
    failed+=(6)
    grep -v '^[[:space:]]*$' <<<"$out" | cut_lines 5
fi

echo "7. Slurm queue of ${SBATCH_PARTITION:-all partitions}"
jobs=$(squeue -h ${SBATCH_PARTITION:+-p "$SBATCH_PARTITION"} 2>&1)
if [[ -n $jobs ]]; then failed+=(7) && cut_lines 3 <<<"$jobs"; else echo "empty"; fi

if ((${#failed[@]})); then
    echo "VERDICT: FAIL in step $(printf '%s\n' "${failed[@]}" | sort -u | paste -sd' ' -)"
    exit 1
fi
echo "VERDICT: OK, start the check run"
