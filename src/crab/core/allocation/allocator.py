import math
import random
from collections.abc import Mapping, Sequence
from typing import Any

from crab.core.allocation.chains import resolve_chains
from crab.core.allocation.layout import (
    Layout,
    group_counts,
    parse_layout,
    resolve,
    uses_switch_facts,
)

# A shuffle seed as a config gives it: an int, a string, or None for "draw one".
Seed = int | str | None


def _resolve_seed(seed: Seed) -> int | str:
    """Return a given seed unchanged; with None, draw one from the OS so it can be recorded."""
    if seed is None:
        return random.SystemRandom().randrange(2**32)
    return seed


class _Slot:
    """A chain head's place in the allocation; its nodes are copied to the real apps after."""

    def __init__(self) -> None:
        self.nodes: list[str] = []

    def set_nodes(self, nodes: list[str]) -> None:
        self.nodes = list(nodes)


class NodeAllocator:
    """Encapsulates all strategies for mapping nodes to applications."""

    @staticmethod
    def _apply_largest_remainder(total_items: int, percentages: list[float]) -> list[int]:
        """Distributes integer items based on percentages using the Largest Remainder Method."""
        exact_shares = [total_items * (p / 100.0) for p in percentages]
        base_alloc = [int(math.floor(share)) for share in exact_shares]

        # Calculate the remainder of each index
        remainders = [(i, exact_shares[i] - base_alloc[i]) for i in range(len(exact_shares))]

        # Assign only the nodes the percentages cover (rounded half up): sums of 100 (up to
        # the 100.1 tolerance) assign every node, a smaller sum leaves the rest idle.
        target = min(total_items, math.floor(sum(exact_shares) + 0.5))
        missing = max(0, target - sum(base_alloc))

        # Sort by largest remainder descending
        remainders.sort(key=lambda x: x[1], reverse=True)

        # Hand the missing nodes to the buckets closest to a whole node.
        for i in range(min(missing, len(remainders))):
            base_alloc[remainders[i][0]] += 1

        return base_alloc

    @staticmethod
    def get_abs_split(split_val, num_apps: int, num_nodes: int) -> list[int]:
        """Calculates absolute node counts from 'even' or a list of percentages."""
        if num_apps == 0:
            return []
        if split_val in ("even", "e") or split_val is None:
            split_list = [100.0 / num_apps] * num_apps
        elif isinstance(split_val, str):
            raise TypeError(f"split_val must be 'even', None, or a list[float]; got {split_val!r}")
        else:
            split_list = [float(x) for x in split_val]

        if sum(split_list) > 100.1:
            raise ValueError("Split percentages exceed 100.")

        if len(split_list) != num_apps:
            raise ValueError(f"split has {len(split_list)} entries for {num_apps} apps")
        return NodeAllocator._apply_largest_remainder(num_nodes, split_list)

    @staticmethod
    def allocate_experiment(
        apps: list[Any],
        node_list: list[str],
        layout: Layout | Mapping[str, Any] | None = None,
        placement: Mapping[str, Sequence[str]] | None = None,
        seed: int | None = None,
    ) -> dict[str, Any]:
        """Give every app of one experiment its nodes, per the experiment's `layout`.

        The single entry point used by the runner and by the pre-submit config checks. Only
        chain heads get a share; an app that reuses nodes (ADR-032) gets its head's nodes.
        Apps are read through `start_string` (default "0") and `on`.

        With a `layout`, chain heads get the hosts of the groups they name in `on` (every
        group when `on` is absent), in group and app order, without duplicates. Without a
        layout, chain heads split the nodes into even, disjoint, linear blocks.

        Returns the allocation record: `{"mode": str, "apps": {"<index>": [nodes]}}`, with
        `"mode"` the layout order (or "layout" when a job-level switch layout placed it) and
        `"seed"` when order random shuffled (the given seed as given, else a drawn one).
        """
        if isinstance(layout, Mapping):
            layout = parse_layout(dict(layout), "layout")
        if layout is not None and placement is None:
            counts = group_counts(layout, len(node_list))
            resolution = resolve(layout, counts, node_list, None)
            placement = resolution.groups
            if resolution.seed is not None:
                seed = resolution.seed

        reuse = resolve_chains([str(getattr(app, "start_string", "0")) for app in apps])
        heads = {i: _Slot() for i in range(len(apps)) if i not in reuse}
        slots = list(heads.values())

        if layout is None:
            mode = "layout" if placement is not None else "linear"
        elif uses_switch_facts(layout):
            mode = "layout"
        else:
            mode = layout.order
        record: dict[str, Any] = {"mode": mode}
        if mode == "random":
            if seed is None:
                seed = layout.seed if layout and layout.seed is not None else _resolve_seed(None)
            record["seed"] = seed

        if placement is not None:
            for index, slot in heads.items():
                slot.set_nodes(
                    NodeAllocator._layout_nodes(getattr(apps[index], "on", None), placement)
                )
        else:
            split = NodeAllocator.get_abs_split("even", len(slots), len(node_list))
            NodeAllocator.allocate_linear(slots, node_list, split)

        record["apps"] = {}
        for i, app in enumerate(apps):
            nodes = list(heads[reuse.get(i, i)].nodes)
            app.set_nodes(nodes)
            record["apps"][str(i)] = nodes
        return record

    @staticmethod
    def _layout_nodes(
        on: Sequence[str] | None, placement: Mapping[str, Sequence[str]]
    ) -> list[str]:
        """The hosts of the groups an app names, in its order, without duplicates."""
        nodes: list[str] = []
        seen: set[str] = set()
        for name in on if on is not None else list(placement):
            if name not in placement:
                raise ValueError(f"layout placement has no group {name!r}")
            for host in placement[name]:
                if host not in seen:
                    seen.add(host)
                    nodes.append(host)
        return nodes

    @staticmethod
    def allocate_linear(apps: list[Any], node_list: list[str], split_counts: list[int]):
        """Allocates contiguous blocks of nodes to applications."""
        idx = 0
        for app, count in zip(apps, split_counts, strict=False):
            app.set_nodes(node_list[idx : idx + count])
            idx += count

    @staticmethod
    def allocate_shared(apps: list[Any], node_list: list[str]):
        """Gives every application all of the nodes, in node-list order."""
        for app in apps:
            app.set_nodes(node_list)

    @staticmethod
    def allocate_interleaved(
        apps: list[Any], node_list: list[str], split_counts: list[int], stride: int = 1
    ):
        """Allocates nodes in a round-robin fashion, assigning `stride` nodes per turn."""
        if stride < 1:
            raise ValueError(f"stride must be >= 1, got {stride!r}")
        num_apps = len(apps)
        alloc_lists = [[] for _ in range(num_apps)]
        counts_copy = list(split_counts)

        app_idx = 0
        node_idx = 0

        while any(counts_copy) and node_idx < len(node_list):
            if counts_copy[app_idx] > 0:
                nodes_to_assign = min(stride, counts_copy[app_idx])
                for _ in range(nodes_to_assign):
                    alloc_lists[app_idx].append(node_list[node_idx])
                    node_idx += 1
                counts_copy[app_idx] -= nodes_to_assign
            app_idx = (app_idx + 1) % num_apps

        for app, a_list in zip(apps, alloc_lists, strict=False):
            app.set_nodes(a_list)

    @staticmethod
    def allocate_random(
        apps: list[Any], node_list: list[str], split_counts: list[int], seed: Seed = None
    ) -> int | str:
        """Shuffles nodes then applies linear allocation; returns the seed used.

        A given seed is used as is (any type `random.Random` takes); with `seed=None` one is
        drawn from the OS, so the caller can record it and replay the layout.
        """
        seed = _resolve_seed(seed)
        shuffled = list(node_list)
        random.Random(seed).shuffle(shuffled)
        NodeAllocator.allocate_linear(apps, shuffled, split_counts)
        return seed
