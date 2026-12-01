# From recipe to receipt

A receipt is the small JSON file that records where a benchmark's binary lives on this machine,
plus how to launch it. It is the bridge between building a benchmark and running it: a
[recipe](recipes.md) (or you, by hand) writes it; a [wrapper](wrappers.md) reads it.

Receipts live in the git-ignored `local/receipts/<benchmark_id>.json` (the folder is created on
first use). Receipts written by older versions in `config/environments/` are still read; when both
exist, the one in `local/receipts/` wins.

A receipt is only one of the ways a wrapper finds its binary: the app's `binary` key in the config
comes first, and the wrapper's `executable` on `PATH` comes last (see
[Finding the binary](wrappers.md#finding-the-binary)). An application that is on `PATH` when the
job runs needs no receipt at all.

A missing receipt is not an error, but a receipt file that exists and cannot be read or parsed is.
CRAB stops with a message that names the file and the problem (invalid JSON, a file that is not a
JSON object, or a permission error) and leaves the file as it is. Fix or delete it, or register the
binary again with `crab receipts set`.

## How `crab setup` generates one

When you run `crab setup` and configure a benchmark, the wizard's chosen strategy determines the
receipt's `type`:

| Wizard strategy | Receipt `type` | What gets recorded |
|-----------------|----------------|--------------------|
| Auto-detect / Manual path | `binary` | The located/entered path. |
| Environment module | `module` | The binary name, with the `module load …` command added as a pre-run hook. |
| Build from source | `source` | The freshly built path, plus any build metadata (e.g. `target_arch`). |

On success the wizard writes the receipt and prints a confirmation. See
[Installation → benchmark setup](../using/installation.md#set-up-benchmarks-crab-setup).

## Receipt structure

```json
{
    "id": "g500",
    "type": "source",
    "binary_path": "/home/me/CRAB/benchmarks/g500/src",
    "launcher_override": "",
    "hooks": {
        "pre_run": ["module load gcc openmpi"],
        "post_run": []
    }
}
```

| Field | Meaning |
|-------|---------|
| `id` | The `benchmark_id`. |
| `type` | `binary` / `module` / `source`: how it was configured. |
| `binary_path` | Where the executable (or its directory) lives. What the wrapper reads. |
| `launcher_override` | `""` (no override: the experiment's `launcher` option, then the wrapper's `launcher_hint`, then the preset's launcher), `"srun"` or `"mpirun"` (e.g. `mpirun` for QE). It beats all of those. Any other value makes the experiment fail at setup with an error naming the app. |
| `hooks.pre_run` | Shell commands run before each launch (e.g. module loads). |
| `target_arch` | (optional) Set from build metadata; used for the GPU/CPU partition guardrail. |

## How wrappers consume it

A wrapper with a matching `benchmark_id` reads the receipt through helper methods on `base`:

- `get_receipt()` → the parsed receipt dict.
- `get_binary_path()` → `binary_path` (override to append a specific binary name for suites).
- `get_pre_commands()` → `hooks.pre_run`.
- `get_launcher_override()` → `launcher_override`.

In addition, at run time the [orchestrator](../glossary.md#orchestrator) exports every receipt's
binary path as an environment variable `CRAB_PATH_<ID>` (uppercased id). Older wrappers read
that variable directly instead of calling `get_receipt()`; both work.

## Registering an installed binary with `crab receipts set`

For an application that is already installed, one command records it:

```bash
crab receipts set mybench --binary /scratch/me/mybench/bin/mybench \
  --pre-run "module load openmpi" --launcher srun
```

`--pre-run` can be repeated; `--launcher` overrides the preset's launcher (for example `srun` or `mpirun`).
Without `--launcher`, an ID that is a [setup recipe's](recipes.md) `benchmark_id` (for example
`qe-v7`) gets that recipe's launcher, so QE is launched with `mpirun` as after `crab setup`; any
other ID gets no override. The
command refuses a binary path that does not exist unless you pass `--allow-missing`, and
`--json` prints the saved receipt. The dashboard's Wrappers page uses the same command for its
"Import binary" action.

## Registering a custom binary with `crab setup`

For any binary that CRAB doesn't have a recipe for (something you built yourself, or an
application already installed on the cluster), run:

```bash
crab setup
```

and choose "Register a custom already-installed benchmark". The wizard asks, in this order:

1. The display name (for example `HPL Linpack`).
2. The benchmark ID, which names the receipt file and is the `benchmark_id` in experiment
   configs. The default is the display name in lowercase, with spaces and dashes turned into
   underscores. Only lowercase letters, digits and underscores are accepted; the prompt asks
   again otherwise.
3. The full path to the executable (`~` is expanded). If the file does not exist, the wizard
   warns and asks whether to register the path anyway.
4. The launcher. The first choice, and the default, is "preset": use the preset's launcher with
   no override. The others are `srun` and `mpirun`. Pick one of them only when the benchmark must
   not use the preset's launcher (for example `mpirun` for QE).
5. The pre-run commands, one per prompt, for example `module load gcc/12 openmpi/4.1`. A blank
   line ends the list.

If a receipt with that ID exists, the wizard asks before it overwrites it. Then it writes the
receipt for you. This is the recommended path: no JSON editing required.

## Writing a receipt by hand

If you prefer, create the receipt directly: write `local/receipts/<benchmark_id>.json` pointing
`binary_path` at your build:

```json
{
    "id": "mybench",
    "type": "binary",
    "binary_path": "/scratch/me/mybench/bin",
    "launcher_override": "",
    "hooks": { "pre_run": [], "post_run": [] }
}
```

As long as a [wrapper](wrappers.md) declares the same `benchmark_id` (`"mybench"`), it will resolve
the binary from this file.

!!! note "Receipts are system-dependent"
    A receipt describes one machine: its paths and module commands won't transfer. It is
    deliberately *not* committed (`local/` is git-ignored). Regenerate (or re-write) receipts on
    each system. See
    [System-dependent vs system-independent](../concepts/system-dependent-vs-independent.md).
