"""The umbrella clone on this machine: find it, list and read its jobs files, write new ones.

The SbatchMan line of the dashboard works on the laptop's clone of the umbrella repository
(ADR-048), never on a cluster. The clone keeps jobs files in ``<root>/benchmarks/<folder>/*.yaml``
and the SbatchMan configs template in ``<root>/configs/``. SbatchMan itself ships the files
to a cluster (``sbatchman sync``) and launches them there; CRAB only writes them.

Discovery order: ``CRAB_UMBRELLA_ROOT`` (the umbrella's ``env.sh`` exports it) decides alone
when it is set. Otherwise the parent of the first ``CRAB_PATH_WRAPPERS`` entry (``env.sh``
points it at ``<root>/crab-wrappers``), then the parent of the CRAB home (the umbrella's
``CRAB`` folder). A folder counts as the umbrella only when it holds ``benchmarks/`` and a
template under ``configs/``.

Every path a caller names (folder, file) is checked against ``<root>/benchmarks``: one safe
name per segment, and the resolved path must stay inside, so a symlink cannot lead a read or
a write out of the clone.
"""

from __future__ import annotations

import dataclasses
import hashlib
import importlib
import os
import re
import tempfile
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from crab import paths
from crab.web.errors import ConflictError, InputError, NotFoundError
from crab.web.remoteops.umbrella import BENCHMARK_FOLDER, check_benchmark_folder, config_names
from crab.web.store.sbatchman import campaign_slug

NOT_AN_UMBRELLA = (
    "This is not an umbrella folder. Start crab web from the umbrella folder after `source env.sh`."
)

# `clusters.yaml` is the template of the current umbrella; `leonardo.yaml` is the single
# template an older umbrella has.
TEMPLATE_NAME = "clusters.yaml"
OLD_TEMPLATE_NAME = "leonardo.yaml"

# The jobs files' `configs:` value. install.sh fills `.local/configs.yaml` from `clusters.yaml`;
# an older umbrella filled `.local/<template name>`.
FILLED_CONFIGS_REF = "../../.local/configs.yaml"

# A jobs file's name as it sits on disk: one segment, `.yaml`. Hand-written files may use
# underscores (the slug a new file gets never does), so reads accept more than writes make.
JOBS_FILE_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.yaml$")

# A jobs file is a few KB; refuse anything big rather than hold it in memory.
MAX_BYTES = 1_000_000


@dataclass(frozen=True)
class Cluster:
    """One block of the configs template and the config names it defines."""

    name: str
    configs: list[str] = field(default_factory=list)


@dataclass(frozen=True)
class Umbrella:
    """The umbrella the dashboard works on, or why there is none."""

    ok: bool
    reason: str = ""
    root: Path | None = None
    template: Path | None = None
    configs_ref: str = ""


@dataclass(frozen=True)
class JobsFile:
    folder: str
    file: str
    size: int


@dataclass(frozen=True)
class Written:
    path: Path
    folder: str
    file: str
    new_folder: bool


def _template_of(root: Path) -> Path | None:
    """The configs template under ``<root>/configs``, or None when there is none to use."""
    folder = root / "configs"
    if not folder.is_dir():
        return None
    for name in (TEMPLATE_NAME, OLD_TEMPLATE_NAME):
        if (folder / name).is_file():
            return folder / name
    found = sorted(p for p in folder.glob("*.yaml") if p.is_file())
    return found[0] if len(found) == 1 else None


def _accept(root: Path) -> Umbrella | None:
    if not (root / "benchmarks").is_dir():
        return None
    template = _template_of(root)
    if template is None:
        return None
    ref = FILLED_CONFIGS_REF if template.name == TEMPLATE_NAME else f"../../.local/{template.name}"
    return Umbrella(ok=True, root=root, template=template, configs_ref=ref)


def _candidates() -> tuple[list[Path], str]:
    """The folders to try, in order, and the failure text when the first one is the only one."""
    try:
        explicit = paths.env_path("CRAB_UMBRELLA_ROOT")
        wrappers = paths.env_path_list("CRAB_PATH_WRAPPERS")
    except ValueError as e:
        return [], str(e)
    if explicit is not None:
        return [explicit], (
            f"CRAB_UMBRELLA_ROOT points at {explicit}, which is not an umbrella folder "
            "(it needs `benchmarks/` and a template under `configs/`)."
        )
    found: list[Path] = []
    if wrappers:
        found.append(Path(wrappers[0]).parent)
    found.append(paths.crab_home().parent)
    return found, NOT_AN_UMBRELLA


def find_umbrella() -> Umbrella:
    """The umbrella clone this process runs in, or ``ok=False`` with the reason."""
    folders, reason = _candidates()
    for folder in folders:
        found = _accept(folder)
        if found is not None:
            return found
    return Umbrella(ok=False, reason=reason)


def require_umbrella() -> Umbrella:
    """The umbrella, or ``InputError`` with the reason when there is none."""
    found = find_umbrella()
    if not found.ok:
        raise InputError(found.reason)
    return found


def benchmark_folders(root: Path) -> list[str]:
    """The folders under ``<root>/benchmarks`` a jobs file can go into, sorted."""
    base = root / "benchmarks"
    try:
        entries = sorted(base.iterdir())
    except OSError:
        return []
    return [
        p.name
        for p in entries
        if p.is_dir() and BENCHMARK_FOLDER.fullmatch(p.name) and _inside(base, p)
    ]


def read_template(umbrella: Umbrella) -> str:
    """The template's text (capped), empty when it cannot be read."""
    if umbrella.template is None:
        return ""
    try:
        with umbrella.template.open("rb") as handle:
            return handle.read(MAX_BYTES).decode("utf-8", errors="replace")
    except OSError:
        return ""


def clusters_of(text: str) -> list[Cluster]:
    """The blocks of a configs template that define configs, with their config names."""
    import yaml  # type: ignore[import-untyped]

    try:
        doc = yaml.safe_load(text)
    except (yaml.YAMLError, ValueError, RecursionError):
        return []
    if not isinstance(doc, dict):
        return []
    out: list[Cluster] = []
    for key, block in doc.items():
        if isinstance(key, str) and isinstance(block, dict) and "configs" in block:
            out.append(Cluster(name=key, configs=config_names(text, key)))
    return out


def _inside(base: Path, target: Path) -> bool:
    try:
        target.resolve().relative_to(base.resolve())
    except ValueError:
        return False
    return True


def _check_file_name(file: str) -> str:
    if not JOBS_FILE_NAME.fullmatch(file):
        raise InputError(
            "The jobs file name must be one name ending in .yaml, with letters, digits, "
            "dots, dashes and underscores."
        )
    return file


def _folder_path(root: Path, folder: str) -> Path:
    check_benchmark_folder(folder)
    base = root / "benchmarks"
    path = base / folder
    if not _inside(base, path):
        raise InputError("That benchmark folder points outside the umbrella's benchmarks folder.")
    return path


def list_jobs_files(root: Path) -> list[JobsFile]:
    """Every ``benchmarks/<folder>/*.yaml`` of the clone, by folder then name."""
    out: list[JobsFile] = []
    base = root / "benchmarks"
    for folder in benchmark_folders(root):
        directory = base / folder
        if not _inside(base, directory):
            continue
        for path in sorted(directory.glob("*.yaml")):
            if not JOBS_FILE_NAME.fullmatch(path.name) or not path.is_file():
                continue
            if not _inside(base, path):
                continue
            try:
                size = path.stat().st_size
            except OSError:
                continue
            out.append(JobsFile(folder=folder, file=path.name, size=size))
    return out


def read_jobs_file(root: Path, folder: str, file: str) -> str:
    """The text of ``benchmarks/<folder>/<file>``.

    Raises:
        InputError: the folder or file name is not one safe name, or the path leaves the clone.
        NotFoundError: there is no such file.
    """
    path = _folder_path(root, folder) / _check_file_name(file)
    if not path.is_file():
        raise NotFoundError(f"There is no jobs file benchmarks/{folder}/{file} in the umbrella.")
    if not _inside(root / "benchmarks", path):
        raise InputError("That jobs file points outside the umbrella's benchmarks folder.")
    try:
        data = path.read_bytes()
    except OSError as e:
        raise InputError(f"Could not read benchmarks/{folder}/{file}.", detail=str(e)) from e
    if len(data) > MAX_BYTES:
        raise InputError(f"benchmarks/{folder}/{file} is too large to open in the editor.")
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError as e:
        raise InputError(f"benchmarks/{folder}/{file} is not UTF-8 text.") from e


def write_jobs_file(root: Path, folder: str, name: str, text: str, *, overwrite: bool) -> Written:
    """Write ``text`` to ``benchmarks/<folder>/<slug of name>.yaml`` atomically.

    The folder is created when missing. Without ``overwrite`` an existing file stays and
    ``ConflictError`` is raised; the check and the write are one step, so two saves cannot
    both win.

    Raises:
        InputError: the folder is not one safe name, the path leaves the clone, or the text
            is too large.
        ConflictError: the file exists and ``overwrite`` is false.
    """
    if len(text.encode("utf-8")) > MAX_BYTES:
        raise InputError("The jobs file is too large to write.")
    directory = _folder_path(root, folder)
    file = f"{campaign_slug(name)}.yaml"
    target = directory / file
    new_folder = not directory.exists()
    if directory.exists() and not directory.is_dir():
        raise InputError(f"benchmarks/{folder} is not a folder.")
    if target.is_symlink() or not _inside(root / "benchmarks", target):
        raise InputError("That jobs file points outside the umbrella's benchmarks folder.")
    directory.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".jobs-", suffix=".tmp", dir=directory)
    tmp = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(text)
        os.chmod(tmp, 0o644)
        if overwrite:
            os.replace(tmp, target)
        else:
            try:
                os.link(tmp, target)
            except FileExistsError as e:
                raise ConflictError(
                    f"benchmarks/{folder}/{file} already exists in the umbrella."
                ) from e
    finally:
        tmp.unlink(missing_ok=True)
    return Written(path=target, folder=folder, file=file, new_folder=new_folder)


# --- the configs template: read and validate ---------------------------------------------
#
# The Configs tab edits ``configs/clusters.yaml`` through ``ruamel.yaml``'s round trip, so
# comments, order and quoting survive an edit. Only a few fields of a config are managed
# (``MANAGED_FIELDS``); anything else a config sets is listed read-only. A value holding one of
# install.sh's ``<TOKEN>`` placeholders is never edited here.

# install.sh fills tokens such as <YOUR_ACCOUNT> and <CRAB_DIR> when it copies the template.
TOKEN = re.compile(r"<[A-Z][A-Z0-9_]*>")

SCALAR_FIELDS = ("nodes", "gpus", "time", "partition", "qos")
LIST_FIELDS = ("modules", "env")
# The fields a config form edits, in the order a new config writes them.
MANAGED_FIELDS = (
    "name",
    "nodes",
    "exclusive",
    "gpus",
    "time",
    "partition",
    "qos",
    "modules",
    "env",
)

# SbatchMan fills these two itself; a configs file does not set them.
_LOADER_FIELDS = frozenset({"cluster_name", "template_path"})

# The SbatchMan placeholder of a node count in a config's name or `nodes`.
NODES_PLACEHOLDER = "{nodes}"

NOT_CHECKED_NOTICE = (
    "SbatchMan could not be imported here, so the config keys are not checked. "
    "Install it in this environment (the `dev` extra) to check them."
)


@dataclass(frozen=True)
class DefaultValue:
    """One entry of a cluster's ``default_conf``, shown read-only."""

    key: str
    value: str
    token: bool


@dataclass(frozen=True)
class ConfigEntry:
    """One item of a cluster's ``configs:`` list, as the form shows it.

    ``index`` is its position in the list. ``locked`` names the managed fields whose value
    holds a ``<TOKEN>`` (or is not a plain value) and so cannot be edited; ``other_keys``
    are the keys the form does not manage (``tasks_per_node``, ``mem``, ...).
    """

    index: int
    name: str
    nodes: str | None = None
    gpus: str | None = None
    time: str | None = None
    exclusive: bool | None = None
    modules: list[str] = field(default_factory=list)
    env: list[str] = field(default_factory=list)
    partition: str | None = None
    qos: str | None = None
    locked: list[str] = field(default_factory=list)
    other_keys: list[str] = field(default_factory=list)


@dataclass(frozen=True)
class ClusterConfig:
    name: str
    scheduler: str = ""
    defaults: list[DefaultValue] = field(default_factory=list)
    configs: list[ConfigEntry] = field(default_factory=list)


@dataclass(frozen=True)
class ConfigsState:
    """What the Configs tab shows. ``revision`` identifies the file text it was read from."""

    exists: bool
    path: str
    revision: str = ""
    variables_nodes: list[int] | None = None
    clusters: list[ClusterConfig] = field(default_factory=list)
    # The keys SbatchMan accepts per scheduler; empty when SbatchMan cannot be imported.
    allowed_keys: dict[str, list[str]] = field(default_factory=dict)
    notice: str = ""
    problems: list[str] = field(default_factory=list)
    error: str = ""


def _yaml() -> Any:
    """A ``ruamel.yaml`` round-trip loader/dumper that keeps this file's layout byte for byte."""
    try:
        from ruamel.yaml import YAML
    except ImportError as e:
        raise InputError(
            "The Configs tab needs ruamel.yaml. Install it with `pip install 'crab-hpc[web]'`."
        ) from e
    yaml = YAML()
    yaml.preserve_quotes = True
    yaml.width = 4096
    # The template's layout: mappings by two, list items two columns inside their key.
    yaml.indent(mapping=2, sequence=4, offset=2)
    return yaml


def allowed_config_keys(scheduler: str) -> frozenset[str] | None:
    """The keys a config of ``scheduler`` may set, from SbatchMan's own dataclass.

    SbatchMan's ``schedulers/<scheduler>.py`` defines one dataclass of the config fields
    (``SlurmConfig`` for slurm). ``None`` when SbatchMan, or that scheduler, cannot be imported.
    """
    if not re.fullmatch(r"[a-z][a-z0-9_]*", scheduler):
        return None
    try:
        module = importlib.import_module(f"sbatchman.schedulers.{scheduler}")
    except Exception:  # not installed, or its own imports fail: the check is skipped
        return None
    for obj in vars(module).values():
        if (
            isinstance(obj, type)
            and dataclasses.is_dataclass(obj)
            and obj.__module__ == module.__name__
        ):
            names = {f.name for f in dataclasses.fields(obj)} - _LOADER_FIELDS
            if "scheduler" in names:
                return frozenset(names)
    return None


def _load(text: str) -> Any:
    from ruamel.yaml import YAMLError

    try:
        doc = _yaml().load(text)
    except (YAMLError, ValueError, RecursionError) as e:
        reason = getattr(e, "problem", None) or (str(e).strip().splitlines() or [""])[0]
        mark = getattr(e, "problem_mark", None)
        where = f" (line {mark.line + 1})" if mark is not None else ""
        raise InputError(
            f"The configs file is not valid YAML{': ' + reason if reason else ''}{where}."
        ) from e
    if doc is None:
        return _yaml().load("{}")
    if not isinstance(doc, Mapping):
        raise InputError("The configs file must be a mapping of cluster blocks.")
    return doc


def _cluster_blocks(doc: Mapping[Any, Any]) -> list[tuple[str, Any]]:
    """The cluster blocks of a configs file: top-level mappings other than ``variables``."""
    return [
        (key, block)
        for key, block in doc.items()
        if isinstance(key, str)
        and key != "variables"
        and isinstance(block, Mapping)
        and ("configs" in block or "scheduler" in block or "default_conf" in block)
    ]


def _default_conf(block: Mapping[Any, Any]) -> Mapping[Any, Any]:
    found = block.get("default_conf", block.get("default_config"))
    return found if isinstance(found, Mapping) else {}


def _show(value: Any) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, list):
        return "\n".join(_show(item) for item in value)
    return "" if value is None else str(value)


def _entry(index: int, item: Mapping[Any, Any]) -> ConfigEntry:
    locked: list[str] = []

    def scalar(key: str) -> str | None:
        value = item.get(key)
        if value is None:
            return None
        if isinstance(value, bool) or not isinstance(value, str | int | float):
            locked.append(key)
            return None
        text = str(value)
        if TOKEN.search(text):
            locked.append(key)
        return text

    def listing(key: str) -> list[str]:
        value = item.get(key)
        if value is None:
            return []
        if not isinstance(value, list) or not all(isinstance(v, str) for v in value):
            locked.append(key)
            return []
        out = [str(v) for v in value]
        if any(TOKEN.search(v) for v in out):
            locked.append(key)
        return out

    exclusive = item.get("exclusive")
    if exclusive is not None and not isinstance(exclusive, bool):
        locked.append("exclusive")
        exclusive = None
    name = item.get("name")
    return ConfigEntry(
        index=index,
        name=name if isinstance(name, str) else "",
        nodes=scalar("nodes"),
        gpus=scalar("gpus"),
        time=scalar("time"),
        exclusive=exclusive,
        modules=listing("modules"),
        env=listing("env"),
        partition=scalar("partition"),
        qos=scalar("qos"),
        locked=[k for k in MANAGED_FIELDS if k in locked],
        other_keys=[str(k) for k in item if str(k) not in MANAGED_FIELDS],
    )


def _variables_nodes(doc: Mapping[Any, Any]) -> list[int] | None:
    variables = doc.get("variables")
    values = variables.get("nodes") if isinstance(variables, Mapping) else None
    if isinstance(values, list) and all(
        isinstance(v, int) and not isinstance(v, bool) for v in values
    ):
        return [int(v) for v in values]
    return None


def _has_nodes_variable(doc: Mapping[Any, Any]) -> bool:
    variables = doc.get("variables")
    return isinstance(variables, Mapping) and "nodes" in variables


def _uses_nodes(entry: ConfigEntry) -> bool:
    return NODES_PLACEHOLDER in entry.name or NODES_PLACEHOLDER in (entry.nodes or "")


def read_configs(umbrella: Umbrella) -> ConfigsState:
    """The configs template as the Configs tab shows it, with what is wrong in it.

    A template that is not there reads as ``exists=False``; one that is not YAML as
    ``error`` set. Problems (an unknown key, a ``{nodes}`` name without ``variables.nodes``,
    a repeated name) never stop the file from being listed.
    """
    template, root = umbrella.template, umbrella.root
    if template is None or root is None:
        return ConfigsState(exists=False, path="")
    rel = str(template.relative_to(root))
    try:
        data = template.read_bytes()
    except FileNotFoundError:
        return ConfigsState(exists=False, path=rel)
    except OSError as e:
        return ConfigsState(exists=True, path=rel, error=f"Could not read {rel}: {e}")
    revision = hashlib.sha256(data).hexdigest()
    if len(data) > MAX_BYTES:
        return ConfigsState(exists=True, path=rel, revision=revision, error=f"{rel} is too large.")
    try:
        doc = _load(data.decode("utf-8", errors="replace"))
    except InputError as e:
        return ConfigsState(exists=True, path=rel, revision=revision, error=e.message)

    clusters: list[ClusterConfig] = []
    problems: list[str] = []
    allowed: dict[str, list[str]] = {}
    unchecked = False
    has_nodes = _has_nodes_variable(doc)
    for name, block in _cluster_blocks(doc):
        scheduler = block.get("scheduler")
        scheduler = scheduler if isinstance(scheduler, str) else ""
        defaults = _default_conf(block)
        raw_items = block.get("configs")
        items = (
            [i for i in raw_items if isinstance(i, Mapping)] if isinstance(raw_items, list) else []
        )
        entries = [_entry(index, item) for index, item in enumerate(items)]
        clusters.append(
            ClusterConfig(
                name=name,
                scheduler=scheduler,
                defaults=[
                    DefaultValue(
                        key=str(key),
                        value=_show(value),
                        token=bool(TOKEN.search(_show(value))),
                    )
                    for key, value in defaults.items()
                ],
                configs=entries,
            )
        )
        keys = allowed_config_keys(scheduler) if scheduler else None
        if scheduler and keys is None:
            unchecked = True
        if keys is not None:
            allowed[scheduler] = sorted(keys)
        seen: set[str] = set()
        for entry, item in zip(entries, items, strict=True):
            label = (
                f"{name}: config `{entry.name}`"
                if entry.name
                else f"{name}: config #{entry.index + 1}"
            )
            if not entry.name:
                problems.append(f"{label} has no name.")
            elif entry.name in seen:
                problems.append(f"{label} appears twice in the block.")
            seen.add(entry.name)
            if _uses_nodes(entry) and not has_nodes:
                problems.append(f"{label} uses {{nodes}} but the file has no variables.nodes.")
            if keys is not None:
                problems.extend(
                    f"{label} sets `{key}`, which SbatchMan's {scheduler} scheduler does not know."
                    for key in item
                    if str(key) not in keys
                )
        if keys is not None:
            problems.extend(
                f"{name}: default_conf sets `{key}`, which SbatchMan's {scheduler} scheduler does not know."
                for key in defaults
                if str(key) not in keys
            )
    return ConfigsState(
        exists=True,
        path=rel,
        revision=revision,
        variables_nodes=_variables_nodes(doc),
        clusters=clusters,
        allowed_keys=allowed,
        notice=NOT_CHECKED_NOTICE if unchecked else "",
        problems=problems,
    )
