"""Test Engineer O-8: under heavy host I/O, page loads answered 500
"database is locked" (users.count, sessions.authenticate, transaction).

SQLite runs in rollback-journal mode: a reader waits while a writer commits,
for at most the busy timeout. A commit whose fsyncs crawl under load can take
longer than the earlier 5 s. These tests hold the database with an outside
connection, as a slow commit does, to reproduce it."""

from __future__ import annotations

import sqlite3
import threading
import time

import pytest

from storage.database import DEFAULT_BUSY_TIMEOUT_SECONDS, Database
from test_platform_api import call, login, platform_api  # noqa: F401


def _hold_exclusive(path, seconds):
    """A writer that keeps the database locked, like a slow commit."""

    held = threading.Event()

    def run():
        connection = sqlite3.connect(path, timeout=1, isolation_level=None)
        try:
            connection.execute("BEGIN EXCLUSIVE")
            held.set()
            time.sleep(seconds)
            connection.execute("ROLLBACK")
        finally:
            connection.close()

    thread = threading.Thread(target=run)
    thread.start()
    assert held.wait(5)
    return thread


def test_a_reader_fails_with_database_is_locked_once_the_busy_timeout_runs_out(tmp_path):
    # The mechanism behind O-8, with a short timeout.
    database = Database(tmp_path / "nowlert.db", timeout_seconds=0.3)
    database.migrate()
    writer = _hold_exclusive(database.path, 1.5)
    try:
        with pytest.raises(sqlite3.OperationalError, match="database is locked"):
            with database.connect() as connection:
                connection.execute("SELECT COUNT(*) FROM users").fetchone()
    finally:
        writer.join()


def test_the_default_busy_timeout_outlasts_a_slow_commit():
    assert DEFAULT_BUSY_TIMEOUT_SECONDS >= 30


def test_a_page_load_waits_out_a_commit_longer_than_the_old_five_seconds(platform_api):  # noqa: F811
    headers = login(platform_api)
    path = platform_api["database"].path
    writer = _hold_exclusive(path, 6)
    try:
        started = time.monotonic()
        response = call(platform_api, "GET", "/api/v2/session", headers=headers)
        waited = time.monotonic() - started
    finally:
        writer.join()

    assert response.status == 200, response.payload
    assert waited >= 5, "it waited for the writer instead of failing"


def test_a_lock_that_outlasts_the_timeout_answers_503_not_500(platform_api):  # noqa: F811
    headers = login(platform_api)
    platform_api["database"].timeout_seconds = 0.3
    writer = _hold_exclusive(platform_api["database"].path, 1.5)
    try:
        response = call(platform_api, "GET", "/api/v2/session", headers=headers)
    finally:
        writer.join()

    assert response.status == 503, response.payload
    assert response.payload["code"] == "database_busy"
    assert response.payload["error"] == "Nowlert is busy right now. Try again in a moment."
    assert ("Retry-After", "5") in response.headers


def test_only_a_wait_that_ran_out_answers_503(platform_api):  # noqa: F811
    # #738 review note 1: SQLITE_LOCKED ("database table is locked") is a
    # conflict inside one connection; waiting does not clear it, so it stays
    # a 500 with a reference.
    from storage.database import is_database_busy

    api = platform_api["service"].platform
    assert is_database_busy(sqlite3.OperationalError("database is locked"))
    assert is_database_busy(sqlite3.OperationalError("database is busy"))
    assert not is_database_busy(sqlite3.OperationalError("database table is locked"))
    assert not is_database_busy(ValueError("database is locked"))

    busy = api._unexpected("/api/v2/session", sqlite3.OperationalError("database is locked"))
    assert busy.status == 503 and busy.payload["code"] == "database_busy"
    table = api._unexpected("/api/v2/session", sqlite3.OperationalError("database table is locked"))
    assert table.status == 500 and table.payload["code"] == "internal_error" and table.payload["reference"]
