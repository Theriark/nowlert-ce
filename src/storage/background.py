"""A background loop that never dies (#747 Test Engineer r4 H-1)."""

from __future__ import annotations

import logging
import sqlite3
import threading

from typing import Callable


log = logging.getLogger("nowlert")

# The longest wait between attempts after repeated failures.
MAX_BACKOFF_SECONDS = 300


def keep_running(
    name: str,
    stop: threading.Event,
    interval: float,
    step: Callable[[], object],
    *,
    first_delay: float | None = None,
    max_backoff: float = MAX_BACKOFF_SECONDS,
) -> None:
    """Call step() every interval seconds until stop is set.

    An exception (such as "database is locked" while another process or a
    backup holds the database) is logged and the step is tried again later,
    waiting twice as long after each failure in a row, up to max_backoff;
    the loop itself never ends because of it. The message is logged only
    for database and file errors (cut short); for anything else only the
    exception's type, so a remote server's answer (which may echo a token)
    never reaches the log.
    """

    failures = 0
    delay = interval if first_delay is None else first_delay
    while not stop.wait(delay):
        try:
            step()
        except Exception as error:
            failures += 1
            delay = min(max_backoff, interval * 2 ** min(failures - 1, 16))
            detail = (
                f": {str(error)[:200]}"
                if isinstance(error, (sqlite3.Error, OSError))
                else ""
            )
            log.error(
                "%s failed (%s%s); trying again in %d s",
                name,
                type(error).__name__,
                detail,
                delay,
            )
        else:
            if failures:
                log.info("%s works again after %d failed attempts", name, failures)
            failures = 0
            delay = interval
