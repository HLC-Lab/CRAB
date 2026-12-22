#!/usr/bin/env bash
# Mounts the shared folder of this node (the one that holds the checkout, /root/crab in the lab) on the
# other nodes, where it is missing or hangs, and checks that each node can run the checkout's Python.
#   examples/nplb/mount.sh [HOST...]     (default: the nodes in $NODES, set by lab_setup.sh)
# One "<host> OK|FAIL <detail>" line per node. A folder that is mounted and answers is not touched.
# Exit 0 when every node is OK, 1 on a FAIL, 2 without hosts. Env: SSH (default ssh), HEAD (default uname -n).
set -u

checkout=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
shared=$(dirname "$checkout")
head=${HEAD:-$(uname -n)}
head=${head%%.*}
read -ra hosts <<<"${*:-${NODES:-}}"
if ((${#hosts[@]} == 0)); then
    echo "mount: no hosts; run '. examples/nplb/lab_setup.sh' first" >&2
    exit 2
fi

if [[ ! -x $checkout/.venv/bin/python ]]; then
    echo "mount: this checkout is not installed; run '. examples/nplb/lab_setup.sh' first" >&2
    exit 2
fi

# On the node: $1 = head, $2 = shared folder, $3 = checkout
remote=$(
    cat <<'REMOTE'
py=$3/.venv/bin/python
did="already mounted"
if ! timeout 10 test -x "$py"; then
    # not mounted, or mounted and hanging after a reboot of the head
    findmnt -n "$2" >/dev/null && umount -l "$2"
    mkdir -p "$2"
    err=$(timeout 60 mount -t nfs "$1:$2" "$2" 2>&1) || { echo "FAIL cannot mount $1:$2: ${err##*$'\n'}"; exit; }
    did="mounted now"
fi
if err=$(timeout 60 "$py" -c 'import crab' 2>&1); then
    echo "OK   $did"
else
    echo "FAIL $did, but $py does not run: ${err##*$'\n'}"
fi
REMOTE
)

status=0
for host in "${hosts[@]}"; do
    if [[ $host == "$head" ]]; then
        echo "$host OK   holds the folder"
        continue
    fi
    out=$(${SSH:-ssh} -o BatchMode=yes -o ConnectTimeout=5 "$host" bash -s -- "$head" "$shared" "$checkout" <<<"$remote" 2>&1)
    [[ $out == OK* || $out == FAIL* ]] || out="FAIL ssh: ${out##*$'\n'}"
    [[ $out == OK* ]] || status=1
    echo "$host $out"
done
exit $status
