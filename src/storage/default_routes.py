"""Seed the shipped reusable route catalogue for newly initialized accounts."""

from __future__ import annotations

import json
import time
import uuid

from integrations.catalog import route_options
from storage.database import Database
from storage.routes import available_route_name


_SEED_NAMESPACE = "platform.default_routes"
_SEED_VERSION = 3
_ADDED_SOURCES = frozenset({"semaphore", "sonarr", "radarr", "metabase", "github_actions", "checkmk"})


def built_in_route_name(source: str, input_type: str) -> str | None:
    """The name Nowlert gives the built-in route for this source and input,
    or None when there is no such built-in route."""

    for option in route_options():
        if str(option["source"]) == str(source) and str(option["input_type"]) == str(input_type):
            integration = str(option["integration_name"])
            input_name = str(option["input_name"])
            return integration if integration == input_name else f"{integration} {input_name}"
    return None


def is_built_in_route(name: str, source: str, input_type: str, filters) -> bool:
    """Whether a route is one of the built-in routes every account starts
    with: its source and input have a built-in route, it has no filters,
    and it carries that route's name, possibly numbered ("Checkmk HTTP (2)")
    because route names are unique across accounts."""

    expected = built_in_route_name(source, input_type)
    if expected is None or filters:
        return False
    text = str(name or "").strip()
    if text.casefold() == expected.casefold():
        return True
    prefix = expected.casefold() + " ("
    return (
        text.casefold().startswith(prefix)
        and text.endswith(")")
        and text[len(prefix):-1].isdigit()
    )


def seed_default_routes(
    database: Database,
    owner_user_id: str,
    role: str,
    *,
    clock=time.time,
) -> int:
    """Create the built-in source/input routes once for an account.

    Default routes are definitions only. They are unassigned, enabled, and
    owned by the account so private destinations can select them safely.
    Wildcard fallbacks remain admin-only, matching normal route creation rules.
    Route names are unique across all accounts, so an account seeded after
    another one receives "Checkmk HTTP (2)" and so on; each account can still
    rename or edit its own copies.
    """

    owner_user_id = str(owner_user_id)
    normalized_role = str(role or "").casefold()
    now = int(clock())
    created = 0
    with database.transaction() as connection:
        marker = connection.execute(
            "SELECT value_json FROM settings_records "
            "WHERE namespace = ? AND setting_key = ?",
            (_SEED_NAMESPACE, owner_user_id),
        ).fetchone()
        version = 0
        if marker is not None:
            try:
                version = int(json.loads(str(marker["value_json"])).get("version", 0))
            except (TypeError, ValueError, json.JSONDecodeError):
                version = 0
            if version >= _SEED_VERSION:
                return 0

        existing = connection.execute(
            "SELECT COUNT(*) FROM routes WHERE owner_user_id = ?",
            (owner_user_id,),
        ).fetchone()[0]
        if not existing or version in {1, 2}:
            for option in route_options():
                if version == 1 and option["source"] not in _ADDED_SOURCES:
                    continue
                if version == 2 and option["source"] != "checkmk":
                    continue
                if connection.execute(
                    "SELECT 1 FROM routes WHERE owner_user_id = ? AND source = ? AND input_type = ?",
                    (owner_user_id, str(option["source"]), str(option["input_type"])),
                ).fetchone():
                    continue
                source = str(option["source"])
                if source == "*" and normalized_role != "admin":
                    continue
                integration = str(option["integration_name"])
                input_name = str(option["input_name"])
                name = integration if integration == input_name else f"{integration} {input_name}"
                display, normalized = available_route_name(connection, name)
                connection.execute(
                    """
                    INSERT INTO routes(
                        id, owner_user_id, name, name_normalized, source,
                        input_type, filters_json, priority, enabled,
                        created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, '{}', 50, 1, ?, ?)
                    """,
                    (
                        uuid.uuid4().hex,
                        owner_user_id,
                        display,
                        normalized,
                        source,
                        str(option["input_type"]),
                        now,
                        now,
                    ),
                )
                created += 1

        connection.execute(
            """
            INSERT INTO settings_records(namespace, setting_key, value_json, updated_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(namespace, setting_key) DO UPDATE SET
                value_json = excluded.value_json,
                updated_at = excluded.updated_at
            """,
            (
                _SEED_NAMESPACE,
                owner_user_id,
                json.dumps({"version": _SEED_VERSION, "created": created}),
                now,
            ),
        )
    return created


def seed_missing_default_routes(database: Database, *, clock=time.time) -> int:
    """Backfill accounts created by older builds without changing configured routes."""

    with database.connect() as connection:
        users = connection.execute(
            "SELECT id, role FROM users ORDER BY created_at, id"
        ).fetchall()
    return sum(
        seed_default_routes(
            database,
            str(user["id"]),
            str(user["role"]),
            clock=clock,
        )
        for user in users
    )
