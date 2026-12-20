"""Per-remote connection manager: one reused transport per cluster.

Connections are opened lazily and kept for the session (asyncssh multiplexes
channels, so one auth covers everything). A dropped connection is detected via
``Transport.alive`` and evicted, so the next call reconnects cleanly.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable

from crab.web.connections.transport import (
    LocalTransport,
    Transport,
    connect_ssh,
)
from crab.web.store.profiles import Profile

logger = logging.getLogger("crab.web")

# A connector opens a transport for an SSH profile. Injectable for tests.
Connector = Callable[[Profile, "str | None"], Awaitable[Transport]]


class ConnectionManager:
    def __init__(self, connector: Connector | None = None) -> None:
        self._connector: Connector = connector or connect_ssh
        self._conns: dict[str, Transport] = {}
        # One lock per profile name: a slow connect to one cluster must not delay another's.
        self._locks: dict[str, asyncio.Lock] = {}
        # The CRAB version each connected cluster reported at its last `crab info` check.
        self._crab_versions: dict[str, str] = {}
        # The fabric digest of each preset of a connected cluster, from the same check.
        self._fabric_digests: dict[str, dict[str, str]] = {}

    def set_crab_version(self, name: str, version: object) -> None:
        """Remember the CRAB version ``name`` reported (anything but a string forgets it)."""
        if isinstance(version, str) and version:
            self._crab_versions[name] = version
        else:
            self._crab_versions.pop(name, None)

    def set_fabric_digests(self, name: str, info: object) -> None:
        """Remember the `fabric_digest` each preset of ``name`` reported (none reported forgets them)."""
        digests: dict[str, str] = {}
        presets = info.get("presets") if isinstance(info, dict) else None
        for preset in presets if isinstance(presets, list) else []:
            if not isinstance(preset, dict):
                continue
            digest, preset_name = preset.get("fabric_digest"), preset.get("name")
            if isinstance(digest, str) and digest and isinstance(preset_name, str):
                digests[preset_name] = digest
        if digests:
            self._fabric_digests[name] = digests
        else:
            self._fabric_digests.pop(name, None)

    def fabric_digest(self, name: str, preset: str | None) -> str | None:
        """The digest of the preset parts that shape the fabric, as of the last check, or None."""
        return self._fabric_digests.get(name, {}).get(preset or "")

    def crab_version(self, name: str) -> str | None:
        """The CRAB version ``name`` reported at the last check, or None if it did not say."""
        return self._crab_versions.get(name)

    async def connect(self, profile: Profile, password: str | None = None) -> Transport:
        """Return a live transport for ``profile``, opening one if needed."""
        lock = self._locks.setdefault(profile.name, asyncio.Lock())
        async with lock:
            existing = self._conns.get(profile.name)
            if existing is not None and existing.alive:
                return existing
            if existing is not None:  # stale → drop before reconnecting
                self._conns.pop(profile.name, None)
                # Close it so the old asyncssh connection is not left running (and pinged by
                # keepalives) beside the replacement. Never let this mask the new connect.
                try:
                    await existing.close()
                except Exception:
                    logger.warning(
                        "Closing the stale connection to %s failed", profile.name, exc_info=True
                    )

            transport = (
                LocalTransport() if profile.is_local() else await self._connector(profile, password)
            )
            self._conns[profile.name] = transport
            return transport

    def get(self, name: str) -> Transport | None:
        """Return the live transport for ``name``, evicting it if it has dropped."""
        transport = self._conns.get(name)
        if transport is not None and not transport.alive:
            self._conns.pop(name, None)
            return None
        return transport

    def is_connected(self, name: str) -> bool:
        return self.get(name) is not None

    async def disconnect(self, name: str) -> None:
        self._crab_versions.pop(name, None)
        self._fabric_digests.pop(name, None)
        transport = self._conns.pop(name, None)
        if transport is not None:
            await transport.close()

    async def close_all(self) -> None:
        for transport in list(self._conns.values()):
            await transport.close()
        self._conns.clear()
        self._crab_versions.clear()
        self._fabric_digests.clear()
