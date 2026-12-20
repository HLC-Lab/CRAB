# ADR-052 · A node selection becomes an abstract layout by default; exact hosts are an explicit pin

- **Date:** 2026-12-20
- **Status:** accepted

## Context

The dashboard can show a cluster as a map and select nodes on it (ADR-051). A selection is a set of
host names, and a layout group can hold exactly that: `hosts` (ADR-050). But a config with host names
only runs on the cluster it was written on, while the layout's `switch` labels and `within` say the
same thing about shape and run anywhere. The picker has to choose which of the two it writes, and
the author has to be able to see what the choice will do before the job is submitted.

## Decision

**The picker writes the abstract form, and says when it writes a pin.**

- From the selection the picker derives what is true of it: one leaf (a `switch` label), several
  leaves of one cell (`within: "near"`), or only a count (`nodes`). The dialog offers the forms that
  hold for the selection, strongest first, and the first is the default. Labels are `switch1`,
  `switch2`, ... in the order the leaves are picked, and the distance between two labels is written
  into `layout.switches` as `near` or `far` when it is one of those.
- `hosts` is written only when the author picks **These exact hosts**. The dialog then says that the
  config only runs on that cluster, and the Layout pane keeps a note under the group until it is
  edited.
- **The preview is the engine's.** The dialog sends a copy of the draft with the pick applied to
  `POST /api/remotes/{name}/layout-preview`, which runs `crab validate --json` with the cluster's
  preset on it and returns `layout_pick` (the hosts the layout would get, whether it is met, which
  nodes are busy and when they should be free). The browser shows that line and works out no
  placement of its own.
- The memory of a pick is not saved into the config. A pick counts only while the group's four
  placement fields still equal what the picker wrote, on the same cluster; after a hand edit the
  group is the author's again and the next pick leaves it alone.

## Alternatives considered

- Always write `hosts`: it is the simplest to read back, but it ties every config to one cluster,
  and a benchmark meant to be repeated elsewhere would have to be rewritten by hand.
- Resolve the pick in the browser (choose the nodes a label would get): two implementations of
  the engine's placement rule would drift, and a preview that disagrees with the run is worse than
  none.
- No preview: the author would learn that a layout cannot be met only when the job is refused.

## Consequences

- Deriving the labels is still done in the browser (`lib/layoutFromSelection.ts`), because the
  dialog must offer the forms before it asks the cluster. A shared vector file,
  `tests/fixtures/layout_from_selection.json`, is run by the engine's tests and the browser's, so the
  two cannot disagree silently. Resolving a layout into hosts stays in the engine only.
- The preview needs a connected cluster with a preset that has switch facts. Without them it says
  so and the pick can still be applied.
- A cluster that hides node details from users cannot give a pick before the run, and the preview
  says that.
- The map has to stay usable at the size of the largest clusters. At 50 000 synthetic nodes
  (`tests/test_fabric_scale.py`, `src/crab/webui/tests/unit/fabricScale.spec.ts` and
  `fabricIndex.spec.ts`) the fabric payload is 441 069 bytes and a state refresh 69 436 bytes, both
  exact asserts. The index builds in 135 to 157 ms against a budget of 150 ms (the test allows 450
  ms, three times the budget, so a loaded machine does not fail it). The other budgets are: a
  selection operation 5 ms, a state vector applied 50 ms, compressing a scattered 10 000-node
  hostlist 50 ms, 1 000 hit tests 50 ms and the job overlay of 2 000 running jobs 100 ms, and the
  layout of 50 000 nodes is asserted under 450 ms.
- If the layout format gains a new way to place a group, the picker's forms and the shared vectors
  must gain it too.
