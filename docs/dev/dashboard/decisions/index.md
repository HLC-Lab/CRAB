# Decision records

Architecture Decision Records for the web dashboard. Each records one significant choice: the
context that forced it, the decision, the alternatives, and the consequences when they are not
obvious. A decision gets an ADR when it is hard to reverse, would surprise a reader without the
context, and came from a real trade-off; smaller choices are explained where they are made.
Copy [template.md](template.md) for a new one; a reversed decision is marked superseded, never
deleted.

| ADR | Decision | Status |
|---|---|---|
| [001](adr-001-laptop-control-plane.md) | Run the dashboard as a laptop-local control plane | accepted |
| [002](adr-002-cli-json-seam.md) | Talk to clusters only through `crab … --json` | accepted |
| [003](adr-003-no-secrets-at-rest.md) | No secrets at rest; one reused SSH connection per cluster | accepted |
| [004](adr-004-committed-frontend-build.md) | Commit the built frontend and ship it in the wheel | accepted |
| [005](adr-005-emit-on-set.md) | Authored configs emit only what the user set | accepted |
| [006](adr-006-collect-vs-role.md) | Roles derive from `end`; `collect` is a separate flag | accepted |
| [007](adr-007-split-normalizes-to-partitions.md) | The editor standardizes allocations on named partitions | accepted |
| [008](adr-008-generic-slices-ui.md) | Allocation UI: generic node slices, no scenario taxonomy | accepted |
| [009](adr-009-laptop-local-library.md) | Experiment library stored on the laptop | superseded by 014 |
| [010](adr-010-preset-at-submit-time.md) | Presets are chosen at submit time, not stored in configs | accepted |
| [011](adr-011-legacy-applications-import.md) | Legacy `applications` configs import cleanly | accepted |
| [012](adr-012-ui-copy-style.md) | UI copy: plain language, real defaults, no long dashes | accepted |
| [013](adr-013-localhost-api-auth.md) | Localhost API requires a per-session token plus host checks | accepted |
| [014](adr-014-library-dir.md) | The experiment library lives in a user-chosen folder | accepted |
| [015](adr-015-config-validation.md) | Config shape described in Python; saves warn, never reject | accepted |
| [016](adr-016-job-submit-monitor.md) | Job submit/monitor: staging, polling, and the sacct-purge fallback | accepted |
| [017](adr-017-experiment-report-rerun.md) | Experiment report: history-sourced data, `--only` for partial rerun | accepted |
| [018](adr-018-local-cache-fallback.md) | Local cache as a fallback, never the source of truth | accepted |
| [019](adr-019-async-submit.md) | Async submit via an in-memory tracker, not a persisted queue | accepted |
| [020](adr-020-rerun-lineage.md) | Track rerun lineage as additive fields, not a new entity | accepted |
| [021](adr-021-results-dashboard.md) | Results dashboard: recursive SFTP, per-job cache, one chart implementation | accepted |
| [022](adr-022-results-plotly-and-job-identity.md) | Results redesign: Plotly over Chart.js, absolute paths, job identity off the registry | accepted |
| [023](adr-023-per-run-failure-counts.md) | Per-run failure counts as additive fields, no `metadata.csv` migration | accepted |
| [024](adr-024-plotly-webgl-scatter.md) | Switch scatter/line charts to WebGL rendering (scattergl) | accepted |
| [025](adr-025-sbatchman-worker-seam-and-campaign-generator.md) | SbatchMan integration: file-based worker seam, generator not driver | accepted; the environment and install details are superseded by 027 and 045 |
| [026](adr-026-sbatchman-dedicated-branch.md) | SbatchMan work moves to its own dedicated branch, launch removed | accepted; the branch model is superseded by 028 |
| [027](adr-027-sbatchman-seam-v2.md) | SbatchMan worker seam v2: environment inheritance, GitHub-main install | partly superseded by 045 (install pin and the {token} constraint) |
| [028](adr-028-branch-model.md) | Keep `sbatchman` as a long-lived project branch fed by merges from the product line | accepted |
| [029](adr-029-scheduler-and-launcher.md) | Support Slurm and a local backend before v1.0, launcher separate from scheduler | accepted |
| [030](adr-030-compatibility-and-release-policy.md) | Version what partners keep, tag each partner release, update with one command | accepted |
| [031](adr-031-wrapper-contract-v1.md) | Wrapper contract v1: rows with declared keys, loud failures, one parse path | accepted |
| [032](adr-032-chained-apps-reuse-nodes.md) | Chained apps run on their predecessor's nodes; the partition decides | accepted |
| [033](adr-033-execution-settings.md) | Execution settings live in structured preset fields, with a few config overrides | accepted |
| [034](adr-034-local-scheduler.md) | The local scheduler: prefixed job ids, per-user state, a liveness lock and a SIGTERM-first cancel | accepted |
| [035](adr-035-blink-wrapper-names.md) | Blink wrappers are named after Blink's programs | superseded by 037 |
| [036](adr-036-corun-srun-and-app-ranks.md) | Co-runs under srun get explicit step flags; `ppn` is set per app | accepted |
| [037](adr-037-blink-wrapper-folders.md) | Blink wrappers live in Blink's own source folders | accepted |
| [038](adr-038-two-layouts.md) | Two layouts: in-repo state for checkouts, user dirs for installs | accepted; presets part superseded by 041 |
| [039](adr-039-public-surface-1-0.md) | The public surface CRAB 1.0 keeps stable: the CLI, its data contracts and the wrapper base class | accepted; presets part and the 1.0 timing superseded by 041 and 042 |
| [040](adr-040-minruns-counts-successful-runs.md) | `minruns` counts successful runs; `maxruns` and `timeout` count every started run | accepted |
| [041](adr-041-presets-in-crab-wrappers.md) | Cluster presets live in crab-wrappers; users patch them with per-user overrides | accepted |
| [042](adr-042-stable-from-2-0.md) | CRAB is declared stable from 2.0; 1.x may change its public surface | accepted |
| [043](adr-043-placement-intent-and-topology-facts.md) | Placement intent lives in the config, topology facts live in the preset | accepted |
| [044](adr-044-co-running-apps-get-disjoint-devices.md) | Co-running apps get disjoint devices | accepted |
| [045](adr-045-sbatchman-line-configs-own-the-environment.md) | On the SbatchMan line, SbatchMan configs own the job environment | accepted |
| [046](adr-046-results-through-sbatchman-visualize.md) | Results of SbatchMan-launched runs are explored with `sbatchman visualize`, on a laptop copy | accepted |
| [047](adr-047-unregistered-wrappers-are-not-a-problem.md) | Wrappers that are not registered are not a problem | accepted |
| [048](adr-048-sbatchman-dashboard-works-on-the-local-umbrella.md) | The SbatchMan dashboard works on the local umbrella clone | accepted |
| [049](adr-049-dashboard-runs-sbatchman-sync.md) | The SbatchMan dashboard may run `sbatchman sync` on this laptop, never `sbatchman launch` | accepted |
