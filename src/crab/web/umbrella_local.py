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

import os
import re
import tempfile
from dataclasses import dataclass, field
from pathlib import Path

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
