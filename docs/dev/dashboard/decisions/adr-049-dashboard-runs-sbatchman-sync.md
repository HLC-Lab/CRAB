# ADR-049 · The SbatchMan dashboard may run `sbatchman sync`, never `sbatchman launch`

- **Date:** 2026-12-01
- **Status:** accepted (SbatchMan line only)

## Context

[ADR-048](adr-048-sbatchman-dashboard-works-on-the-local-umbrella.md) made the dashboard write jobs files and the configs
template into the umbrella clone and show the next steps as text: `sbatchman sync` on the laptop, `sbatchman launch` on the
cluster. It deferred a Sync button until it was agreed with the SbatchMan author. Every save now ends with the same
copy-and-paste step, and the first thing a partner does after it is run that command in a shell.

## Decision

On the SbatchMan line the dashboard has a **Sync now** button (top bar, the Saved notice of a jobs file, the Saved line of the
Configs page) that runs SbatchMan's own command on this laptop:

- One `sbatchman sync --backend rsync --clusters C --aliases A` per sync block of this umbrella in SbatchMan's
  `remotes-config.toml`, started in the umbrella root (`umbrella_sync.py`, `POST /api/umbrella/sync`). The file is read, never
  written. The dashboard adds no SSH of its own and keeps no credentials ([ADR-003](adr-003-no-secrets-at-rest.md) holds).
- It runs without a terminal and without a password prompt: no stdin, a new session, no ssh askpass. It needs the ssh agent,
  and fails at once without it.
- It is refused when a block for another existing folder shares the cluster and alias, because SbatchMan would push that
  folder too. The button then shows why.
- At most one run at a time, 300 seconds, stopped when the dashboard shuts down.
- SbatchMan exits 0 even when a cluster failed, so the verdict comes from its `✓` and `✗` lines. A run that printed neither
  fails.
- The dashboard never runs `sbatchman launch`. Launching stays a command the partner runs on the cluster
  ([ADR-026](adr-026-sbatchman-dedicated-branch.md) stands).
- The next-step commands each get a copy icon.

This replaces the "the dashboard does not run either command" line of ADR-048 for `sync` only.

## Alternatives considered

- Keep a printed command only — what ADR-048 shipped; a partner still switches to a shell after every save.
- Call SbatchMan's Python API in-process — its config loader writes a default file when none exists, and its paramiko/sftp
  path may ask for a password with no terminal to answer on.
- Run `sbatchman launch` from the dashboard too — it submits jobs on a cluster, which the dashboard no longer connects to.

## Consequences

Easier: a save, then one click, puts the files on the cluster. Harder: the dashboard depends on the text SbatchMan prints
(`✓ <alias> done`, `✗ <alias> failed (rsync exit N)`) and on the layout of `remotes-config.toml`; a change in either needs a
matching change in `umbrella_sync.py`. A sync that needs a typed passphrase is not possible from the dashboard: use the shell.
