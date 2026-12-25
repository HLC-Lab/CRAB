"""Holding back a termination while results are written."""

import signal
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any


@contextmanager
def hold_sigterm() -> Iterator[None]:
    """Delay a SIGTERM that arrives inside the block until the block ends.

    The worker turns SIGTERM into an exception, which would leave a half-written file. Keep the
    block short: Slurm sends SIGKILL some seconds after SIGTERM (`KillWait`, 30 s by default).
    Only the main thread can change signal handlers, so in any other thread this does nothing.
    """
    previous = signal.getsignal(signal.SIGTERM)
    if threading.current_thread() is not threading.main_thread() or previous is None:
        yield
        return
    arrived = False

    def remember(signum: int, frame: Any) -> None:
        nonlocal arrived
        arrived = True

    signal.signal(signal.SIGTERM, remember)
    try:
        yield
    finally:
        signal.signal(signal.SIGTERM, previous)
        if arrived:
            signal.raise_signal(signal.SIGTERM)
