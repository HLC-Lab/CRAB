"""Typed answers of ``/api/remotes/{name}/pulse`` and ``/api/remotes/{name}/forecast``.

The models mirror ``contract.gather_pulse`` (``crab fabric --pulse --json``) and
``contract.gather_forecast`` (``crab fabric --forecast --json``). The JSON key ``schema`` is the
contract schema number: the Python field is ``contract_schema`` because ``schema`` shadows a
pydantic model method. Responses are serialized by alias, so the key on the wire stays ``schema``.
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict, Field, field_validator

from crab.core.allocation.forecast import FORECAST_VERSION
from crab.core.allocation.pulse import PULSE_VERSION


class PulseCycle(BaseModel):
    """One scheduler cycle summary: the last and mean cycle time in microseconds, the queue length.

    `last_cycle_at` (ISO 8601 with the cluster's offset) is set for the backfill section only.
    Any value is null when `sdiag` did not print it.
    """

    last_cycle_us: int | None = None
    mean_cycle_us: int | None = None
    last_queue_length: int | None = None
    last_cycle_at: str | None = None


class Pulse(BaseModel):
    """Whole-machine job counters from `sdiag`; `since` is when the counters started (ISO 8601)."""

    running: int | None = None
    pending: int | None = None
    submitted: int | None = None
    started: int | None = None
    completed: int | None = None
    canceled: int | None = None
    failed: int | None = None
    since: str | None = None
    schedule: PulseCycle | None = None
    backfill: PulseCycle | None = None


class PulsePartition(BaseModel):
    """One partition's totals from `scontrol show partition`; `hosts` is its node list."""

    name: str
    state: str | None = None
    nodes: int | None = None
    cpus: int | None = None
    gpus: int | None = None
    max_time: str | None = None
    hosts: str | None = None


class PulseAnswer(BaseModel):
    """The machine's pulse: two independent parts, each null with a reason under `reasons`.

    `reasons` maps `pulse` or `partitions` to a one-line reason when that part is null. An
    `available: false` answer (a local preset has no scheduler) carries a `note`.
    """

    model_config = ConfigDict(populate_by_name=True)

    contract_schema: int = Field(alias="schema")
    pulse_version: int | None = None
    taken_at: str | None = None
    pulse: Pulse | None = None
    partitions: list[PulsePartition] | None = None
    reasons: dict[str, str] = Field(default_factory=dict)
    available: bool | None = None
    note: str | None = None

    @field_validator("pulse_version")
    @classmethod
    def _known_version(cls, value: int | None) -> int | None:
        """A pulse payload of another version is a contract error, not a guess."""
        if value is not None and value != PULSE_VERSION:
            raise ValueError(f"pulse_version {value} is not {PULSE_VERSION}")
        return value


class ForecastAnswer(BaseModel):
    """Where and when a job shape would start, or why Slurm refused it (`refused`).

    `shape` echoes the request (only the fields that were set). `start` is ISO 8601 with the
    cluster's offset; `nodes` are the host names Slurm would pick, `hostlist` the same compressed.
    After a refusal `start`, `hostlist`, `partition` and `processors` are null and `nodes` empty.
    """

    model_config = ConfigDict(populate_by_name=True)

    contract_schema: int = Field(alias="schema")
    forecast_version: int | None = None
    taken_at: str | None = None
    shape: dict[str, Any] = Field(default_factory=dict)
    start: str | None = None
    nodes: list[str] = Field(default_factory=list)
    hostlist: str | None = None
    partition: str | None = None
    processors: int | None = None
    refused: str | None = None
    available: bool | None = None
    note: str | None = None

    @field_validator("forecast_version")
    @classmethod
    def _known_version(cls, value: int | None) -> int | None:
        """A forecast payload of another version is a contract error, not a guess."""
        if value is not None and value != FORECAST_VERSION:
            raise ValueError(f"forecast_version {value} is not {FORECAST_VERSION}")
        return value
