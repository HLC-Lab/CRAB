"""``/api/umbrella`` — the local umbrella clone: what it holds, and its jobs files.

The SbatchMan line works on the laptop's clone, never on a cluster (ADR-048). Composing the
jobs file is the frontend's job (``lib/sbatchman.ts``); this module treats it as opaque text
after a shape check. Syncing to a cluster and launching are SbatchMan's own job (ADR-026): the
dashboard only writes the file.
"""

from __future__ import annotations

import asyncio
import dataclasses
from typing import Any

import yaml  # type: ignore[import-untyped]
from fastapi import APIRouter
from pydantic import BaseModel

from crab.web import umbrella_local as local
from crab.web import umbrella_sync as sync
from crab.web.errors import InputError

router = APIRouter(prefix="/api/umbrella", tags=["umbrella"])


def _check_jobs_yaml(text: str) -> None:
    """Refuse text that is not a SbatchMan jobs file before anything is written.
    Only the shape is checked (a mapping with a `jobs` key); SbatchMan validates the rest."""
    try:
        doc: Any = yaml.safe_load(text)
    except RecursionError as e:
        raise InputError("The jobs file is not valid YAML: it is nested too deeply.") from e
    except (yaml.YAMLError, ValueError) as e:
        # YAMLError is the parser's own; ValueError comes from a value the loader cannot
        # build, such as the date 2001-13-45.
        text_lines = str(e).strip().splitlines()
        problem = getattr(e, "problem", None) or (text_lines[0] if text_lines else "")
        mark = getattr(e, "problem_mark", None)
        where = f" (line {mark.line + 1})" if mark is not None else ""
        reason = f": {problem}{where}" if problem else ""
        raise InputError(f"The jobs file is not valid YAML{reason}.") from e
    if not isinstance(doc, dict) or "jobs" not in doc:
        raise InputError("The jobs file has no `jobs` section.")


class ClusterConfigs(BaseModel):
    """One cluster block of the configs template and the config names it defines."""

    name: str
    configs: list[str]


class UmbrellaInfo(BaseModel):
    """What the editor needs to know about the clone. Without an umbrella only ``ok`` and
    ``reason`` carry anything."""

    ok: bool
    reason: str = ""
    root: str = ""
    # The configs template, relative to the root (`configs/clusters.yaml`).
    template: str = ""
    # The value a new jobs file gives its `configs:` key.
    configs_ref: str = ""
    benchmarks: list[str] = []
    clusters: list[ClusterConfigs] = []
    # Every cluster's config names, in file order, without repeats.
    configs_names: list[str] = []


@router.get("", response_model=UmbrellaInfo)
async def info() -> UmbrellaInfo:
    """The umbrella clone this server runs in, its benchmark folders and config names. A
    folder that is not an umbrella answers ``ok: false`` with the reason, never an error."""
    found = await asyncio.to_thread(local.find_umbrella)
    if not found.ok or found.root is None or found.template is None:
        return UmbrellaInfo(ok=False, reason=found.reason)
    text = await asyncio.to_thread(local.read_template, found)
    clusters = local.clusters_of(text)
    names: list[str] = []
    for cluster in clusters:
        names.extend(n for n in cluster.configs if n not in names)
    return UmbrellaInfo(
        ok=True,
        root=str(found.root),
        template=str(found.template.relative_to(found.root)),
        configs_ref=found.configs_ref,
        benchmarks=await asyncio.to_thread(local.benchmark_folders, found.root),
        clusters=[ClusterConfigs(name=c.name, configs=c.configs) for c in clusters],
        configs_names=names,
    )


class JobsFileEntry(BaseModel):
    folder: str
    file: str
    size: int


@router.get("/jobs-files", response_model=list[JobsFileEntry])
async def list_jobs_files() -> list[JobsFileEntry]:
    """The clone's `benchmarks/<folder>/*.yaml` files."""
    found = local.require_umbrella()
    assert found.root is not None
    files = await asyncio.to_thread(local.list_jobs_files, found.root)
    return [JobsFileEntry(folder=f.folder, file=f.file, size=f.size) for f in files]


class JobsFileText(BaseModel):
    folder: str
    file: str
    text: str


@router.get("/jobs-files/{folder}/{file}", response_model=JobsFileText)
async def read_jobs_file(folder: str, file: str) -> JobsFileText:
    """One jobs file's text, as it is on disk."""
    found = local.require_umbrella()
    assert found.root is not None
    text = await asyncio.to_thread(local.read_jobs_file, found.root, folder, file)
    return JobsFileText(folder=folder, file=file, text=text)


class JobsFileWrite(BaseModel):
    folder: str
    name: str = "jobs"
    yaml: str
    # Replace a file of the same name that is already in the folder.
    overwrite: bool = False


class JobsFileWritten(BaseModel):
    # Absolute path on this machine, and the same path relative to the umbrella root.
    path: str
    relative_path: str
    folder: str
    file: str
    # The benchmark folder did not exist and this write created it.
    new_folder: bool = False


@router.post("/jobs-files", response_model=JobsFileWritten)
async def write_jobs_file(body: JobsFileWrite) -> JobsFileWritten:
    """Write the jobs file into `benchmarks/<folder>/`. An existing file answers 409 unless
    ``overwrite`` is set."""
    _check_jobs_yaml(body.yaml)
    found = local.require_umbrella()
    assert found.root is not None
    written = await asyncio.to_thread(
        local.write_jobs_file,
        found.root,
        body.folder,
        body.name,
        body.yaml,
        overwrite=body.overwrite,
    )
    return JobsFileWritten(
        path=str(written.path),
        relative_path=str(written.path.relative_to(found.root)),
        folder=written.folder,
        file=written.file,
        new_folder=written.new_folder,
    )


class DefaultValueModel(BaseModel):
    key: str
    value: str
    # The value holds a site placeholder (`{account}`, `{crab_dir}`), so install.sh fills it.
    token: bool


class ConfigEntryModel(BaseModel):
    """One config of a cluster block. ``locked`` names the fields that hold a site placeholder."""

    index: int
    name: str
    nodes: str | None = None
    gpus: str | None = None
    time: str | None = None
    exclusive: bool | None = None
    modules: list[str] = []
    env: list[str] = []
    partition: str | None = None
    qos: str | None = None
    locked: list[str] = []
    other_keys: list[str] = []


class ClusterConfigModel(BaseModel):
    name: str
    scheduler: str = ""
    defaults: list[DefaultValueModel] = []
    configs: list[ConfigEntryModel] = []


class ConfigsInfo(BaseModel):
    """The umbrella's configs template as the Configs tab shows it."""

    exists: bool
    path: str
    # Identifies the file text this was read from; a save must send it back.
    revision: str = ""
    variables_nodes: list[int] | None = None
    clusters: list[ClusterConfigModel] = []
    # The keys SbatchMan accepts per scheduler; empty when SbatchMan cannot be imported.
    allowed_keys: dict[str, list[str]] = {}
    notice: str = ""
    problems: list[str] = []
    error: str = ""


def _configs_info(state: local.ConfigsState) -> ConfigsInfo:
    return ConfigsInfo.model_validate(dataclasses.asdict(state))


@router.get("/configs", response_model=ConfigsInfo)
async def read_configs() -> ConfigsInfo:
    """The configs template: its cluster blocks, each config's form fields, and what is wrong."""
    found = local.require_umbrella()
    return _configs_info(await asyncio.to_thread(local.read_configs, found))


class ConfigUpdateModel(BaseModel):
    """One config as the form sends it. ``index`` is its position when the tab loaded it, or
    null for a new config. A field left empty removes its key."""

    index: int | None = None
    name: str
    nodes: str | None = None
    gpus: str | None = None
    time: str | None = None
    exclusive: bool | None = None
    modules: list[str] = []
    env: list[str] = []
    partition: str | None = None
    qos: str | None = None


class ClusterUpdateModel(BaseModel):
    name: str
    # The complete list: a config that is not here is deleted from the block.
    configs: list[ConfigUpdateModel]


class ConfigsUpdateBody(BaseModel):
    # The `revision` of the state the form was filled from; a changed file answers 409.
    revision: str
    # Replace `variables.nodes`; null leaves it as it is.
    variables_nodes: list[int] | None = None
    clusters: list[ClusterUpdateModel] = []


@router.put("/configs", response_model=ConfigsInfo)
async def update_configs(body: ConfigsUpdateBody) -> ConfigsInfo:
    """Save the Configs form into the template: managed fields only, comments kept, site
    placeholders never changed. Answers the fresh state."""
    found = local.require_umbrella()
    update = local.ConfigsUpdate(
        revision=body.revision,
        variables_nodes=body.variables_nodes,
        clusters=[
            local.ClusterUpdate(
                name=c.name,
                configs=[local.ConfigUpdate(**cfg.model_dump()) for cfg in c.configs],
            )
            for c in body.clusters
        ],
    )
    await asyncio.to_thread(local.update_configs, found, update)
    return _configs_info(await asyncio.to_thread(local.read_configs, found))


class ClusterAdd(BaseModel):
    name: str
    # Written to `site/<name>.env`, which install.sh reads.
    partition: str
    qos: str


class ClusterAdded(BaseModel):
    # The new site file, relative to the umbrella root.
    site_env: str
    configs: ConfigsInfo


@router.post("/configs/clusters", response_model=ClusterAdded)
async def add_cluster(body: ClusterAdd) -> ClusterAdded:
    """Append a cluster block (the skeleton, no configs yet) and create `site/<name>.env`.
    An existing block or site file answers 409 and nothing is written."""
    found = local.require_umbrella()
    site_env = await asyncio.to_thread(
        local.add_cluster, found, body.name, body.partition, body.qos
    )
    state = await asyncio.to_thread(local.read_configs, found)
    return ClusterAdded(site_env=site_env, configs=_configs_info(state))


class SyncBlockInfo(BaseModel):
    """One sync block that pushes this umbrella to a cluster."""

    cluster: str
    alias: str
    remote: str


class SyncStatus(BaseModel):
    """Whether ``sbatchman sync`` can run for this umbrella. ``reason`` says why not."""

    ready: bool
    reason: str = ""
    # SbatchMan's remotes-config.toml, where the sync blocks are.
    config_file: str = ""
    blocks: list[SyncBlockInfo] = []
    # A sync is running right now.
    running: bool = False


class SyncBlockResult(BaseModel):
    alias: str
    cluster: str
    ok: bool
    # `rsync exit 255`, the error text, or `no result line`; empty when the block worked.
    detail: str = ""


class SyncResult(BaseModel):
    """What one ``sbatchman sync`` run did. ``ok`` comes from the result lines it printed: the
    command exits 0 even when a block fails. ``exit_code`` is null when the run timed out."""

    ok: bool
    message: str
    blocks: list[SyncBlockResult]
    exit_code: int | None = None
    # The last 200 lines of the combined output.
    output_tail: list[str]
    seconds: float


@router.get("/sync", response_model=SyncStatus)
async def get_sync() -> SyncStatus:
    """Which sync blocks push this umbrella, or why a sync cannot run."""
    found = local.require_umbrella()
    assert found.root is not None
    state = await asyncio.to_thread(sync.current_status, found.root)
    return SyncStatus(
        ready=state.ready,
        reason=state.reason,
        config_file=state.config_file,
        blocks=[
            SyncBlockInfo(cluster=b.cluster, alias=b.alias, remote=b.remote) for b in state.blocks
        ],
        running=sync.is_running(),
    )


@router.post("/sync", response_model=SyncResult)
async def post_sync() -> SyncResult:
    """Run `sbatchman sync` in the umbrella root (non-interactive, five minutes at most, one
    at a time: 409 while another runs). A sync block that failed is reported in the body, not
    as an HTTP error."""
    found = local.require_umbrella()
    assert found.root is not None
    state = await asyncio.to_thread(sync.current_status, found.root)
    if not state.ready:
        if state.tool_missing:
            raise sync.SbatchmanMissingError(state.reason)
        raise InputError(state.reason)
    run = await sync.run_sync(found.root, state.blocks)
    return SyncResult(
        ok=run.ok,
        message=run.message,
        blocks=[SyncBlockResult(**dataclasses.asdict(b)) for b in run.blocks],
        exit_code=run.exit_code,
        output_tail=run.output_tail,
        seconds=run.seconds,
    )
