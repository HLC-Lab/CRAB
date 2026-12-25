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
from crab.web.errors import RemoteConnectionError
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
        # Disconnects so far per name, so a connect still opening can tell it was overtaken.
        self._disconnects: dict[str, int] = {}

    async def connect(self, profile: Profile, password: str | None = None) -> Transport:
        """Return a live transport for ``profile``, opening one if needed.

        Raises:
            RemoteConnectionError: the remote was disconnected (or edited) while it was opening.
        """
        disconnects = self._disconnects.get(profile.name, 0)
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
            if self._disconnects.get(profile.name, 0) != disconnects:
                # Keeping it would leave a connection to the host the user just edited away.
                await transport.close()
                raise RemoteConnectionError(
                    "This remote was changed or disconnected while it was connecting. "
                    "Connect again."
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
        self._disconnects[name] = self._disconnects.get(name, 0) + 1
        transport = self._conns.pop(name, None)
        if transport is not None:
            await transport.close()

    async def discard(self, name: str, transport: Transport) -> None:
        """Disconnect ``name`` only while ``transport`` is still its connection.

        For a caller whose own connection failed: by then the remote may have been disconnected
        and connected again, and that newer connection must stay.
        """
        if self._conns.get(name) is transport:
            await self.disconnect(name)

    async def close_all(self) -> None:
        for transport in list(self._conns.values()):
            await transport.close()
        self._conns.clear()
