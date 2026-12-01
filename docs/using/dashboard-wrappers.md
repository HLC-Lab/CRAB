# Wrappers in the web dashboard

The **Wrappers** page of the web dashboard (`crab web`, see [Installation](installation.md)) shows
which [wrappers](../glossary.md#wrapper) CRAB can see on this laptop and on each cluster you
connect, whether their copy is current, what each one measures, and whether its sample cases still
pass. It can edit a wrapper that lives in this laptop's `local/wrappers` (see
[Editing a local wrapper](#editing-a-local-wrapper)); it never creates one, so new wrappers are
written in your editor (see [Writing a new wrapper](#writing-a-new-wrapper)).

Every check runs the `crab` that is installed on the machine in question, so the dashboard shows
what a run there would see. The [equivalent commands](#the-same-from-the-command-line) are at the end.

## Targets

A target is a place the dashboard looks at wrappers (see the [glossary](../glossary.md#target)):

- This laptop is the machine running `crab web`. It is always listed and needs no connection.
- Each cluster profile from the **Remotes** page is a target too. A cluster is listed before you
  connect to it, but its wrappers show only once it is connected. The SbatchMan line (`+sbatchman`
  releases) has no **Remotes** page, so there this laptop is the only target, and the Wrappers
  page has no tabs and no **Showing** select ([that page](sbatchman-integration.md#the-wrappers-page)).

Each target has its own crab-wrappers clone (the folder `crab update` manages) and its own
[receipts](../glossary.md#receipt), so a wrapper can work on one target and fail on another.

## Status

The **Status** tab has one row per target:

| Column | Shows |
|---|---|
| Target | The name, and under it the wrappers folder (with `over ssh` for a cluster). A cluster that is not connected says `not connected`, with a **Connect** button (a cluster that logs in with a password says **Connect in Remotes** instead). |
| crab-wrappers | The short commit id and the subject line of the clone's latest commit. |
| GitHub | How the clone compares with [HLC-Lab/crab-wrappers](https://github.com/HLC-Lab/crab-wrappers) on GitHub. |
| Wrappers | How many wrappers the target has, and `N cannot load` in red when some do. |

The GitHub column says one of these:

| Text | Meaning and what to do |
|---|---|
| `up to date` | Nothing to do. |
| `N commits behind` | GitHub has commits the clone lacks. The button **Pull N commits** fast-forwards the clone. |
| `behind GitHub` | The same, but GitHub's commits have not been fetched yet, so there is no count. **Pull** fetches them. |
| `N modified files` | Tracked files in the clone were edited, which blocks a pull. Commit, stash or move the edits to `local/wrappers`, then Pull. When the clone is also behind, both lines show and the disabled **Pull** says `commit, stash or move the edits first`. |
| `not cloned yet` | The wrappers folder does not exist on that target. **Clone** clones it. |
| `ahead of GitHub`, `diverged from GitHub` | The clone has commits GitHub lacks (diverged: GitHub has others too). There is no button: resolve it in the clone with git. |
| `GitHub not reachable`, `unknown` | GitHub could not be asked, or there is nothing to compare. This is normal offline. |
| `not a git clone` | The wrappers folder is not a git clone (for example one you copied or pointed `CRAB_PATH_WRAPPERS` at), so there is nothing to pull. |

Pull reports what it did under the row: `Pulled <old> to <new>`, `Already up to date`, or
`Cloned at <commit>`. A pull that fails (edits in the way, a diverged clone) shows the error there
and changes nothing.
The dashboard checks GitHub when you open the page (the line under the table says when), and
**Check again** repeats the check. If a cluster's `crab` is too old for a command, the row says
`Update crab on <cluster> (crab update) to see this.`

### What needs attention

Click a connected row to select it (the arrow marks the selected one). Under the table the page
says what is wrong with that target's wrappers, or `Every wrapper loads on <target>`. The page
always starts on This laptop and never moves to another target by itself.

A machine only runs the applications it has built, so most wrappers on most machines have no
registered binary. That is normal and is not counted as a problem. The only problem is a wrapper
that cannot be loaded.

**Cannot load.** The wrapper's Python file raises an error when CRAB imports it. The tab shows the
count in red, each wrapper is listed with the first line of its error, and **Open in Library**
shows all of it. The error comes from the wrapper itself, so the fix is in your editor.

**Not registered.** A wrapper is registered when its binary is set in the config, has a receipt or
is found on `PATH`. For those whose binary was looked up and not found, a grey line says
`N wrappers are not registered on <target>. That is normal.` (on This laptop: `on this machine`),
and **Show them** lists them with the reason.
To run one, register its binary. What to do depends on the wrapper:

- When the wrapper names a receipt id, **Import binary** opens a form: the binary's path on that
  target, the launcher (`cluster default`, `srun` or `mpirun`) and optional commands to run first.
  **Save receipt** writes the receipt on that target, so every run there uses the binary. Receipts
  are per target: importing on one cluster does not change another.
- A wrapper without a receipt id cannot take an imported binary. Set the app's `binary` in the
  experiment config instead (see [Finding the binary](../extending/wrappers.md#finding-the-binary)).

**Lookup failed.** A second grey line: `N wrappers could not look up their binary`, with the
reason in parentheses and **Show them** for the list. The lookup itself raised an error, which is
normal on a laptop when a wrapper needs something only a cluster has (for example `CRAB_SYSTEM`).
A receipt would not fix it, so there is no **Import binary** for these.

## Library

The **Library** tab browses one target's wrappers. **Showing** (top right) picks the target,
among the connected ones. Switching target keeps the selected wrapper when the new target has it
too, so you can compare the same wrapper on two machines.

On the left, a tree of the wrappers by folder, with a **Filter wrappers** box (it matches any part
of the path, across all wrappers). Folders show their wrapper count when closed, and a folder with
more than six files shows `+ N more`. A section headed `local` comes first when the target has
wrappers in `local/wrappers`, the untracked folder searched before everything else (see
[Where CRAB looks for wrappers](../extending/wrappers.md#where-crab-looks-for-wrappers)). A
wrapper that cannot be loaded is marked `cannot load`.

**Registered only** (top right, on by default) keeps the tree short. Inside a suite that has a
registered wrapper, the wrappers that are `not registered` (their binary was looked up and not
found) are hidden; the selected wrapper always stays listed. A wrapper whose binary lookup failed
(`could not look up the binary here`) and a wrapper that cannot be loaded are never hidden. A suite where none is registered stays in the tree, collapsed, with its wrapper
count. Turn the box off to list everything. The choice is remembered in this browser. The Library
opens on a registered wrapper when there is one.

On the right, the summary of the selected wrapper. It is named after its file, without `.py`, and
shows:

- The path, and where the file came from: `view on GitHub at <commit>` links to the file at
  the clone's commit. A wrapper in `local/wrappers` says `only in this checkout`, and any other
  wrapper without a GitHub link (for example one in a folder that is not a clone of a GitHub
  repository) says `not on GitHub`.
- `Cannot load`, with the full error, when the wrapper does not import.
- The description. It is the wrapper file's docstring. When there is none, it is the first
  paragraph of the nearest `README.md` under the wrappers folder, with a line saying so. When
  there is neither, a line says there is no description.
- A short list under the title:
  - Binary: where the binary comes from on the shown target: `found, set in config`,
    `found, receipt`, `found on PATH`, `not registered on <target>` with the reason, or
    `could not look up the binary here` with the reason. **Import binary** sits on this row, under
    the same conditions as in Status.
  - Executable: the wrapper's executable, when it declares one.
  - Metrics: the metrics the wrapper declares, with their unit. `convergence target` marks a
    metric an experiment waits on (see [Convergence](../glossary.md#convergence)), and `check`
    marks a pass or fail verdict on the run (see
    [Correctness checks](../extending/wrappers.md#correctness-checks)). A wrapper with none says
    `none declared`.
  - Keys: the sweep dimensions each result row of the wrapper carries (for example `size`), when
    it declares any.
- Samples: the sample cases that name this wrapper, each with its arguments and what it expects
  (parsed rows or a parse error). **Test** runs the sample cases of the wrapper's app folder on the
  shown target and says `N ok`, or `N ok, M failed` with the failing cases, this wrapper's own
  cases first. A wrapper directly in the wrappers folder has no app folder and no Test button.
  Test runs the wrappers' own code on that machine, as listing them does.
- Source: **Show source** loads the wrapper's file, up to 256 KiB (a note says when the
  file is longer). A file that is a symlink out of its wrappers folder is refused. A wrapper in
  `local/wrappers` on This laptop also has an **Edit** button (see
  [Editing a local wrapper](#editing-a-local-wrapper)); every other source is read-only.

Samples, Test and Source come from the `crab` on the shown target, so on a cluster they need a
`crab` that has them; an older one answers `Update crab on <cluster> (crab update) to see this.`

A wrapper that was deleted from the target while the page was open reports that it is no longer
there. A target with no wrappers says so, and the Status tab can clone or pull them.

## Editing a local wrapper

A wrapper in `local/wrappers` on This laptop can be changed in the dashboard. Open it in the
Library, click **Show source**, then **Edit**. The source becomes a plain text box (no
highlighting). **Save** writes the file, **Cancel** drops your changes. Saving is refused, and the
file stays as it was, when:

- the text does not parse as Python: the message names the line;
- the file changed on disk after you opened the editor (for example in another editor): reload,
  then redo the edit;
- the file is longer than 256 KiB, or the new text would be.

After a save, **Test** runs the sample cases of the wrapper's app folder, the same as the **Test**
button in the summary, and says `N ok` or `N ok, M failed` next to the button.

There is no **Edit** for a wrapper in your crab-wrappers clone (shipped wrappers: copy the file into
`local/wrappers` at the same path and edit the copy) or for any wrapper on a cluster: the
dashboard writes files on this laptop only. Saving never creates a file, and it does not run the
wrapper; only **Test** does.

## Writing a new wrapper

The dashboard does not create wrapper files. **New wrapper** (top right of the Library) shows the
command that creates them, with a **Copy** button:

```bash
crab wrappers new myapp --local
```

Run it in a terminal on this laptop. With `--local` the wrapper goes to `local/wrappers/myapp/`,
which only exists in this checkout. Without it, the wrapper goes to your crab-wrappers clone,
ready for a pull request to
[HLC-Lab/crab-wrappers](https://github.com/HLC-Lab/crab-wrappers). Then edit the files in your
editor and reload the page: the wrapper shows up in the Library. [Writing a
wrapper](../extending/wrappers.md) covers the contract, the samples and `crab wrappers test`.

## From the experiment editor

In the **Author** page, each app of an experiment has an **About this wrapper** link under its
wrapper path. It opens the Library on that wrapper: on the cluster named in `Wrappers from <cluster>`
when that cluster has the wrapper, and on This laptop otherwise.

## The same from the command line

| In the dashboard | Command |
|---|---|
| Status row | [`crab wrappers status`](../reference/cli.md#crab-wrappers) |
| Pull, Clone | [`crab wrappers pull`](../reference/cli.md#crab-wrappers) |
| Library tree | [`crab wrappers list`](../reference/cli.md#crab-wrappers) |
| Library summary | [`crab wrappers show`](../reference/cli.md#crab-wrappers) |
| Show source | [`crab wrappers show --source`](../reference/cli.md#crab-wrappers) |
| Edit, Save | Your editor (no command) |
| Test | [`crab wrappers test <app> --json`](../reference/cli.md#crab-wrappers) |
| Save receipt | [`crab receipts set`](../reference/cli.md#crab-receipts-set) |
| New wrapper | [`crab wrappers new`](../reference/cli.md#crab-wrappers) |
