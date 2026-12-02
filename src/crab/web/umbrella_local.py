"""The umbrella clone on this machine: find it, list and read its jobs files, write new ones.

The SbatchMan line of the dashboard works on the laptop's clone of the umbrella repository
(ADR-048), never on a cluster. The clone keeps jobs files in ``<root>/benchmarks/<folder>/*.yaml``
and the SbatchMan configs file in ``<root>/configs/``. That file is the template itself: it loads
``<root>/.local/site.yaml`` with ``include_variables``, the untracked file where ``install.sh``
writes the account and the CRAB folder. SbatchMan ships the files to a cluster
(``sbatchman sync``) and launches them there; CRAB only writes them.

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
import difflib
import hashlib
import importlib
import json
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

# The jobs files' `configs:` value: the template itself, which loads `.local/site.yaml`.
CONFIGS_REF = "../../configs/clusters.yaml"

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
    ref = CONFIGS_REF if template.name == TEMPLATE_NAME else f"../../configs/{template.name}"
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
# the site placeholders is never edited here: install.sh writes their values into
# ``.local/site.yaml``, which the template loads with ``include_variables``.

# The SbatchMan variables install.sh writes into `.local/site.yaml`; their `{name}` placeholders
# in the template are filled when SbatchMan loads it.
SITE_VARIABLES = ("account", "crab_dir")
SITE_PLACEHOLDER = re.compile(r"\{(?:" + "|".join(re.escape(v) for v in SITE_VARIABLES) + r")\}")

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
    """One entry of a cluster's ``default_conf``, shown read-only.

    ``token`` says the value holds a site placeholder, so install.sh fills it.
    """

    key: str
    value: str
    token: bool


@dataclass(frozen=True)
class ConfigEntry:
    """One item of a cluster's ``configs:`` list, as the form shows it.

    ``index`` is its position in the list. ``locked`` names the managed fields whose value
    holds a site placeholder (or is not a plain value) and so cannot be edited; ``other_keys``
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
        if SITE_PLACEHOLDER.search(text):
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
        if any(SITE_PLACEHOLDER.search(v) for v in out):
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


def _config_items(block: Mapping[Any, Any]) -> list[tuple[int, Mapping[Any, Any]]]:
    """A block's configs as (position in the list, mapping); anything else in the list is skipped."""
    raw = block.get("configs")
    if not isinstance(raw, list):
        return []
    return [(i, item) for i, item in enumerate(raw) if isinstance(item, Mapping)]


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
        items = _config_items(block)
        entries = [_entry(index, item) for index, item in items]
        clusters.append(
            ClusterConfig(
                name=name,
                scheduler=scheduler,
                defaults=[
                    DefaultValue(
                        key=str(key),
                        value=_show(value),
                        token=bool(SITE_PLACEHOLDER.search(_show(value))),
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
        for entry, (_, item) in zip(entries, items, strict=True):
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


# --- the configs template: edit and extend -----------------------------------------------

_CONFIG_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.{}-]{0,119}$")
_COUNT = re.compile(r"^([0-9]{1,6}|\{[A-Za-z_][A-Za-z0-9_]*\})$")
# SbatchMan's `time`: [D-]HH:MM:SS.
_TIME = re.compile(r"^([0-9]{1,3}-)?[0-9]{1,3}:[0-9]{2}:[0-9]{2}$")
# A partition, QOS or site value: it also goes into a shell file, so no quotes, spaces or `$`.
_WORD = re.compile(r"^[A-Za-z0-9_.,:+-]{1,64}$")
# The cluster name is a YAML key and a file name (site/NAME.env): install.sh takes letters,
# digits and `_ . -`; a leading letter keeps YAML from reading the key as a number.
_CLUSTER_NAME = re.compile(r"^[A-Za-z][A-Za-z0-9_.-]{0,63}$")
_YAML_WORDS = frozenset({"variables", "true", "false", "yes", "no", "on", "off", "null", "y", "n"})
_MAX_NODE_COUNT = 100_000
_MAX_CONFIGS = 200


@dataclass(frozen=True)
class ConfigUpdate:
    """One config as the form sends it. ``index`` is its position when it was read, or None
    for a new config. A scalar left empty (None or ``""``) removes its key."""

    index: int | None
    name: str
    nodes: str | None = None
    gpus: str | None = None
    time: str | None = None
    exclusive: bool | None = None
    modules: list[str] = field(default_factory=list)
    env: list[str] = field(default_factory=list)
    partition: str | None = None
    qos: str | None = None


@dataclass(frozen=True)
class ClusterUpdate:
    """The complete list of a cluster block's configs: one that is left out is deleted."""

    name: str
    configs: list[ConfigUpdate]


@dataclass(frozen=True)
class ConfigsUpdate:
    # The ``revision`` of the state the form was filled from.
    revision: str
    # Replace ``variables.nodes``; None leaves it as it is.
    variables_nodes: list[int] | None
    clusters: list[ClusterUpdate]


def _template_path(umbrella: Umbrella) -> Path:
    """The template file, checked to sit inside ``<root>/configs`` (a symlink cannot lead out)."""
    if umbrella.template is None or umbrella.root is None:
        raise InputError(NOT_AN_UMBRELLA)
    if not _inside(umbrella.root / "configs", umbrella.template):
        raise InputError("The configs template points outside the umbrella's configs folder.")
    return umbrella.template


def _replace_file(path: Path, text: str) -> None:
    """Write ``text`` over ``path`` atomically, keeping the file's mode."""
    mode = path.stat().st_mode & 0o777 if path.exists() else 0o644
    fd, tmp_name = tempfile.mkstemp(prefix=".configs-", suffix=".tmp", dir=path.parent)
    tmp = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(text)
        os.chmod(tmp, mode)
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def _optional(value: str | None) -> str | None:
    text = (value or "").strip()
    return text or None


def _site_placeholder_in(values: list[str | None] | list[str]) -> str | None:
    for value in values:
        found = SITE_PLACEHOLDER.search(value or "")
        if found:
            return found.group(0)
    return None


def _normalized(update: ConfigUpdate) -> ConfigUpdate:
    return dataclasses.replace(
        update,
        name=update.name.strip(),
        nodes=_optional(update.nodes),
        gpus=_optional(update.gpus),
        time=_optional(update.time),
        partition=_optional(update.partition),
        qos=_optional(update.qos),
        modules=[m.strip() for m in update.modules],
        env=[e.strip() for e in update.env],
    )


def _check_values(where: str, update: ConfigUpdate, was: ConfigEntry | None) -> None:
    """Format checks of one normalized config; ``where`` names it in the message. A value the
    form did not change is not checked, so a hand-written one never blocks a save."""

    def changed(key: str) -> bool:
        return was is None or getattr(update, key) != getattr(was, key)

    if changed("name") and not _CONFIG_NAME.fullmatch(update.name):
        raise InputError(
            f"{where}: the `name` must be letters, digits and `_ . - {{ }}` (at most 120)."
        )
    for key in ("nodes", "gpus"):
        value = getattr(update, key)
        if changed(key) and value is not None and not _COUNT.fullmatch(value):
            raise InputError(f"{where}: `{key}` must be a number or a {{variable}}.")
    if changed("time") and update.time is not None and not _TIME.fullmatch(update.time):
        raise InputError(f"{where}: `time` must look like 01:30:00 or 1-12:00:00.")
    for key in ("partition", "qos"):
        value = getattr(update, key)
        if changed(key) and value is not None and not _WORD.fullmatch(value):
            raise InputError(f"{where}: `{key}` may only hold letters, digits and `_ . , : + -`.")
    for key in LIST_FIELDS:
        if not changed(key):
            continue
        for item in getattr(update, key):
            if not item or len(item) > 500 or "\n" in item or "\r" in item:
                raise InputError(f"{where}: every `{key}` entry must be one non-empty line.")


def _check_nodes_variable(values: list[int]) -> None:
    ok = (
        bool(values)
        and len(set(values)) == len(values)
        and all(
            isinstance(v, int) and not isinstance(v, bool) and 1 <= v <= _MAX_NODE_COUNT
            for v in values
        )
    )
    if not ok:
        raise InputError(
            f"The node counts must be a list of different whole numbers from 1 to {_MAX_NODE_COUNT}."
        )


def _validate_cluster(
    block: Mapping[Any, Any],
    name: str,
    configs: list[ConfigUpdate],
    *,
    nodes_variable: bool,
) -> list[ConfigUpdate]:
    """Check one cluster's update against the file; return the normalized configs."""
    if len(configs) > _MAX_CONFIGS:
        raise InputError(f"{name}: too many configs (at most {_MAX_CONFIGS}).")
    scheduler = block.get("scheduler")
    keys = allowed_config_keys(scheduler) if isinstance(scheduler, str) else None
    current = {i: _entry(i, item) for i, item in _config_items(block)}
    used: set[int] = set()
    names: set[str] = set()
    out: list[ConfigUpdate] = []
    for raw in configs:
        update = _normalized(raw)
        where = f"{name}: config `{update.name}`" if update.name else f"{name}: a config"
        if update.index is not None:
            if update.index not in current or update.index in used:
                raise InputError(f"{where}: the config index {update.index} is not in the file.")
            used.add(update.index)
        was = current.get(update.index) if update.index is not None else None
        # A site placeholder is filled by install.sh from .local/site.yaml: never typed here,
        # and never changed or dropped.
        for key in ("name", *SCALAR_FIELDS, *LIST_FIELDS):
            value = getattr(update, key)
            values = value if isinstance(value, list) else [value]
            if key in (was.locked if was else []):
                if value != getattr(was, key):
                    shown = getattr(was, key)
                    held = _site_placeholder_in(shown if isinstance(shown, list) else [shown])
                    raise InputError(
                        f"{where}: `{key}` holds {held or 'a site placeholder'}, and install.sh "
                        "writes it into .local/site.yaml; it cannot be changed here."
                    )
                continue
            placeholder = _site_placeholder_in(values)
            if placeholder:
                raise InputError(
                    f"{where}: `{key}` cannot contain {placeholder}; install.sh writes it into "
                    ".local/site.yaml, so a placeholder is only written by hand in the template."
                )
        _check_values(where, update, was)
        if update.name in names:
            raise InputError(f"{where} appears twice in the block.")
        names.add(update.name)
        if keys is not None:
            for key in MANAGED_FIELDS[1:]:
                value = getattr(update, key)
                changed = value != (getattr(was, key) if was else None)
                if value not in (None, []) and changed and key not in keys:
                    raise InputError(
                        f"{where}: SbatchMan's {scheduler} scheduler has no `{key}` key."
                    )
        if not nodes_variable and (
            NODES_PLACEHOLDER in update.name or NODES_PLACEHOLDER in (update.nodes or "")
        ):
            raise InputError(
                f"{where} uses {{nodes}}, which needs `variables.nodes` in the file. "
                "Give the node counts first."
            )
        out.append(update)
    return out


def _ruamel() -> tuple[Any, Any, Any]:
    from ruamel.yaml.comments import CommentedMap, CommentedSeq
    from ruamel.yaml.scalarstring import DoubleQuotedScalarString

    return CommentedMap, CommentedSeq, DoubleQuotedScalarString


class _Unsupported(Exception):
    """The file's layout is one the text edit cannot change without rewriting it."""


_DOUBLE = re.compile(r'"(?:[^"\\]|\\.)*"')
_SINGLE = re.compile(r"'(?:[^']|'')*'")
_PLAIN = re.compile(r"[^\s#'\"\[\]{},&*!|>%@`][^#]*?(?=\s+#|\s*$)")
_FLOW = re.compile(r"\[[^\]]*\]")
_BARE_NUMBER = re.compile(r"^(0|[1-9][0-9]*)$")
_ORDER = {key: i for i, key in enumerate(MANAGED_FIELDS)}


def _quote(text: str) -> str:
    """A YAML double-quoted scalar (JSON's escapes are YAML's)."""
    return json.dumps(text, ensure_ascii=False)


def _scalar_text(key: str, value: Any) -> str:
    if key == "exclusive":
        return "true" if value else "false"
    if key in ("nodes", "gpus") and _BARE_NUMBER.fullmatch(value):
        return str(value)
    return _quote(value)


class _Edits:
    """Line edits of one text, collected against the original line numbers and applied
    bottom-up, so a comment or a blank line that no edit names is never touched."""

    def __init__(self, lines: list[str]) -> None:
        self.lines = lines
        self._edits: list[tuple[int, int, int, list[str]]] = []

    def add(self, start: int, end: int, new: list[str], order: int = 0) -> None:
        """Replace ``lines[start:end]`` with ``new``. Inserts at one place go in ``order``."""
        self._edits.append((start, end, order, new))

    def apply(self) -> str:
        inserts: dict[int, list[tuple[int, list[str]]]] = {}
        spans: list[tuple[int, int, list[str]]] = []
        for start, end, order, new in self._edits:
            if start == end:
                inserts.setdefault(start, []).append((order, new))
            else:
                spans.append((start, end, new))
        for start, parts in inserts.items():
            merged = [line for _, new in sorted(parts, key=lambda p: p[0]) for line in new]
            spans.append((start, start, merged))
        for i, (a_start, a_end, _) in enumerate(spans):
            for b_start, b_end, _ in spans[i + 1 :]:
                if a_start < b_end and b_start < a_end:
                    raise _Unsupported("two edits touch the same lines")
        lines = list(self.lines)
        for start, end, new in sorted(spans, key=lambda s: (s[0], s[1]), reverse=True):
            lines[start:end] = new
        return "".join(lines)


def _is_flow(value: Any) -> bool:
    return bool(getattr(getattr(value, "fa", None), "flow_style", lambda: False)())


def _is_block(value: Any) -> bool:
    """A non-empty block mapping or list: the only values that span several lines here."""
    commented_map, commented_seq, _ = _ruamel()
    return (
        isinstance(value, commented_map | commented_seq) and len(value) > 0 and not _is_flow(value)
    )


def _end_line(container: Any, key: Any) -> int:
    """The last line (0-based) holding content of ``container[key]``. Comments and blank lines
    that follow belong to whatever comes next and are not part of it."""
    commented_map, _, _ = _ruamel()
    value = container[key]
    if _is_block(value):
        if isinstance(value, commented_map):
            return _end_line(value, list(value)[-1])
        return _end_line(value, len(value) - 1)
    if isinstance(container, commented_map):
        return int(container.lc.data[key][2])
    return int(container.lc.data[key][0])


def _replace_value(
    edits: _Edits, lines: list[str], line_no: int, col: int, text: str, patterns: tuple[Any, ...]
) -> None:
    """Replace the scalar (or flow list) that starts at ``col`` of a line, keeping the rest of
    the line, an inline comment included."""
    line = lines[line_no]
    for pattern in patterns:
        found = pattern.match(line, col)
        if found:
            edits.add(line_no, line_no + 1, [line[: found.start()] + text + line[found.end() :]])
            return
    raise _Unsupported(f"line {line_no + 1} has a value in a layout the editor does not change")


_SCALAR_PATTERNS = (_DOUBLE, _SINGLE, _PLAIN)


def _edit_list(
    edits: _Edits,
    lines: list[str],
    container: Any,
    key: str,
    old: list[str],
    new: list[str],
    fmt: Any,
) -> None:
    """Change a non-empty list value in place: unchanged entries and the comments between
    them stay; only the entries that differ are rewritten, removed or added."""
    _, commented_seq, _ = _ruamel()
    seq: Any = container[key]
    if _is_flow(seq):
        line_no, col = container.lc.data[key][2], container.lc.data[key][3]
        text = "[" + ", ".join(fmt(t) for t in new) + "]"
        _replace_value(edits, lines, line_no, col, text, (_FLOW,))
        return
    if not isinstance(seq, commented_seq) or not seq:
        raise _Unsupported(f"`{key}` is not a plain list")
    dash = seq.lc.data[0][1] - 2

    def line_of(i: int) -> int:
        return int(seq.lc.data[i][0])

    for tag, i1, i2, j1, j2 in difflib.SequenceMatcher(
        None, old, new, autojunk=False
    ).get_opcodes():
        if tag == "equal":
            continue
        common = min(i2 - i1, j2 - j1) if tag == "replace" else 0
        for k in range(common):
            line_no, col = seq.lc.data[i1 + k]
            _replace_value(edits, lines, line_no, col, fmt(new[j1 + k]), _SCALAR_PATTERNS)
        for i in range(i1 + common, i2):
            edits.add(line_of(i), line_of(i) + 1, [])
        extra = new[j1 + common : j2]
        if extra:
            anchor = i1 + common - 1
            position = line_of(anchor) + 1 if anchor >= 0 else line_of(0)
            edits.add(position, position, [f"{' ' * dash}- {fmt(t)}\n" for t in extra])


def _key_lines(key: str, value: Any, pad: str) -> list[str]:
    if key in LIST_FIELDS:
        return [f"{pad}{key}:\n", *(f"{pad}  - {_quote(t)}\n" for t in value)]
    return [f"{pad}{key}: {_scalar_text(key, value)}\n"]


def _edit_config(
    edits: _Edits, lines: list[str], item: Any, update: ConfigUpdate, was: ConfigEntry
) -> None:
    """Write the changed, unlocked fields of one existing config as line edits."""
    pad = " " * int(item.lc.col)
    first_line = int(item.lc.line)

    def emptied(key: str) -> bool:
        new = getattr(update, key)
        return key in item and key not in was.locked and (new is None or new == [])

    removed = {
        key for key in MANAGED_FIELDS if emptied(key) and getattr(was, key) != getattr(update, key)
    }
    for key in MANAGED_FIELDS:
        if key in was.locked:
            continue
        new, old = getattr(update, key), getattr(was, key)
        if new == old:
            continue
        if key in item and item[key] is None:
            raise _Unsupported(f"`{key}` is set to an empty value")
        if key in removed:
            start = int(item.lc.data[key][0])
            if start == first_line:
                raise _Unsupported(f"`{key}` shares its line with the list dash")
            edits.add(start, _end_line(item, key) + 1, [])
        elif key in item and key in LIST_FIELDS:
            _edit_list(edits, lines, item, key, old, new, _quote)
        elif key in item:
            line_no, col = item.lc.data[key][2], item.lc.data[key][3]
            _replace_value(edits, lines, line_no, col, _scalar_text(key, new), _SCALAR_PATTERNS)
        elif new is not None and new != []:
            anchor = None
            for existing in item:
                if (
                    str(existing) in _ORDER
                    and _ORDER[str(existing)] < _ORDER[key]
                    and str(existing) not in removed
                ):
                    anchor = existing
            if anchor is None:
                raise _Unsupported("the config has no `name` to place a new key after")
            position = _end_line(item, anchor) + 1
            edits.add(position, position, _key_lines(key, new, pad), order=1 + _ORDER[key])


def _delete_config(edits: _Edits, lines: list[str], seq: Any, index: int) -> None:
    """Remove one config. The comment lines right above it (its heading) and one blank line
    above those go with it; every other comment stays."""
    start = int(seq.lc.data[index][0])
    while start > 0 and lines[start - 1].lstrip().startswith("#"):
        start -= 1
    if start > 0 and not lines[start - 1].strip():
        start -= 1
    edits.add(start, _end_line(seq, index) + 1, [])


def _append_configs(edits: _Edits, lines: list[str], block: Any, new: list[ConfigUpdate]) -> None:
    _, commented_seq, _ = _ruamel()
    seq: Any = block.get("configs")
    if not isinstance(seq, commented_seq):
        raise _Unsupported("the cluster block has no `configs` list")
    if len(seq) == 0:
        key_line, key_col = block.lc.data["configs"][0], block.lc.data["configs"][1]
        bare = re.sub(r"\s*\[\s*\]", "", lines[key_line], count=1)
        if bare == lines[key_line]:
            raise _Unsupported("`configs` is not an empty list")
        edits.add(key_line, key_line + 1, [bare])
        position, dash, blank = key_line + 1, int(key_col) + 2, False
    elif _is_flow(seq):
        raise _Unsupported("`configs` is written as a one-line list")
    else:
        position = _end_line(seq, len(seq) - 1) + 1
        dash, blank = int(seq.lc.data[len(seq) - 1][1]) - 2, True
    out: list[str] = []
    for update in new:
        if blank:
            out.append("\n")
        blank = True
        pad = " " * dash
        out.append(f"{pad}- name: {_quote(update.name)}\n")
        for key in MANAGED_FIELDS[1:]:
            value = getattr(update, key)
            if value is not None and value != []:
                out.extend(_key_lines(key, value, pad + "  "))
    edits.add(position, position, out, order=0)


def _edit_variables(edits: _Edits, lines: list[str], doc: Any, values: list[int]) -> None:
    commented_map, _, _ = _ruamel()
    variables = doc.get("variables")
    text = "[" + ", ".join(str(v) for v in values) + "]"
    if isinstance(variables, commented_map) and "nodes" in variables:
        old = [str(v) for v in variables["nodes"]] if isinstance(variables["nodes"], list) else None
        if old is None:
            raise _Unsupported("`variables.nodes` is not a list")
        _edit_list(edits, lines, variables, "nodes", old, [str(v) for v in values], str)
    elif isinstance(variables, commented_map) and variables:
        key = list(variables)[-1]
        position = _end_line(variables, key) + 1
        pad = " " * int(variables.lc.data[list(variables)[0]][1])
        edits.add(position, position, [f"{pad}nodes: {text}\n"])
    elif variables is None:
        first = next(iter(doc), None)
        position = int(doc.lc.data[first][0]) if first is not None else len(lines)
        edits.add(position, position, ["variables:\n", f"  nodes: {text}\n", "\n"])
    else:
        raise _Unsupported("`variables` is not a mapping")


def _managed(entry: ConfigEntry) -> tuple[Any, ...]:
    return (
        entry.name,
        entry.nodes,
        entry.exclusive,
        entry.gpus,
        entry.time,
        tuple(entry.modules),
        tuple(entry.env),
        entry.partition,
        entry.qos,
    )


def _as_managed(update: ConfigUpdate) -> tuple[Any, ...]:
    return (
        update.name,
        update.nodes,
        update.exclusive,
        update.gpus,
        update.time,
        tuple(update.modules),
        tuple(update.env),
        update.partition,
        update.qos,
    )


def _cluster_entries(doc: Mapping[Any, Any]) -> dict[str, list[tuple[Any, ...]]]:
    return {
        name: [_managed(_entry(i, item)) for i, item in _config_items(block)]
        for name, block in _cluster_blocks(doc)
    }


def _verify(
    result: str,
    before: Mapping[Any, Any],
    updates: list[tuple[str, list[ConfigUpdate]]],
    variables_nodes: list[int] | None,
) -> None:
    """Read the edited text back: it must hold exactly the configs the form asked for, and
    every other cluster and the node counts as they were. Otherwise nothing is written."""
    after = _load(result)
    expected = _cluster_entries(before)
    for name, configs in updates:
        kept = sorted((u for u in configs if u.index is not None), key=lambda u: u.index or 0)
        new = [u for u in configs if u.index is None]
        expected[name] = [_as_managed(u) for u in [*kept, *new]]
    nodes = variables_nodes if variables_nodes is not None else _variables_nodes(before)
    if _cluster_entries(after) != expected or _variables_nodes(after) != nodes:
        raise InputError(
            "That edit would not come out as intended, so nothing was written. "
            "Edit the configs template by hand."
        )


def update_configs(umbrella: Umbrella, update: ConfigsUpdate) -> None:
    """Apply the form to the template: managed fields only, every other line kept as it is.

    The edit is made on the file's lines (ruamel.yaml's round trip finds where each value
    sits), so comments, blank lines, order and quoting stay byte for byte except on the lines
    that change. Nothing is written unless every check passes and the edited text reads back
    as the form asked. A save that changes nothing leaves the file alone.

    Raises:
        InputError: a value is not valid, a site placeholder would change, a cluster is not in the
            file, or the file's layout cannot be edited safely.
        ConflictError: the file changed since ``update.revision`` was read.
        NotFoundError: the template is not there.
    """
    template = _template_path(umbrella)
    try:
        data = template.read_bytes()
    except FileNotFoundError as e:
        raise NotFoundError("The configs template is not in the umbrella.") from e
    except OSError as e:
        raise InputError("Could not read the configs template.", detail=str(e)) from e
    if hashlib.sha256(data).hexdigest() != update.revision:
        raise ConflictError(
            "The configs file changed on disk since this page loaded it. Reload the tab, then "
            "make the edit again."
        )
    text = data.decode("utf-8", errors="replace")
    if "\r" in text:
        raise InputError("The configs file uses Windows line endings; convert it to Unix first.")
    doc = _load(text)
    if update.variables_nodes is not None:
        _check_nodes_variable(update.variables_nodes)
    blocks = dict(_cluster_blocks(doc))
    nodes_variable = update.variables_nodes is not None or _has_nodes_variable(doc)
    checked: list[tuple[str, Any, list[ConfigUpdate]]] = []
    for cluster in update.clusters:
        block = blocks.get(cluster.name)
        if block is None or any(c[0] == cluster.name for c in checked):
            raise InputError(
                f"There is no cluster block `{cluster.name}` in the configs file. "
                "Add the cluster first."
            )
        raw = block.get("configs")
        if raw is not None and not isinstance(raw, list):
            raise InputError(f"{cluster.name}: `configs` is not a list.")
        configs = _validate_cluster(
            block, cluster.name, cluster.configs, nodes_variable=nodes_variable
        )
        checked.append((cluster.name, block, configs))

    lines = text.splitlines(keepends=True)
    if lines and not lines[-1].endswith("\n"):
        lines[-1] += "\n"
    edits = _Edits(lines)
    try:
        if update.variables_nodes is not None and update.variables_nodes != _variables_nodes(doc):
            _edit_variables(edits, lines, doc, update.variables_nodes)
        for _, block, configs in checked:
            seq = block.get("configs")
            was = {i: _entry(i, item) for i, item in _config_items(block)}
            kept = {u.index for u in configs if u.index is not None}
            for u in configs:
                if u.index is not None:
                    _edit_config(edits, lines, seq[u.index], u, was[u.index])
            for index in sorted(i for i in was if i not in kept):
                _delete_config(edits, lines, seq, index)
            new = [u for u in configs if u.index is None]
            if new:
                _append_configs(edits, lines, block, new)
        result = edits.apply()
    except _Unsupported as e:
        raise InputError(
            f"This edit cannot be made safely: {e}. Edit the configs template by hand."
        ) from e
    if result == text:
        return
    _verify(result, doc, [(name, configs) for name, _, configs in checked], update.variables_nodes)
    _replace_file(template, result)


# --- a new cluster block -----------------------------------------------------------------

_SITE_ENV = """\
# Site settings for {name}, as shell variable assignments.
# Copy the account into an untracked site/local.env; never commit the real account here.
#
# The cluster's partition and quality of service are literals in the `{name}:` block of
# configs/clusters.yaml, not here.

# Slurm account to charge (placeholder; set the real one in site/local.env).
SLURM_ACCOUNT="<YOUR_ACCOUNT>"
"""

# A new cluster's block. The account and the CRAB folder are site placeholders, filled from
# .local/site.yaml; the partition and the QoS are literal. `configs` starts empty.
_CLUSTER_SKELETON = """\
{name}:
  scheduler: slurm

  default_conf:
    account: "{{account}}"
    partition: "{partition}"
    qos: "{qos}"
    time: "00:30:00"
    env:
      - "PATH={{crab_dir}}/.venv/bin:$PATH"
      - "CRAB_ROOT={{crab_dir}}"
      - "CRAB_SYSTEM={name}"
      - "CRAB_PATH_WRAPPERS={{crab_dir}}/wrappers"

  configs: []
"""


def add_cluster(umbrella: Umbrella, name: str, partition: str, qos: str) -> str:
    """Append a cluster block to the template and create ``site/<name>.env``.

    Returns the site file's path relative to the umbrella. The template is created when it
    is missing. Nothing is overwritten: an existing block of that name or an existing site
    file is a ``ConflictError`` and neither file changes.

    Raises:
        InputError: the name, partition or QOS is not valid, or a path leaves the clone.
        ConflictError: the block or the site file already exists.
    """
    template = _template_path(umbrella)
    root = umbrella.root
    assert root is not None
    name = name.strip()
    if not _CLUSTER_NAME.fullmatch(name) or name.lower() in _YAML_WORDS:
        raise InputError(
            "The cluster name must start with a letter and hold only letters, digits and "
            "`_ . -` (at most 64); it cannot be a YAML word such as `yes` or `null`."
        )
    partition, qos = partition.strip(), qos.strip()
    if not _WORD.fullmatch(partition):
        raise InputError(
            "Give the partition: letters, digits and `_ . , : + -` only. It goes into "
            f"the `{name}` block."
        )
    if not _WORD.fullmatch(qos):
        raise InputError(
            f"Give the QOS: letters, digits and `_ . , : + -` only. It goes into the `{name}` block."
        )
    try:
        text = template.read_text(encoding="utf-8")
    except FileNotFoundError:
        text = ""
    except (OSError, UnicodeDecodeError) as e:
        raise InputError("Could not read the configs template.", detail=str(e)) from e
    if text.strip() and name in _load(text):
        raise ConflictError(f"The configs file already has a block or key `{name}`.")
    site = root / "site"
    target = site / f"{name}.env"
    if not _inside(root, site):
        raise InputError("The umbrella's site folder points outside the clone.")
    if target.exists() or target.is_symlink():
        raise ConflictError(
            f"site/{name}.env already exists, and it is not overwritten. Move it away or add "
            "the block to the template by hand."
        )
    block = _CLUSTER_SKELETON.format(name=name, partition=partition, qos=qos)
    new_text = f"{text.rstrip(chr(10))}\n\n{block}" if text.strip() else block
    _load(new_text)  # what is about to be written must read back
    site.mkdir(exist_ok=True)
    template.parent.mkdir(exist_ok=True)
    with target.open("x", encoding="utf-8") as handle:
        handle.write(_SITE_ENV.format(name=name))
    try:
        _replace_file(template, new_text)
    except BaseException:
        target.unlink(missing_ok=True)
        raise
    return f"site/{name}.env"
