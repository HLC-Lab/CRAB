# ADR-047 · Wrappers that are not registered are not a problem

- **Date:** 2026-11-30
- **Status:** accepted

**Amendment (2026-12-01):** the source of a wrapper in this laptop's `local/wrappers` can be edited in
the dashboard, so the source is no longer read-only for that one case. The panel gets an **Edit**
button that swaps the text for a plain textarea, and **Save** goes through a backend route that
writes the file (laptop only, never a cluster, never a shipped wrapper, never a new file). The save
is refused when the text does not parse as Python or when the file's sha256 differs from the one the
source route returned (the file changed on disk since it was opened). The rest of this decision,
including reading a cluster's source through its own `crab`, is unchanged. Alternative considered:
editing only in an external editor, as before. It works, but a one-line fix to a wrapper then means
leaving the page, and the sha check makes the in-page edit safe against a concurrent change.

## Context

A wrapper is a parser for one application's output. The wrappers library ships many of them, but a
machine only runs the applications it has built, so most wrappers on most machines have no registered
binary (`binary.status` is `missing`). The Wrappers page counted every one of them as a problem: a red
badge on the tab, an attention list, and the page opening on the cluster that "needed attention". The
signal that mattered, a wrapper that cannot be loaded, was lost in that noise.

The page also could not show what a wrapper does. To read its code, see its sample outputs or check
that it still parses them, a user had to open a shell on the machine. For a cluster target the dashboard
has no file access at all: everything it knows comes from the `crab` on that cluster
([ADR-001](adr-001-laptop-control-plane.md)), which has to be the one that answers.

## Decision

**A wrapper is registered when its binary status is `config`, `receipt` or `path`.** A loadable
wrapper whose binary status is `missing` reads "not registered on this machine". That is a normal state
and is never counted or coloured as a problem. Two other states are not "not registered": a failed
binary lookup (status `error`, shown as "could not look up the binary here", informational) and a
wrapper that cannot be loaded. Red is only for a wrapper that cannot be loaded. This holds for every
target, the laptop and each cluster.

- The Wrappers page does not open on a target because of the state of its wrappers, and the tab badge
  counts wrappers that cannot be loaded.
- The library shows **registered wrappers only** by default. The filter hides only the wrappers that
  read "not registered" (status `missing`); a wrapper whose lookup failed and a wrapper that cannot be
  loaded always stay listed. A suite with no registered wrapper starts collapsed with a count; the
  selected wrapper always stays listed. The checkbox is remembered per viewer in the browser.
- The detail panel of a wrapper shows its **source** (read-only), its **samples**, its **keys** and a
  **Test** button, on every target.
- The panel gets all of it from the target's own `crab`, never from a file read by the backend:
  `crab wrappers show --json` gains `samples` and `local` (true when the file sits in the first search
  folder, `local/wrappers`), `--source` adds `code`, and `crab wrappers test --json` returns one row per
  case. All additive. The source is capped at 256 KiB and the engine refuses a path that leaves the
  wrapper folders. An older `crab` on a cluster answers "update crab there", the existing mapping.
- `usedUnregistered(list, usedRelpaths)` is a pure helper for a screen that knows which wrappers a jobs
  file uses: a wrapper being unregistered matters only to whoever wants to run it. Nothing on this
  line calls it.

## Alternatives considered

- Keep the red count and add a filter: the count stays false; most wrappers are never meant to run on
  a given machine.
- Hide unregistered wrappers entirely: a user could not find a wrapper to register a binary for.
- Read the source through a backend route that opens files: breaks for cluster targets and duplicates
  the engine's path guard.
- Show unregistered wrappers as "warnings" in a softer colour: still a count that never reaches zero.

## Consequences

- A fresh machine shows a short Wrappers page with a quiet line instead of dozens of alerts.
- Older `crab` versions on a cluster lack `samples`, `local`, `--source` and `test --json`: the panel
  shows "update crab there" for those parts and the list keeps working.
- Wrapper tests run wrapper code on the target, as `crab wrappers list` already does.
