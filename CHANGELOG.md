# Changelog

All notable changes to CRAB are listed here, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). From 1.0.0 the version numbers follow
[semantic versioning](https://semver.org/), but the stability promise starts at 2.0: 1.x releases
may contain breaking changes to the public surface, and each one is listed in that release under a
"Breaking" note. The surfaces and what stable means for each are in
[ADR-039](https://hlc-crab.readthedocs.io/en/latest/dev/dashboard/decisions/adr-039-public-surface-1-0/);
the decision to promise them from 2.0 is
[ADR-042](https://hlc-crab.readthedocs.io/en/latest/dev/dashboard/decisions/adr-042-stable-from-2-0/).

Each product-line release is listed here. The SbatchMan partner line is tagged `vX.Y.Z+sbatchman`,
usually alongside the product release. A SbatchMan-only release has only the `+sbatchman` tag, and
its notes live in the tag and the GitHub release.

## [Unreleased]

### Added

- **Dashboard: the cluster map.** A **Fabric** button on each cluster's row opens the cluster's
  switches and nodes on a map you can zoom, with State, Jobs and Traffic modes, filters, a
  hostlist box and a selection you can copy. See [The cluster map](https://hlc-crab.readthedocs.io/en/latest/using/fabric/).
- **Dashboard: moving around the cluster map.** A click goes one level in and Esc goes one out, a hover card gives a few facts for the level you are at, nodes show all their network cables and larger text, and a zoom made while the map is still loading is kept.
- **Dashboard: the node view.** Double-click a node to see its network cards, GPUs, NVLinks, CPU
  sockets and memory, from Slurm, the preset and a probe.
- **Dashboard: a node picker in the Layout pane.** **Choose on cluster** selects a group's nodes on
  the map and writes a `switch` label, `within` or exact `hosts`, with a preview from `crab validate`.
  See [Choose nodes for a layout group](https://hlc-crab.readthedocs.io/en/latest/using/choosing-nodes/).
- **`crab fabric`** prints the cluster's switch tree and node hardware, `--state` the node states
  and `--node HOST` one node in detail.
- **`crab jobs`** prints the running and pending jobs of the cluster from one `squeue` call.
- **`crab traffic`** measures the network traffic of your own running jobs from the cards' counters.
- **`crab logs --layout`** prints the layout record of a finished job.
- **Placement of a finished run.** The job page shows where each layout group's nodes landed.
- **Clusters that hide node details from users** (Slurm `PrivateData=nodes`): the map still shows the
  switch tree, your own jobs' nodes get a state, and the node view takes its facts from a probe in your job.
- **`crab doctor`** checks an installation (Python, packages, folder variables, wrappers, presets,
  receipts, Slurm commands, web packages), one `OK`, `WARN` or `FAIL` line each with what to do.
  It changes nothing, exits 1 when a check fails, and takes `--json`.
- **The release line is visible:** on the `sbatchman` line `crab --version` and `crab info` show
  `X.Y.Z+sbatchman`; `crab info --json` and `crab_run.json` gain `crab_line`.

### Fixed

- The dashboard's SSH login with the agent also offers the key file your SSH config names for the host,
  as `ssh` does. A host whose key is not loaded in the agent was refused.
- A cluster profile without a user name no longer fails to connect; the SSH config's `User` applies.
- The node view finds your running job on a cluster that hides node details: it no longer asks
  `squeue` for one node (`-w`), which such a site refuses.
- `crab validate -p` now agrees with `crab run`: a strict layout whose nodes cannot be picked is an
  error, not a warning.
- `crab run` refusing a strict layout it cannot meet ends with that message and exit status 1, not a
  Python traceback.
- The dashboard no longer shows a cluster's saved switch tree after the cluster's CRAB was upgraded:
  the saved copy is only used for the CRAB version that wrote it.

## [1.8.0] - 2026-12-18

### Read before upgrading

- **Breaking: `allocation` and the app `partition` key are gone; use `layout`.** A config that
  still has `allocation` (in `global_options` or an experiment's `local_options`), an app
  `partition`, or the old flat allocation keys is refused, and the message shows the `layout`
  form. The mapping: mode `shared` is one group with no `on`; `split [60, 40]` is two groups with
  `share` 60 and 40, one per app through `on`; `partitions` become `layout.groups` and
  `"partition": "X"` becomes `"on": ["X"]`; the mode becomes `layout.order`; `cores` becomes
  `layout.cores`. A config with no `allocation` and no `layout` places apps as before: each app
  gets an even block of its own nodes. See
  [Layout](https://hlc-crab.readthedocs.io/en/latest/reference/configuration/#layout).

### Added

- **Node layout by groups and switch labels** (`global_options.layout`, ADR-050). Name groups of
  nodes by count (`nodes`) or percentage (`share`), and give a group an abstract `switch` label:
  the same label means the same leaf switch, a different one a different leaf. Each app names
  its groups with `on`; apps that name the same group share its nodes.
- **CRAB picks the nodes before it submits** when a layout uses switch labels: from the
  scheduler's switch tree, else a preset `switches` map, and passes them as a node list. At job
  start it checks the nodes again. `strict` (default true) refuses a layout that cannot be met;
  false runs on the best placement. `crab_run.json` records the requested and the achieved layout.
  `crab validate` shows the pick.
- **Idle wait.** A switch layout waits until every picked node is idle before it submits
  (`layout.idle_wait`, minutes, default 60; `crab run --idle-wait MIN` for one run).
- **A layout per experiment.** An experiment's `local_options.layout` splits the job's nodes again
  for that experiment: groups, `order` (`linear`, `interleaved` with `stride`, `random` with
  `seed`) and `cores`.
- **Dashboard: a Layout pane** replaces the allocation editor, with groups, order, cores and
  strict, a per-experiment `Customize layout`, and an `On` row of group checkboxes on each app.

### Fixed

- **A global `exclusive: true` counts as `--exclusive`** in the core binding checks.
- **The dashboard's top bar scrolls sideways** on a narrow screen instead of overflowing.

## [1.7.1] - 2026-12-02

### Added

- **A wrapper can say which launcher its program needs.** Set `launcher_hint = "mpirun"` (or
  `"srun"`) on the wrapper class. The launcher of an app is now the first of: the receipt's
  `launcher_override`, the experiment's `launcher` option, the wrapper's `launcher_hint`, the
  preset's `launcher`. An `srun` hint is ignored under a local preset.

### Fixed

- **`crab receipts set qe-v6` and `qe-v7` now store the `mpirun` launcher** the setup wizard stores,
  so Quantum ESPRESSO no longer starts under `srun` and dies in `MPI_Init`. `--launcher` still
  wins, and an ID with no setup recipe stores no override, as before.

## [1.7.0] - 2026-12-01

### Added

- **A wrapper in `local/wrappers` can be edited on the Wrappers page.** Open its source, click **Edit**,
  change the text and **Save**; then **Test** runs its cases. Save refuses a text with a Python syntax
  error (it names the line) and a file that changed on disk since you opened it (reload and redo the
  edit). Shipped wrappers and wrappers on a cluster have no Edit, and the dashboard never creates a
  file. The route is `PUT /api/wrappers/local/source`; `GET /api/wrappers/local/source` also returns
  the text's `sha256`.

### Changed

- **A wrapper's details are a short list under its title.** Binary, Executable, Metrics and Keys
  replace the "What it measures" and "How it runs" sections. A wrapper with no metrics says
  `none declared`, and the Executable row shows only when the wrapper declares one.

## [1.6.0] - 2026-11-30

### Added

- **The Wrappers page shows a wrapper's source, samples and keys, and has a Test button.** Pick a wrapper
  in the Library and its panel shows the source read only, its sample cases, the keys it reads, and a
  **Test** button that runs the wrapper's own cases and lists the ones that fail.
- **The Wrappers Library has a Registered only filter, on by default.** A suite with no registered
  wrapper starts collapsed, with a count. The wrapper you selected stays in the list.
- **`crab wrappers test --json` prints one row per case.** Each row has `status`, `label`, `detail` and
  `wrapper`, and the output has a `failed` count. In this mode the command exits 0 even when cases fail.
  Without `--json` nothing changes: it still exits 1 on a failure.
- **`crab wrappers show --json` lists a wrapper's samples and says whether it is local.** The new `samples`
  field has the name, arguments and kind of each sample case. `local` is true when the file sits in
  `local/wrappers`. `--source` adds `code` with the file's text, cut at 256 KiB.

### Changed

- **The Wrappers page no longer treats a wrapper without a binary as a problem.** It reads "not registered
  on this machine", in grey. Only a wrapper that cannot be loaded is red, only those count on the tab, and
  nothing opens by itself.

### SbatchMan line

These changes are only in the `+sbatchman` tag. Everything above applies to both lines.

- **The dashboard works on your clone of the umbrella and opens no SSH connection.** Start `crab web`
  from the umbrella folder after `source env.sh`. A folder that is not an umbrella is named on the
  SbatchMan and Configs pages, and Wrappers keeps working.
- **Breaking: the Remotes, Connect and Install CRAB pages are gone from this line.** The top bar is
  SbatchMan, Configs and Wrappers. The dashboard no longer writes into a cluster: run `sbatchman sync`
  on your laptop, then `sbatchman launch -f <file>` on the cluster. The saved drafts library is gone too.
- **Jobs file replaces "campaign" in the dashboard.** The settings card, the name field and the messages say
  "Jobs file". SbatchMan's own `campaign` command is not renamed.
- **Save jobs file writes `benchmarks/<folder>/<name>.yaml` in the umbrella.** The page then says the file
  is not launched yet and shows the next commands. Saving a file you opened, or just saved, replaces it
  without a question.
- **Open… loads a jobs file from the umbrella into the editor.** It lists `benchmarks/*/*.yaml`. A file the
  editor cannot write back without loss, for example one you edited by hand, is listed with the reason and
  is never loaded in part.
- **One wrapper list.** The wrapper picker, the app rows and the Wrappers tab read the same list of this
  laptop's wrappers. Each row says whether the wrapper is registered, and **Register binary** works in
  place. The Wrappers tab warns only about unregistered wrappers the open jobs file uses.
- **A new Configs tab edits the umbrella's configs template.** One tab per cluster block and a form per
  config (name, nodes, GPUs, time, exclusive nodes, modules, environment, partition, QoS). Comments in the
  file are kept, values that hold a `<TOKEN>` are read only, and **+ Add cluster** adds a block and its
  `site/<name>.env`. New configs show in the SbatchMan page's config suggestions after a save, and **Edit
  configs** under a group's config opens that config.
- **Configs need `ruamel.yaml`.** It is part of the `web` extra.

## [1.5.2] - 2026-11-30

### Added

- **Every run saves each app's stdout and stderr.** They go to `<experiment>/logs/run_<n>/app_<i>.out`
  and `.err`, for successful and failed runs, whatever `retain_files` says. Set `save_app_output: false`
  to turn it off. `check_config` refuses a value that is not `true` or `false`.
- **The config editor has Keep run files and Save app output checkboxes.** They set `retain_files` and
  `save_app_output` for the experiment, next to the other run settings.
- **`crab --version` prints the installed version.**

### Changed

- **The Author view puts Placement and the run-setting overrides under one Advanced section.** It stays
  closed unless the experiment already sets something there. The Wrappers from choice shows only when
  more than one cluster is connected.
- **Plainer labels and hints in the Author and Wrappers views.** The args field says what it is for, the
  processes-per-node fields say which value they inherit, the placement bar says what its colours mean,
  and the wrapper origin reads "laptop only", "cluster only" or "laptop + cluster". The binary form says
  "Save binary path" instead of "Save receipt".
- **The README and the docs home send partners to the crab-sbatchman umbrella.** The wrapper guide
  points to the wrapper skill of crab-wrappers, a file a language model can follow to write a wrapper
  from a real output.

### Fixed

- **Installing CRAB no longer prints a setuptools warning about the static assets folders.**

### SbatchMan line

These changes are only in `v1.5.2+sbatchman`. Everything above applies to both lines, except the
Author view changes: this line has no Author view.

- **Variables can be shared by every group.** The campaign settings hold the shared variables once,
  and each group shows them read-only next to its own. A group variable of the same name replaces the
  shared values whole.
- **The jobs file has Keep run files and Save app output checkboxes.** They are saved with the campaign
  and write `retain_files: false` or `save_app_output: false` into the `global_options` of every group.
- **After Write files the page says the file is written, not launched.** It shows the full path on the
  cluster, the next command to run, and where the copy on this laptop is.
- **The write bar stays compact, and problems open under Write files.** The SbatchMan view carries less
  text and fits narrow windows better, and the job count in the group list no longer overlaps a long
  group name.
- **Clearer hints for the install folder, the `crab` command, the SbatchMan config and the benchmark
  folder.** An empty benchmark folder is explained, and the cluster name is said to be only a label.
- **The dashboard finds the umbrella's `.local/configs.yaml` again.** The umbrella now names its filled
  configs file that way. With the old name the dashboard no longer recognized the umbrella, so it wrote
  the jobs file elsewhere. It writes it into `benchmarks/<folder>/` again, and the config picker offers
  the configs of the cluster that `env.sh` names.
- **A variable name is trimmed, and a name that cannot expand is refused.** Only letters, digits and
  underscores work in `{name}`; before, such a name was written and never expanded.
- **`pip install crab-hpc[dev]` takes the SbatchMan commit the umbrella pins.** Before, it took version
  2.0.4.
- **Documentation:** the SbatchMan line needs Python 3.11 or newer, because SbatchMan does.

## [1.5.1] - 2026-11-21

### Added

- **`check_config` warns when an app starts after an app that has `end: "f"`.** That app is stopped only
  once every other app is done, so the run waits for the experiment `timeout` unless it exits on its own.
  The warning says to give it a numeric `end`.

### Changed

- **The dashboard page answers only a local Host, and every response forbids framing and sniffing.**
  Before, only `/api` checked the Host. Now the page and the static files do too, and every response
  carries `Content-Security-Policy: frame-ancestors 'none'` and `X-Content-Type-Options: nosniff`, so
  another site cannot show the dashboard in a frame. Breaking: a client that sends a Host that is not
  a local name, such as a reverse proxy that rewrites Host, now gets a 403 for the page as well.
- **The dashboard's data and config folders, and the staging folder on the cluster, are private to
  your account.** Staging still works when the folder belongs to another account and `chmod` fails.
- **`crab web` warns when `--host` is not a loopback address.** The dashboard is then open to the
  network, and the docs now say so.

### Fixed

- **`crab web` on a port that is taken prints a short hint and exits 1.** Before, it printed the
  start banner, then uvicorn's own bind error, and exited with status 3.
- **Security: a results fetch can no longer write outside its cache.** It walks the remote tree itself
  and never creates a symlink, so a hostile SFTP server cannot plant a link that points elsewhere.
- **A failed app that exits on its own keeps its stderr in `error_app_<n>.log`.**
- **A wrapper key named like a CSV column, such as `run_id` or `msg_size`, is a parse error.** The
  message names the reserved columns.
- **`check_config` names the problem when an app key is not a numeric string.** App keys are `"0"`,
  `"1"` and so on.
- **A results fetch reports done only after its status snapshot is written.**
- **A long config name no longer ends in HTTP 500.** One unreadable file no longer empties the
  library list.
- **Profile names and config ids no longer accept a trailing newline.**
- **Documentation:** `crab web` is for a single-user machine because another local user can read the
  token; `SECURITY.md` supports the latest release of each line; `results.md` says a run cut by the
  timeout counts in `total_runs` only; the install steps and troubleshooting headings, the `zsh`
  editable install command and the architecture page were corrected.

## [1.5.0] - 2026-11-15

### Added

- **`crab probe` warns when it probably describes a login node, or when `nvidia-smi` sees other GPUs
  than sysfs.** It still exits 0 and prints the block; the warnings appear only when it reads the live
  node, not with `--sysfs` or `--node-file`.
- **Slow steps show a progress line.** `crab update` and `crab wrappers` print the current stage, what
  they wait for and how long. On a terminal this is one updating line; otherwise plain lines. The
  dashboard shows the same for connect, install, wrappers, benchmarks, submit and results fetch, on the
  Remotes card and where the action runs. It reads the new `GET /api/remotes/{name}/progress`.
- **The Author view edits wrapper attributes.** An app card has a wrapper settings section for
  attributes such as `input_file`.
- **`make core` installs CRAB and the wrappers without the setup wizard.** Scripts and installers can
  call it. `make` also reuses an existing virtual environment.

### Changed

- **The message of a failed Blink build with a `gpu` setting of `cuda` or `hip` no longer says the
  toolkit is the cause.** It now names the toolkit as one possible cause and points at CMake's output.
- **The node check names the app and the local rank that need a NIC port it finds wrong.** Before, the
  message gave only the port and its state; now it ends with, for example, `needed by app 0 local rank 2`.
- **Apps that bind `gpu: "per-rank"` and run at the same time get different GPUs of the node.** Before,
  each such app started at GPU 0. Now an app skips the GPUs the earlier apps hold, and the run stops
  before it is submitted when too few are free; use `"gpu": "shared"` to put apps on the same GPUs on
  purpose. Breaking: a config whose co-running per-rank apps need more GPUs than a node has now fails. See
  [ADR-044](https://hlc-crab.readthedocs.io/en/latest/dev/dashboard/decisions/adr-044-co-running-apps-get-disjoint-devices/).
- **`bind.nic` `exclusive` also keeps other apps on the same node off the NIC.** Before, it only
  refused two ranks of one app sharing a NIC. Now a NIC held by an `exclusive` app, or one an
  `exclusive` app would take from another app, stops the run before it is submitted. Apps that name
  no NIC are not checked.
- **`crab web` listens on port 8899 by default.** The default was 8765. `--port` and `CRAB_WEB_PORT` still
  set it, and a `CRAB_WEB_PORT` that is not a port number now prints a warning. Breaking: a bookmark or
  script that uses port 8765 needs the new port or `--port 8765`.
- **The dashboard API refuses a lookalike Host or Origin and an Origin on another port.** A Host or Origin
  must be a loopback name with a numeric port, and an Origin must use the port the request arrived on.
  An unknown `/api` path answers a 404 JSON error, not the app page. Breaking: a client that relied on
  either old behavior, such as a reverse proxy that rewrites Host, now gets a 403 or a 404.
- **The Add cluster form refuses a name that exists.** The message says what to do and sits beside the
  Name field, and save errors show inside the form.
- **`crab update` and `crab wrappers pull` refuse inside a superproject.** When CRAB or the wrappers
  clone is a submodule of an umbrella checkout, the message tells you to update the umbrella.
- **The custom benchmark wizard asks for the benchmark ID** and defaults to no launcher override.
- **Cluster profiles are saved with private permissions.** A setup line that is not valid is refused
  when the profile is saved.
- **The docs were rewritten for plain English.** Every user page is tighter, the installation layout
  moved to the architecture page, and a style guide and a test keep dashes, filler words and AI framing
  out.

### Fixed

- **With no GPU bound, `cores: "nearest"` follows the NIC of a `tag` or `spread` pick.** Each rank takes
  a core in the NUMA domain of its NIC. When that domain has no free core, the rank takes a core of
  another domain and the resolved placement carries a warning that names the NIC.
- **An app's output that is not valid UTF-8 no longer crashes the run.** CRAB decodes an app's
  standard output and standard error with replacement characters. Before, a run ended with a
  `UnicodeDecodeError` when an app printed other bytes, or when the 4 MiB cap on standard error cut
  inside a multibyte character.
- **A `null` tag in the `topology` of a preset is an error.** It used to be accepted and read as the
  tag `None`. The message names the NIC and the tag position.
- **The Author page has one main landmark and fits a 1280 px window.**
- **Dialogs trap focus and close on Escape.** Error banners are announced, icon buttons and inputs have
  names, and the dimmest text meets a 4.5:1 contrast in both themes. Connection errors say what to do
  and show the cluster's own message.
- **The dashboard copes with a bad cluster.** A dropped or slow SSH connection is noticed, and one slow
  cluster no longer blocks the others. A timed-out CRAB check no longer leaves the cluster shown as
  connected. A cluster with an older or newer CRAB gives a readable error on every call. Installing
  again on a half-built folder continues instead of failing.
- **`crab update` keeps a detached checkout on its own release line.** A checkout on the SbatchMan line
  no longer picks a product tag.
- **`make` works on a cluster with a Python module loaded.** It ignores an inherited `PYTHONPATH`, and
  `activate` clears `PYTHONPATH` and `PYTHONHOME`. `make clean` never deletes a venv outside the
  checkout, and `make` does not clone the wrappers when `CRAB_PATH_WRAPPERS` points at them.
- **The progress line keeps its dot beside the text when the text wraps**, and never reroutes standard
  output.

### SbatchMan line

These changes are only in `v1.5.0+sbatchman`. Everything above applies to both lines.

- **Saved dashboard campaigns lose their config name.** The saved field was renamed and there is no
  migration. Breaking: open each saved campaign and type the config name again.
- **The campaign editor writes the `configs:` key** and names the SbatchMan config field `config` in
  every place. Before, the file had no `configs:` line.
- **On an umbrella cluster the dashboard writes the campaign into `benchmarks/<folder>/`.** The
  SbatchMan page asks for the benchmark folder and suggests config names from the cluster. A new
  folder name creates the folder. Before, the file was staged in `CRAB/.web_staging/` of the
  install directory.
- **A write that cannot probe the cluster fails, and a write without overwrite is atomic.** A file
  that appeared in the meantime is never replaced.
- **A group that uses `$VAR` in a config gets an unquoted heredoc,** so the variable expands on the
  cluster.
- **The editor refuses cpus, bind, empty and duplicate tags before it writes.**
- **The `web` extra installs PyYAML.**
- **This line mounts no Jobs or Results routes.** Unknown dashboard paths go to the SbatchMan page.

## [1.4.0] - 2026-11-02

### Added

- **A `gpu` setting for Blink in `crab setup`.** The wizard asks for the GPU backend (`auto`, `off`,
  `cuda` or `hip`) after the module line and passes it to Blink's CMake build. The receipt records the
  answer. See
  [Example: build Blink from source](https://hlc-crab.readthedocs.io/en/latest/using/installation/#example-build-blink-from-source).
- **The shared preset `leonardo_gpu`.** It extends `leonardo`, asks for the four GPUs of a booster node
  and carries that node's `topology`. It comes with `crab update` of crab-wrappers. See
  [Variants with `extends`](https://hlc-crab.readthedocs.io/en/latest/using/presets/#variants-with-extends).
- `examples/leonardo/gpu/`: the Blink all-to-all and allgather on GPU memory, one rank per GPU, for
  `leonardo_gpu`.
- **A wrapper can declare `default_msg_size`.** It is the size recorded in the CSV `msg_size` column
  when the app's `args` have no `-msgsize`. See
  [Writing a wrapper](https://hlc-crab.readthedocs.io/en/latest/extending/wrappers/).

### Changed

- **Blink runs without `-msgsize` record 1024 in `msg_size`, not 0.** The Blink wrappers need the
  crab-wrappers update that declares the size. Runs recorded earlier keep their 0.

### Fixed

- **An app that writes a lot to standard error no longer stalls its run.** CRAB now reads each app's
  standard error while the app runs. Before, it read it only after the app exited, so more than about
  64 KB blocked the app until its timeout, and an app that CRAB stopped kept only 64 KiB of it.
- **CRAB keeps the last 4 MiB of an app's standard error in memory** and warns once when it cuts the
  rest. That is where a failure message comes from.

## [1.3.0] - 2026-11-02

### Added

- **Placement by intent.** An app's `bind` key says which cores, NICs and GPUs its ranks get
  (`"bind": {"gpu": "per-rank", "nic": "nearest", "cores": "nearest"}`) without naming a device, so one
  config runs on clusters that name them differently. A literal `gpus` key (one GPU index per rank) sits
  next to `nics`; both go through the same launch shim. See
  [Placement by intent](https://hlc-crab.readthedocs.io/en/latest/reference/configuration/#placement-by-intent-bind).
- **`topology` in presets.** A preset can describe one node type (GPUs, NIC ports, NUMA domains, the
  nearest NIC of each GPU, physical cores). It is plain data, handwritten or written by `crab probe`, and
  is checked when the preset loads.
- **`crab probe`.** Describes the node it runs on as a `topology` block from Linux sysfs, with no vendor
  tool. `crab probe --check -p <preset>` compares a node with a preset's topology and names each
  mismatch: a port that is down, a different GPU count, fewer GPUs visible to the job than the node has.
- **A node check before the first run.** An experiment whose apps use `bind` runs the same check on every
  node, through its launcher, and stops with a per-node report if the preset's topology does not describe
  them.
- **The run folder keeps the placement.** `crab_run.json` gains `placements` (what `bind` resolved to, per
  local rank, and the node check's outcome), and a run with `bind` also writes `config.resolved.json`,
  which CRAB refuses to replay under another preset, topology or resolver.
- `examples/placement/`: a GPU all-to-all with `bind` and its control with `"nic": "default"`.

## [1.2.0] - 2026-11-01

### Breaking: read before upgrading

This release changes the presets format and where presets live, inside the 1.x line
([ADR-041](https://hlc-crab.readthedocs.io/en/latest/dev/dashboard/decisions/adr-041-presets-in-crab-wrappers/)).
It also stops guessing folders from the current directory: a value that names a folder must be
absolute.

- `CRAB_HOME`, `CRAB_PATH_WRAPPERS` (each entry), `CRAB_PATH_PRESETS` and
  `CRAB_WEB_CONFIG_DIR`/`_DATA_DIR`/`_LIBRARY_DIR` must be absolute paths (`~` is fine). A relative
  value stops the command with an error that names the variable.
- The single-file overrides are refused. `local/presets.json` (in CRAB's home) and `presets.json`
  in the config folder (`~/.config/crab/presets.json` or `$CRAB_HOME/config/presets.json`) are no
  longer read. While one exists, every command that loads presets stops with a message that names
  the file. Move your presets into the overrides folder, `local/presets/` in a checkout or
  `~/.config/crab/presets/` in an install, as any `*.json` file. `CRAB_PATH_PRESETS` now names that
  folder, not a file; one that still names a file is refused with a message that names it.
- A preset in your overrides with the name of a shared preset now patches it. Before, it replaced
  it whole. A copy of a whole preset that you moved over still loads, but it repeats the shared
  `header` lines and any flag not written as `--name=value`: cut it down to the lines you changed.
  A patch cannot remove a shared flag or header line. To drop one, write a complete preset under a
  new name.
- `_common` is removed. A `_common` key in any presets file is an error. CRAB now sets
  `CRAB_ROOT=__CWD__` for every preset on its own, and a preset's own `CRAB_ROOT` wins.
- CRAB ships no presets. They are `presets/<cluster>.json` in the crab-wrappers clone, so CRAB 1.2.0
  needs a clone at the tag `v1.2.0`, which `crab update` checks out. A clone left on an older tag
  has no `presets/` folder and offers no presets: run `crab update`. CRAB says so when it finds
  none.
- A checkout with local edits to the tracked `src/crab/presets.json` (or `config/presets.json`) is
  refused by `crab update`, with the steps to move the edits into `local/presets/`.
- The shared presets write the account of a cluster as a required mark, `--account=<YOUR_ACCOUNT>`.
  `crab run`, `crab validate -p` and `crab nodes -p` refuse such a preset until your overrides set
  it.
- A relative path in an app's `binary` key (`bin/xhpl`, `./xhpl`) is refused by `crab validate` and
  `crab run` before anything is submitted. Use the full path (`~` and `$VAR` are fine, expanded
  where the job runs) or a command name on `PATH`.
- A relative wrapper `path` that is not on the wrapper search path is no longer looked for
  relative to the current folder, or under the first `CRAB_PATH_WRAPPERS` folder. The run stops
  with `wrapper <path> not found on the wrapper search path`. Put the wrapper in `local/wrappers/`
  or in a `CRAB_PATH_WRAPPERS` folder, or use an absolute path.
- A relative `global_options.datapath` is relative to CRAB's home (the repository root in a
  checkout), not to the folder you run `crab` from. `~` and `$VAR` are expanded, and the results
  folder is always absolute. An empty or null `datapath`, or one that uses a variable that is not
  set, is refused before anything is submitted.
- Slurm jobs start in their data folder instead of the folder `crab run` was typed in. A preset
  `header` line with a relative path (`source ./env.sh`) must become absolute. A preset's own
  `--chdir` directive still wins.
- The `.env` preset file (just the preset name, used when neither `-p` nor `CRAB_PRESET` is given)
  is read from CRAB's home, the repository root in a checkout and `~/.local/share/crab` (or
  `$CRAB_HOME`) in a pip install, instead of the folder you run `crab` from. A `.env` in the
  current folder is ignored.

### Added

- Presets live in crab-wrappers and move with it: `crab update` brings the presets of the release
  you run, and `crab update --head` the newest ones. Each folder of `CRAB_PATH_WRAPPERS` can hold a
  `presets/` folder, and the first folder that has a name wins.
- `extends`: a preset can start from another one (`"extends": "leonardo"`) and set only what
  differs, for a variant such as a GPU or a CPU partition.
- `notes`: a short list of remarks on a preset.
- Required marks, `<YOUR_NAME>`, for values only the user knows. They are allowed in `env` values,
  in `--name=value` flags and in a launcher `command`, and not in `header` lines.
- `crab presets show <name> [--json]` prints a preset as CRAB will use it, the file each value
  came from, what is still unset and the override to write.
- `crab info --json` gains, per preset, `needs` (the unset marks) and `notes`, and at the top level
  `presets_sources` (the shared folders searched), `presets_overrides` (the overrides folder) and
  `presets_error` (the reason when no presets can be loaded). The contract schema stays `2`. The
  text output of `crab info` prints the overrides folder and marks the presets that need setup.
- The Remotes card of the dashboard flags the presets that need setup.

### Changed

- `crab setup` and `crab receipts set` store the binary path as an absolute path: `~` is expanded
  and a relative path is made absolute from where you type it. A bare command name (a module's
  executable) stays as typed. In a launcher line of several words every path is made absolute. The
  dashboard's receipt import refuses a relative path.
- A receipt that holds a relative binary path (or one starting with `~`) is no longer used: it
  meant a different file depending on the folder the job started in. Such a receipt is ignored and
  the wrapper's own executable on `PATH` is tried; the run stops with an error naming the receipt
  only when nothing else provides a binary. Register the binary again with `crab setup` or
  `crab receipts set`.
- The merge rules are by field. `env` merges by key and `null` removes a key. `sbatch` and launcher
  `flags` replace a shared item by its `--name=` and append every other item. `header` and `notes`
  add to the shared ones. The mpirun `export` list is a union. Everything else is replaced. See the
  [presets format](https://hlc-crab.readthedocs.io/en/latest/reference/presets/).
- Preset errors name the file: a name defined twice in one folder, an `extends` that points nowhere
  or loops, an override with no base preset.
- The documentation covers the four kinds of per-user values (account, a choice the cluster
  offers, your own environment, a cluster gotcha), with recipes for your own UCX or OpenMPI build, a
  virtual environment or modules, and a QoS.

### Removed

- `src/crab/presets.json` and the `_common` block.
- The `example_preset` entry, and its exclusion from tab-completion.

### Fixed

- `crab setup` no longer fails to clone a benchmark when it is started from inside the leftover
  folder it removes: recipes now clone from the folder above the target.
- Removing a leftover folder (`crab setup`, `crab wrappers pull`) no longer strands the command in
  a deleted folder when you started it from inside: CRAB steps out first.
- `crab update`, the dashboard's dependency installer and the `crab setup` module and search steps
  no longer depend on the folder you started them from (they failed when it had been deleted).
- Local jobs and the dashboard's local connection no longer pick up a `crab` package (or `crab.py`)
  from the folder you started them in: they start from a folder CRAB chooses.

## [1.1.0] - 2026-10-21

### Changed

- `crab validate` and `crab run` refuse an app whose wrapper `path` is not on the wrapper search
  path, before anything is submitted. Before, the job started and failed inside its first run with
  `Wrapper not found`. For a Blink wrapper renamed in 1.0 (for example `blink/a2a_b.py`) the
  message names the new path. For the removed `bursty_noise` wrappers it names the replacement and
  the flags to use. A `CRAB_PATH_WRAPPERS` set in the preset's `env` is honored (`crab validate`
  needs `-p` to see it), and `crab worker` gives the same rename message.
- The dashboard's Author view lists a wrapper the selected cluster does not have
  (`wrapper <path> is not on <cluster>.`) once that cluster's wrapper list has loaded.
- crab-wrappers 1.1.0 lets the gpubench wrappers be listed without `CRAB_SYSTEM` set.

### Fixed

- A binary path from a receipt or from a wrapper's built-in default counts only when every path in
  it exists. Before, `crab wrappers list` showed `receipt` for programs that were never built, and
  a run failed on the missing file. Now the lookup goes on to the wrapper's `executable` on `PATH`,
  and when that fails too, the missing-binary error names the absent path. The app's `binary` key
  in the config still wins even when the file is absent.

## [1.0.0] - 2026-10-21

### Read before upgrading

- The terminal UI is removed. `crab tui` and the `tui` extra are gone; use the web dashboard
  (`crab web`) instead.
- The distribution is now named `crab-hpc`. The import name and the command stay `crab`. An old
  `crab` distribution in the same environment is uninstalled by `crab update`, because it owns the
  `crab` script the new one writes.
- The shipped presets moved from `config/presets.json` into the package (`src/crab/presets.json`).
  Presets now merge in three layers: the shipped file, then your user presets file
  (`~/.config/crab/presets.json` on an install, or the path in `CRAB_PATH_PRESETS`), then the
  checkout's `local/presets.json`. A preset with the same name replaces the earlier one whole. A
  checkout with local edits to the moved file is refused by `crab update`: move them to
  `local/presets.json`.
- `crab update` now goes to the newest release by default: a checkout moves to the newest
  `vX.Y.Z` tag and the wrappers clone to the matching tag. `crab update --head` follows the branch
  for both, as `crab update` did before. `--to-release` is still accepted and is the default.
- The old `read_data()` return shape, one list of samples per metric, is an error. A wrapper that
  still returns it fails its runs, and `crab parse` exits with an error that names the wrapper.
  Return rows, one dict per sample. The stock wrappers in crab-wrappers are migrated; update them
  with `crab update`. Private wrappers need the change by hand (see
  [Writing a wrapper](https://hlc-crab.readthedocs.io/en/latest/extending/wrappers/)).
- A receipt file that exists but cannot be read or parsed is an error. Before, CRAB copied it to
  `.bak` and carried on as if there were no receipt. Now the command stops with a message that
  names the file, and leaves it as it is: fix or delete it, or register the binary again with
  `crab receipts set`.
- The shipped presets no longer set `CRAB_PATH_WRAPPERS`, so a value you export reaches the jobs.
  A preset that sets it in its `env` still wins. The default search path is unchanged.
- The product branch is `develop` (it was `feature/web-dashboard`). `master` gets releases.

### Added

- `crab validate <config> [-p <preset>] [--json]` runs the pre-submit checks of `crab run` without
  submitting. With a preset it also checks the config against what that preset can run. The
  dashboard shows the same config-only checks as warnings when you save an experiment.
- CRAB installs with pip or pipx as `crab-hpc` (`pipx install "crab-hpc[web]"`), next to the git
  checkout. There are two layouts, decided in one module, `crab.paths`
  ([ADR-038](https://hlc-crab.readthedocs.io/en/latest/dev/dashboard/decisions/adr-038-two-layouts/)). A checkout keeps its state in
  the repository as before. An install keeps results, benchmarks and the wrappers clone in
  `~/.local/share/crab`, and receipts, private wrappers and the user presets file in
  `~/.config/crab`. `CRAB_HOME` and `CRAB_PATH_PRESETS` move them. `crab info` prints the layout,
  and `crab info --json` gains a `layout` field.
- An installed CRAB clones crab-wrappers on first use, with one printed line. It never does so
  inside a `--json` call or in `crab worker`, which print a hint instead.
- The user presets file between the shipped presets and `local/presets.json`.
- The public surface 1.0 keeps stable: the CLI, its `--json` outputs, the `crab worker` seam, the
  config and presets formats, the result files, the wrapper base class, receipts and the
  environment variables
  ([ADR-039](https://hlc-crab.readthedocs.io/en/latest/dev/dashboard/decisions/adr-039-public-surface-1-0/)).
- The dashboard's Wrappers section. It shows each target (This laptop and every connected
  cluster) with its crab-wrappers clone compared to GitHub, a Pull or Clone button, the wrappers
  that need attention, a Library tab with the wrapper tree and each wrapper's summary, and a
  command to start a new wrapper. The experiment editor links each wrapper to its summary. It is
  backed by `crab wrappers status --json`, `crab wrappers pull --json` and
  `crab wrappers show --json`.
- A cluster profile in the dashboard can name its own `crab` command, for a cluster where CRAB is
  installed with pipx. The dashboard then skips the installer and the CRAB folder on that cluster.
- A user guide for the web dashboard, a CLI reference that covers every command with its real
  flags, and a results page that explains what a job writes and the three ways to read it.
- CI builds the wheel and the sdist, installs the wheel in a clean virtual environment and runs
  CRAB from it (Python 3.10 and 3.12). A contents check on the wheel keeps the presets and the setup
  recipes in it.

### Changed

- The generated Slurm script activates the virtual environment of the interpreter that submitted
  the job (`<sys.prefix>/bin/activate`), instead of the checkout's `.venv`.
- The dashboard's guided install on a cluster clones `develop`.
- `crab web` offers to install the web extra for a pip install too, and says to run
  `pipx install --force "crab-hpc[web]"` if that fails.
- `crab update` on an install updates only the wrappers and prints `pipx upgrade crab-hpc`.
- A Blink wrapper path from before the folder move (`blink/<name>.py`) resolves to its new folder
  with a warning, as long as the name is unambiguous, so old configs keep running.
- The completion log names the scheduler that took the job (the local scheduler or Slurm) instead
  of always saying Slurm.
- The package metadata is complete (license, classifiers, URLs), the dependency list no longer pins
  transitive packages by hand, and the `all` extra now equals `web`.
- The Blink examples use Blink's folder layout for wrapper paths.

### Removed

- The TUI (`crab tui`, the `tui` extra and its `textual` dependencies).
- The list-per-metric `read_data()` shape, and the warning that announced its removal.

### Fixed

- A value of `CRAB_PATH_WRAPPERS` that you export reaches the jobs (the shipped presets used to
  overwrite it).
- `crab_run.json` and the missing-wrappers hint no longer assume a checkout: an install records no
  commit and tells you to run `crab wrappers pull`.
- Errors from a cluster in the dashboard keep the end of stderr, where the cause usually is.
- `crab list-benchmarks` skips sample files.
- `crab wrappers` import output stays off `--json` stdout.
- The dashboard links a wrapper's summary only for wrappers that the target lists.

## [0.5.1] - 2026-10-19

### Fixed

- `crab setup`: a blank module line when building from source now loads no modules. It used to
  load `module load gcc openmpi`, the example the prompt showed as its default.
- `crab web` in an environment without the web extra offers to install it, instead of stopping
  with "No module named 'uvicorn'".

Update with `crab update --to-release`.

## [0.5.0] - 2026-10-15

### Read before upgrading

- Presets changed shape. How a machine runs work is now set by preset fields (`scheduler`,
  `launcher`, `launchers.srun`, `launchers.mpirun`) instead of `CRAB_*` variables in `env`. The
  shipped presets are converted; convert your own in `local/presets.json` by hand: add
  `"scheduler": "slurm"`, set `"launcher"`, move the flags into `"launchers"` and delete the old
  keys from `env`. A preset without `scheduler`, with an unknown key, or with an execution field
  in `_common` is refused.
- `CRAB_WL_MANAGER`, `CRAB_SCHEDULER`, `CRAB_MPIRUN`, `CRAB_MPIRUN_ADDITIONAL_FLAGS`,
  `CRAB_MPIRUN_MAP_BY_NODE_FLAG`, `CRAB_MPIRUN_HOSTNAMES_FLAG` and `CRAB_PINNING_FLAGS` are no
  longer read. In a preset's `env`, an app's `env` or a worker's environment they stop CRAB with
  an error that names the replacement, for example "env.CRAB_PINNING_FLAGS is no longer read; use
  launchers.srun.flags". `CRAB_MPIRUN_HOSTNAMES_FLAG` has none: delete it, mpirun finds the job's
  nodes itself.
- Configs are written with `schema_version` 2, by the dashboard and in the shipped examples. CRAB
  0.4.0 refuses them ("This config has schema_version 2, but this CRAB reads up to 1"), so update
  CRAB on every cluster you submit to. Configs with version 1 or no version run as before.
- Update the dashboard and the clusters together: the `--json` contract is now version 2, and the
  dashboard shows "This cluster's CRAB is older than the dashboard. Run crab update on the
  cluster, then reconnect." for a cluster still on 0.4.0.
- The wrappers left the CRAB repository. They live in HLC-Lab/crab-wrappers, and `make` and
  `crab update` clone them into `wrappers/`. Coming from 0.4.0, run `crab update` twice: the first
  run still uses the old update code, the second clones the wrappers. Without them, a command that
  needs a wrapper stops with "wrappers/ is missing: run `crab update` to clone the wrappers".
  `wrappers/` follows the main branch of crab-wrappers; private wrappers go in `local/wrappers/`.
- Blink wrappers are named after Blink's own programs, and the short names are gone: a config that
  still uses one fails with "Wrapper not found". `a2a_*` is now `alltoall_*`, `agtr_comm_only`
  `allgather_comm_only`, `ardc_*` `allreduce_*`, `bdc_*` `broadcast_*`, `barrier` `barrier_b`,
  `inc_*` `incast_*`, `o2o_*` `pairwise_*`, `ping-pong_b` `pingpong_b`, `pw-ping-pong_b`
  `pingpong_pairwise_b`. `ring_bsnbr`, `ring_nb`, `checker` and `null_dummy` keep their names.
  `blink/README.md` in crab-wrappers has the table and a sed command that renames the wrappers in
  a config.
- Blink builds with CMake (3.16 or newer) since upstream dropped its Makefile, and its programs
  end up in `build/bin/`. A blink receipt from an older CRAB points at the old `bin/`, where the
  new names do not exist: run `crab setup` again (it offers to clear the old build), or
  `crab receipts set blink --binary <blink checkout>/build/bin`.
- Upstream Blink also renamed `-bprand` and `-blrand` to `-bpdist` and `-bldist` (an old flag
  aborts with "Unknown argument"), and `pingpong_b` now reports the five standard durations,
  without bandwidth. `bursty_noise_a2a` and `bursty_noise_incast` exist only in the blink-clean
  fork and need a receipt or a `binary` key that points at it.
- Slurm directives that CRAB sets itself are refused before submitting instead of being ignored:
  `--nodes` (`-N`), `--ntasks-per-node` and `--ntasks` (`-n`), in `sbatch_directives` or in a
  preset's `sbatch`. Use `numnodes` and `ppn`.
- The allocation keys from before the allocation block (`allocationmode`, `partitionsplit`,
  `partitionlayout`, `allocationsplit`) are refused, and the error shows the equivalent allocation
  form. Before, they were ignored without a word.
- `ppn` in an experiment's `local_options` now takes effect (it was ignored), and an app can set
  its own. An app's `cpus`, `env`, `nics` and `ppn` are CRAB keys and no longer reach the wrapper
  as attributes.
- A receipt's `launcher_override` takes only `"srun"` or `"mpirun"` (`""` uses the preset's
  launcher); any other value fails the experiment at setup. `crab receipts set --launcher` accepts
  the same.
- The shipped local preset starts each app with mpirun (0.4.0 ran the command directly), so mpirun
  must be installed. Local jobs now have a time limit: `global_options.walltime`, `00:10:00` by
  default, after which the job ends TIMEOUT.
- Local jobs submitted by 0.4.0 (with a process id as job id) are not tracked any more: let them
  end before you upgrade. The `.crab_local_jobs/` folder in the checkout is not read and can be
  deleted.

### Added

- Running without Slurm. A preset with `"scheduler": "local"` runs the job on this machine, or on
  several machines reached over ssh (`hosts` or `hostfile` in the preset; passwordless ssh and the
  same software at the same paths). The job uses the first `numnodes` hosts.
    - Each local job runs under a detached supervisor that outlives your shell. Its id is
      `local-<n>` and its state lives in `~/.local/state/crab/`. `crab status` and `crab cancel`
      take `local-<n>` ids next to Slurm ones, and `crab nodes -p <preset>` lists a local preset's
      hosts and cores.
    - With exclusive hosts (the default) a job locks its hosts, and a second job that needs one of
      them waits in PENDING. `"exclusive": false` turns the locks off.
    - The walltime is enforced and the job ends TIMEOUT. Cancel and the walltime stop every
      process of the job, MPI ranks included. A job whose supervisor died, for example at logout,
      reads LOST; `loginctl enable-linger` keeps jobs running after you log out.
    - The direct launcher runs one process with no MPI (`ppn` 1, `numnodes` 1). `srun` with a
      local preset, or more nodes than the preset has hosts, is refused before submitting.
- mpirun as a launcher, on local hosts and inside Slurm jobs, where CRAB passes it the allocated
  hosts. It is set in the preset's `launchers.mpirun` (`command`, `flags`, `export`), and a config
  can pick the launcher and its flags per run or per experiment (`launcher`, `launcher_flags`).
    - Open MPI 4, Open MPI 5 and MPICH (Hydra) are supported, detected from `mpirun --version` or
      set with `launchers.mpirun.dialect`. Intel MPI, Open MPI older than 4 and an mpirun that
      only asks for srun are refused with a message that says what to set.
    - An app with `cpus` is bound to those cores in each MPI's own syntax (Open MPI 4:
      `--cpu-list` with `--bind-to cpu-list:ordered`). Open MPI's binding report is kept in
      `<experiment dir>/bindings_app_<id>.log`; Hydra gets none, since MPICH rejects
      `-report-bindings`.
    - Open MPI forwards only the variables it is told to: CRAB passes `PATH`, `LD_LIBRARY_PATH`,
      the preset's `env`, every `CRAB_*` variable, the app's `env` and the names in
      `launchers.mpirun.export`.
    - `crab_run.json` records the scheduler, the hosts used, the launcher, the mpirun version and
      dialect, and for each app its launch line, `ppn` and `env`.
- Shared nodes and co-runs. Allocation `"mode": "shared"` runs every app on all the nodes of its
  scope at the same time, to measure interference inside a node. `"cores": "disjoint"` (the
  default) keeps the apps on separate cores, `"shared"` lets them overlap. It goes at the top
  level of `allocation` or inside a partition.
    - New app keys: `cpus` (an explicit core list, one core per rank), `env` (variables for that
      app's ranks only), `ppn` (ranks per node: the app's, else `local_options`, else
      `global_options`) and `nics` (one NIC per rank through `UCX_NET_DEVICES`: rank i uses
      `nics[i % len(nics)]`).
    - Under srun, apps that share nodes run at the same time: each gets explicit step flags
      (`--exact --mem=0` for disjoint cores, `--overlap` with `map_cpu` for `cpus`, `--overlap`
      with no binding for shared cores). CRAB's binding replaces a `--cpu-bind` from the preset or
      the config for those apps, and the pre-submit check warns about it.
    - The job's `--ntasks-per-node` is the largest per-node load: apps that share a node add up,
      and a chain (start `sN`) counts once, at its largest `ppn`.
    - Refused before submitting: `cpus` lists that overlap in disjoint mode, `cpus` shorter than
      `ppn`, `cpus` under Slurm without `--exclusive`, co-run apps under Slurm where only some set
      `cpus`, and more cores than a local host has. `cpus` with the direct launcher, which does
      not bind, is a warning.
    - srun's CPU masks and each rank's NIC line go to `bindings_app_<id>.log` in the experiment
      directory, so the results show where every rank ran.
- Dashboard: the config editor sets the launcher and its flags per config and per experiment, the
  shared allocation mode and its cores, `ppn` per experiment and per app, and each app's `cpus`
  and `env`. At submit, the dialog shows what the chosen preset runs with (scheduler, launcher,
  local hosts) and flags what it cannot run, such as srun on a local preset or more nodes than
  hosts. Local jobs are submitted and followed like Slurm ones; a LOST local job counts as failed.
  The sbatch editor flags `--nodes`, `--ntasks-per-node` and `--ntasks` (and `-N`, `-n`) as
  refused, and warns about `-o` and `-e` as well as `--output` and `--error`.
- New warnings before a run: `collect` true with an `end` of `"f"` or a number (the output is
  lost if the app is still running when stopped), `numnodes`, `walltime` or `sbatch_directives` in
  `local_options` (ignored there), and unknown experiment keys.
- Examples: `examples/local/concurrent_collectives_stress` runs its apps together on shared nodes,
  and the new `examples/leonardo/congestion/corun_nics.json` co-runs a victim and an aggressor,
  each on its own NIC.

### Changed

- Apps are stopped with SIGTERM first and SIGKILL after 10 seconds, for the whole process group.
  srun gets to end its step and mpirun its ranks; before, SIGKILL first could leave MPI ranks
  running. The same order applies to `"f"` apps (stopped together, sharing one grace period),
  timed ends, the experiment timeout, and a worker that receives SIGTERM (`crab cancel`,
  `scancel`).
- After each run, a Slurm step of an app that is still running is cancelled with a warning, so it
  cannot hold the next run's nodes. A process that survives SIGKILL is named in the log.
- A split that sums to less than 100 leaves the remaining nodes idle, with a warning. Before, some
  of them were handed to the apps anyway.
- Every example declares `schema_version` 2 and uses Blink's program names. Most interference
  examples (cluster_di, leonardo scale and congestion) run their aggressors until stopped
  (`-endl`) and start the victims 3 s later, so the collected samples are taken under noise. The
  bursty noise uses upstream `alltoall_man` and `incast_nb` with 2 MiB messages instead of the
  fork-only `bursty_noise` programs.

### Removed

- The workerpool example and wrapper: workerpool was never a Blink program, and its scheduler no
  longer exists.

### Fixed

- `crab cancel` on a local job stops its apps. Before, they kept running and the job read UNKNOWN
  forever. CRAB also never signals pid 0, 1 or its own group from a local job's state file: a
  damaged file could make a cancel signal every process of the user.
- Jobs load modules on Lmod sites that have no `/etc/profile.d/modules.sh`.
- `crab setup` stops with the shell's error when the module line cannot be loaded, and offers to
  clear a leftover build from a failed attempt before building again.
- A wrapper path that cannot be imported as Python names the file in the error.
- `metadata.csv` rows written by a SbatchMan job carry the time the experiment started instead of
  "unknown".
- The editor reads "true" and "false" written as text the way the engine does, accepts `{name}`
  placeholders in allocation fields, and keeps one-dash sbatch directives (`-J name`) as written.

## [0.4.0] - 2026-10-07

### Read before upgrading

- An app with `start` `"sN"` now runs on app N's nodes, all along a chain (0, s0, s1 all run on
  app 0's nodes). Before, every chained app needed its own share of the allocation.
- A chained app that names a different partition gets a share of that partition instead: "start
  when app N ends, but on other nodes".
- `split` and partition splits list only the apps that get a share. Drop the entries of chained
  apps; a split that still lists them is rejected before submitting, and the error names them.
- Rejected before submitting: two apps that would both run on the same app's nodes at the same
  time, `"sN"` naming an app that does not exist, and start cycles.
- Before the first run on a cluster CRAB knows (such as leonardo), set your project account in
  `local/presets.json`: the shipped presets carry a placeholder. The tutorial and installation
  pages now say so.

### Changed

- Loading a config that uses `split` in the dashboard keeps chained apps on their predecessor's
  nodes, and the app card shows "on #N's nodes" for them.
- Wrapper paths in the examples point at the family folders (`blink/a2a_b.py`, not `a2a_b.py`):
  11 example files failed at launch with "Wrapper not found". `pingpong_interference`'s ring now
  uses `blink/ring_bsnbr.py` (`ring_b.py` never existed).
- `sequential_barrier`, `cong_analysis`, `allreduce_interference` and `pingpong_interference` pass
  the pre-submit checks. The interference baselines run on the victim group; experiments meant for
  all nodes get their own allocation. The 256-node killer chain runs its incast on the aggressor
  group.

### Fixed

- A job in which an experiment crashed (for example a missing wrapper) now ends failed, with the
  failed experiments named in the log. The other experiments still run first. Before, the job
  ended COMPLETED.
- When sbatch refuses a job, the error now shows Slurm's reason (for example "invalid account or
  expired budget") instead of only "exit status 1".

## [0.3.1] - 2026-10-07

### Fixed

- A blink run whose output was cut off (job killed while printing) is now an error. Before, the
  rows printed so far were recorded as a complete run.
- blink parses its table by content: MPI/UCX warning lines before or inside the table no longer
  break the parse, and the row count must match the benchmark's own "Measured M iterations".
- `pw-ping-pong_b` parses again (its Targets line used to break every run).
- blink wrappers return rows (no more one-list-per-metric deprecation warning).
- First real golden samples: `a2a_b` and `ardc_b`, captured on Leonardo.

## [0.3.0] - 2026-10-07

### Read before upgrading

- Allocations are checked before any run: a split over 100, a wrong split length, apps with zero
  nodes, and unknown or missing partitions are errors. A split under 100 is only a warning.
- Chained apps (`start` `sN`) still need their own nodes: CRAB does not reuse nodes yet.

### Fixed

- A run never records a previous run's output again (hard timeout, unreadable output).
- An experiment that fails midway keeps the runs it already completed (CSV and FAILED registry
  row).
- An empty app command is an error instead of a silent successful run.
- Wrappers raise on unparseable output instead of recording zeros (NCCL, gpubench, amg, miniFE,
  graph500).
- ember wrappers parse again; halo3d runs its own binary.
- Quantum ESPRESSO reads wall times in every QE format (s, m, h, d) and the final `ph.x` total.
- ph wrappers run `ph.x`, not `pw.x`; QE honours an explicit binary.
- graph500 and blink work with module installs.
- `crab setup` proposes real executables for module installs and its searches look for them.
- Dashboard: re-fetching results replaces the cache instead of nesting it, one failing cluster no
  longer breaks the Jobs and Results lists, history caches are scoped per cluster and system, and
  `~` expands only in path arguments, so profile names and result paths cannot escape their
  folders.

## [0.2.1] - 2026-10-06

The tag carries no release notes.

## [0.2.0] - 2026-09-30

The tag carries no release notes.
