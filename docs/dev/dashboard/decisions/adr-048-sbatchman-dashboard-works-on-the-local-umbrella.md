# ADR-048 · The SbatchMan dashboard works on the local umbrella clone

- **Date:** 2026-11-30
- **Status:** accepted (SbatchMan line only)

## Context

On the SbatchMan line a partner works in a clone of the umbrella repository (`crab-sbatchman`). The clone holds
`benchmarks/<folder>/`, the template `configs/clusters.yaml`, the filled copy `.local/configs.yaml` and `env.sh`, which
exports `CRAB_UMBRELLA_ROOT`. SbatchMan itself ships the files to a cluster (`sbatchman sync`) and launches them there
(`sbatchman launch -f <file>`). Until now `crab web` drove each cluster over SSH instead: Remotes, Connect, Install CRAB, a
write that pushed the jobs file into the cluster's checkout, config names read back from the cluster, and a drafts
library kept by the dashboard. That duplicated what SbatchMan does, needed a second set of credentials, and broke when the
umbrella changed its configs layout.

## Decision

On the SbatchMan line only (`develop` keeps its remotes):

- The dashboard has no remotes and no SSH. The Remotes, Connect, Install CRAB and bootstrap routes and the SSH write path
  are unmounted (the files stay until a later clean-up). It reads and writes the laptop's umbrella clone.
  This supersedes [ADR-001](adr-001-laptop-control-plane.md) and the push-to-cluster part of ADR-025 and ADR-027 on this
  line. [ADR-003](adr-003-no-secrets-at-rest.md) and [ADR-013](adr-013-localhost-api-auth.md) hold.
- The umbrella root comes from `CRAB_UMBRELLA_ROOT`, else the parent of the first `CRAB_PATH_WRAPPERS` entry, else the
  parent of the CRAB home. A folder is accepted only if it has `benchmarks/` and a template under `configs/`. Otherwise
  the editor says to start `crab web` from the umbrella folder after `source env.sh`.
- A save writes `<umbrella>/benchmarks/<folder>/<name>.yaml` and shows the next step: `sbatchman sync`, then
  `sbatchman launch -f <file>` on the cluster. The dashboard does not run either command
  ([ADR-026](adr-026-sbatchman-dedicated-branch.md) stands).
- The user-facing word is "Jobs file" (settings, name, folder). The word "campaign" is no longer shown, except in the
  warning about SbatchMan's own `campaign` command. Identifiers, API names and generated types keep their names.
- "Open" lists the clone's `benchmarks/*/*.yaml` and loads one into the editor. A file the editor cannot represent is
  refused with the reason, never loaded with loss. The saved-drafts library is dropped.
- One wrapper catalog: the picker, the app card and the Wrappers tab read the same list of the laptop's wrappers, which
  is what `sbatchman sync` ships.
- A "Configs" tab edits the umbrella's template configs file with `ruamel.yaml`, so comments and order survive a save.
  Only managed fields can change, and values that hold a `<TOKEN>` are read-only.

## Alternatives considered

- Keep the SSH write path next to the local one — two ways to reach a cluster, and the second needs credentials the
  partner already configured in SbatchMan.
- Add a Sync button now — deferred, to be agreed with the SbatchMan author.
- Edit configs with PyYAML — drops comments the umbrella documents rely on. Regex patching — fragile.
- Keep a drafts library next to Open — two sources of truth for the same file.

## Consequences

Easier: no cluster connection is needed to write a jobs file; the files a partner edits are the files SbatchMan reads.
Harder: the dashboard no longer shows what is on a cluster; `sbatchman sync` and `launch` stay manual. The unhooked remote
code stays in the tree and is deleted in a later plan; re-mounting it is a revert. A change to the umbrella's layout now
needs a matching change in `umbrella_local.py`. The branch model of [ADR-028](adr-028-branch-model.md) is unchanged:
generic work merges down from `develop`.

**Amendment (2026-12-01).** `sbatchman sync` is no longer manual: the dashboard runs it from a Sync now button, see [ADR-049](adr-049-dashboard-runs-sbatchman-sync.md). `sbatchman launch` stays manual.

**Amendment (2026-12-02).** The umbrella has no filled copy any more. Jobs files load `configs/clusters.yaml` itself; it includes the untracked `.local/site.yaml` (written by `install.sh`) with `include_variables`, and writes `{account}` and `{crab_dir}` where the old `<TOKEN>` values were. The Configs tab keeps those two placeholders read-only, as it kept the tokens. Reason: a dashboard edit synced to the cluster was not used until `install.sh` ran again.
