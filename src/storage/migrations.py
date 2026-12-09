"""Ordered SQLite schema migrations for persistent v2 platform state."""

from __future__ import annotations


MIGRATIONS: tuple[tuple[int, str, tuple[str, ...]], ...] = (
    (
        1,
        "platform foundation",
        (
            """
            CREATE TABLE users (
                id TEXT PRIMARY KEY,
                username TEXT NOT NULL,
                username_normalized TEXT NOT NULL UNIQUE,
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL CHECK (role IN ('admin', 'user')),
                enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
                failed_login_count INTEGER NOT NULL DEFAULT 0
                    CHECK (failed_login_count >= 0),
                locked_until INTEGER,
                last_login_at INTEGER,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            )
            """,
            """
            CREATE TABLE sessions (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                token_hash TEXT NOT NULL UNIQUE,
                csrf_hash TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                last_seen_at INTEGER NOT NULL,
                expires_at INTEGER NOT NULL,
                idle_expires_at INTEGER NOT NULL,
                revoked_at INTEGER,
                CHECK (expires_at > created_at),
                CHECK (idle_expires_at > created_at)
            )
            """,
            "CREATE INDEX sessions_user_id ON sessions(user_id)",
            "CREATE INDEX sessions_expiry ON sessions(expires_at, idle_expires_at)",
            """
            CREATE TABLE api_tokens (
                id TEXT PRIMARY KEY,
                owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                name TEXT NOT NULL,
                name_normalized TEXT NOT NULL,
                token_hash TEXT NOT NULL UNIQUE,
                role TEXT NOT NULL CHECK (role IN ('admin', 'application')),
                source_scopes TEXT NOT NULL DEFAULT '[]',
                rate_limit_per_minute INTEGER NOT NULL DEFAULT 60
                    CHECK (rate_limit_per_minute BETWEEN 1 AND 10000),
                created_at INTEGER NOT NULL,
                expires_at INTEGER,
                last_used_at INTEGER,
                revoked_at INTEGER,
                UNIQUE (owner_user_id, name_normalized)
            )
            """,
            """
            CREATE TABLE secret_records (
                id TEXT PRIMARY KEY,
                owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
                name TEXT NOT NULL,
                name_normalized TEXT NOT NULL,
                kind TEXT NOT NULL,
                file_name TEXT NOT NULL UNIQUE,
                value_sha256 TEXT NOT NULL,
                version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                UNIQUE (owner_user_id, name_normalized)
            )
            """,
            """
            CREATE TABLE destinations (
                id TEXT PRIMARY KEY,
                owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
                name TEXT NOT NULL,
                name_normalized TEXT NOT NULL,
                output_type TEXT NOT NULL,
                secret_id TEXT REFERENCES secret_records(id) ON DELETE RESTRICT,
                settings_json TEXT NOT NULL DEFAULT '{}',
                shared INTEGER NOT NULL DEFAULT 0 CHECK (shared IN (0, 1)),
                enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                UNIQUE (owner_user_id, name_normalized)
            )
            """,
            """
            CREATE TABLE routes (
                id TEXT PRIMARY KEY,
                owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                destination_id TEXT NOT NULL
                    REFERENCES destinations(id) ON DELETE RESTRICT,
                name TEXT NOT NULL,
                name_normalized TEXT NOT NULL,
                source TEXT NOT NULL,
                filters_json TEXT NOT NULL DEFAULT '{}',
                priority INTEGER NOT NULL DEFAULT 100,
                enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                UNIQUE (owner_user_id, name_normalized)
            )
            """,
            "CREATE INDEX routes_source ON routes(source, enabled, priority)",
            """
            CREATE TABLE audit_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
                action TEXT NOT NULL,
                resource_type TEXT NOT NULL,
                resource_id TEXT,
                outcome TEXT NOT NULL,
                details_json TEXT NOT NULL DEFAULT '{}',
                created_at INTEGER NOT NULL
            )
            """,
            "CREATE INDEX audit_events_created_at ON audit_events(created_at DESC)",
        ),
    ),
    (
        2,
        "user routing and delivery foundation",
        (
            "ALTER TABLE api_tokens ADD COLUMN version INTEGER NOT NULL DEFAULT 1",
            "ALTER TABLE api_tokens ADD COLUMN updated_at INTEGER",
            "UPDATE api_tokens SET updated_at = created_at WHERE updated_at IS NULL",
            """
            CREATE TABLE delivery_attempts (
                id TEXT PRIMARY KEY,
                delivery_id TEXT NOT NULL,
                owner_user_id TEXT NOT NULL
                    REFERENCES users(id) ON DELETE CASCADE,
                route_id TEXT REFERENCES routes(id) ON DELETE SET NULL,
                destination_id TEXT REFERENCES destinations(id) ON DELETE SET NULL,
                source TEXT NOT NULL,
                title TEXT NOT NULL,
                severity TEXT NOT NULL,
                outcome TEXT NOT NULL CHECK (
                    outcome IN ('delivered', 'failed', 'retry_scheduled')
                ),
                attempt_number INTEGER NOT NULL CHECK (attempt_number >= 1),
                retryable INTEGER NOT NULL DEFAULT 0 CHECK (retryable IN (0, 1)),
                response_status INTEGER,
                error_code TEXT,
                safe_error TEXT,
                created_at INTEGER NOT NULL,
                completed_at INTEGER NOT NULL,
                UNIQUE (delivery_id, attempt_number)
            )
            """,
            """
            CREATE INDEX delivery_attempts_owner_created
            ON delivery_attempts(owner_user_id, created_at DESC)
            """,
            """
            CREATE INDEX delivery_attempts_destination_created
            ON delivery_attempts(destination_id, created_at DESC)
            """,
        ),
    ),
    (
        3,
        "secure first-run bootstrap",
        (
            """
            CREATE TABLE bootstrap_tokens (
                id TEXT PRIMARY KEY,
                token_hash TEXT NOT NULL UNIQUE,
                created_at INTEGER NOT NULL,
                expires_at INTEGER NOT NULL,
                consumed_at INTEGER,
                CHECK (expires_at > created_at)
            )
            """,
            """
            CREATE UNIQUE INDEX bootstrap_tokens_active
            ON bootstrap_tokens((consumed_at IS NULL))
            WHERE consumed_at IS NULL
            """,
        ),
    ),
    (
        4,
        "unified YAML configuration mirror",
        (
            "ALTER TABLE destinations ADD COLUMN configuration_key TEXT",
            "ALTER TABLE routes ADD COLUMN configuration_key TEXT",
            """
            CREATE UNIQUE INDEX destinations_configuration_key
            ON destinations(configuration_key)
            WHERE configuration_key IS NOT NULL
            """,
            """
            CREATE UNIQUE INDEX routes_configuration_key
            ON routes(configuration_key)
            WHERE configuration_key IS NOT NULL
            """,
        ),
    ),
    (
        5,
        "v2.2 operations and presentation",
        (
            "ALTER TABLE users ADD COLUMN avatar_data TEXT",
            "ALTER TABLE api_tokens ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1))",
            "ALTER TABLE delivery_attempts ADD COLUMN input_type TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE delivery_attempts ADD COLUMN device_name TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE delivery_attempts ADD COLUMN event_name TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE delivery_attempts ADD COLUMN event_description TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE delivery_attempts ADD COLUMN event_status TEXT NOT NULL DEFAULT ''",
            """
            CREATE TABLE application_usage (
                application_name TEXT PRIMARY KEY,
                last_used_at INTEGER NOT NULL,
                request_count INTEGER NOT NULL DEFAULT 1 CHECK (request_count >= 1)
            )
            """,
            """
            CREATE TABLE notices (
                id TEXT PRIMARY KEY,
                created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
                name TEXT NOT NULL,
                message TEXT NOT NULL,
                status TEXT NOT NULL CHECK (
                    status IN ('information', 'warning', 'severe')
                ),
                kind TEXT NOT NULL CHECK (
                    kind IN ('announcement', 'system_error', 'update')
                ),
                system_key TEXT UNIQUE,
                persistent INTEGER NOT NULL DEFAULT 0 CHECK (persistent IN (0, 1)),
                created_at INTEGER NOT NULL,
                resolved_at INTEGER
            )
            """,
            "CREATE INDEX notices_active_created ON notices(resolved_at, created_at DESC)",
            """
            CREATE TABLE notice_dismissals (
                notice_id TEXT NOT NULL REFERENCES notices(id) ON DELETE CASCADE,
                user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                dismissed_at INTEGER NOT NULL,
                PRIMARY KEY (notice_id, user_id)
            )
            """,
            """
            CREATE TABLE backup_schedule_runs (
                period_key TEXT PRIMARY KEY,
                started_at INTEGER NOT NULL,
                completed_at INTEGER,
                outcome TEXT,
                backup_id TEXT,
                external_path TEXT
            )
            """,
        ),
    ),
    (
        6,
        "v2.3 WebUI operations and managed backup targets",
        (
            "ALTER TABLE users ADD COLUMN first_login_at INTEGER",
            """
            UPDATE users
            SET first_login_at = COALESCE(last_login_at, created_at)
            WHERE last_login_at IS NOT NULL
            """,
            "ALTER TABLE notices ADD COLUMN updated_at INTEGER",
            "UPDATE notices SET updated_at = created_at WHERE updated_at IS NULL",
            """
            CREATE TABLE backup_targets (
                id TEXT PRIMARY KEY,
                owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
                name TEXT NOT NULL,
                name_normalized TEXT NOT NULL UNIQUE,
                target_type TEXT NOT NULL CHECK (target_type IN ('local', 'nfs', 'smb')),
                host TEXT NOT NULL DEFAULT '',
                remote_path TEXT NOT NULL DEFAULT '',
                share_name TEXT NOT NULL DEFAULT '',
                local_path TEXT NOT NULL,
                username TEXT NOT NULL DEFAULT '',
                domain TEXT NOT NULL DEFAULT '',
                secret_id TEXT REFERENCES secret_records(id) ON DELETE RESTRICT,
                mount_options TEXT NOT NULL DEFAULT '',
                enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
                mounted_at INTEGER,
                last_test_at INTEGER,
                last_test_outcome TEXT,
                last_error TEXT,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            )
            """,
            "CREATE INDEX backup_targets_type_name ON backup_targets(target_type, name_normalized)",
        ),
    ),
    (
        7,
        "v2.4 integrations and route inputs",
        (
            "ALTER TABLE routes ADD COLUMN input_type TEXT NOT NULL DEFAULT ''",
            """
            CREATE TABLE integration_categories (
                integration_source TEXT PRIMARY KEY,
                category TEXT NOT NULL CHECK (
                    category IN (
                        'virtualization', 'monitoring', 'storage',
                        'networking', 'hardware', 'automation',
                        'containers', 'security', 'generic'
                    )
                ),
                updated_at INTEGER NOT NULL
            )
            """,
        ),
    ),
    (
        8,
        "v2.5 database-authoritative resources and settings",
        (
            """
            CREATE TABLE settings_records (
                namespace TEXT NOT NULL,
                setting_key TEXT NOT NULL,
                value_json TEXT NOT NULL,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY(namespace, setting_key)
            )
            """,
            "CREATE INDEX settings_records_namespace ON settings_records(namespace, setting_key)",
        ),
    ),
    (
        9,
        "v2.5.4 destination test health",
        (
            "ALTER TABLE destinations ADD COLUMN last_test_at INTEGER",
            """
            ALTER TABLE destinations
            ADD COLUMN last_test_outcome TEXT
            CHECK (
                last_test_outcome IS NULL
                OR last_test_outcome IN ('success', 'failed')
            )
            """,
            "ALTER TABLE destinations ADD COLUMN last_test_response_status INTEGER",
            "ALTER TABLE destinations ADD COLUMN last_test_error_code TEXT",
            "ALTER TABLE destinations ADD COLUMN last_test_safe_error TEXT",
        ),
    ),
    (
        10,
        "remove notices",
        (
            "DROP TABLE IF EXISTS notice_dismissals",
            "DROP TABLE IF EXISTS notices",
        ),
    ),
    (
        11,
        "destination filtering",
        (
            """
            CREATE TABLE destination_filters (
                destination_id TEXT NOT NULL
                    REFERENCES destinations(id) ON DELETE CASCADE,
                source TEXT NOT NULL,
                clauses_json TEXT NOT NULL DEFAULT '[]',
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (destination_id, source)
            )
            """,
            """
            CREATE INDEX destination_filters_source
            ON destination_filters(source, destination_id)
            """,
        ),
    ),
    (
        12,
        "independent routes and destination assignments",
        (
            """
            CREATE TABLE route_destination_seed AS
            SELECT id AS route_id, destination_id FROM routes
            """,
            """
            CREATE TABLE routes_new (
                id TEXT PRIMARY KEY,
                owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                name TEXT NOT NULL,
                name_normalized TEXT NOT NULL,
                source TEXT NOT NULL,
                filters_json TEXT NOT NULL DEFAULT '{}',
                priority INTEGER NOT NULL DEFAULT 100,
                enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                configuration_key TEXT,
                input_type TEXT NOT NULL DEFAULT '',
                UNIQUE (owner_user_id, name_normalized)
            )
            """,
            """
            INSERT INTO routes_new(
                id, owner_user_id, name, name_normalized, source, filters_json,
                priority, enabled, created_at, updated_at, configuration_key, input_type
            )
            SELECT
                id, owner_user_id, name, name_normalized, source, filters_json,
                priority, enabled, created_at, updated_at, configuration_key, input_type
            FROM routes
            """,
            """
            CREATE TABLE delivery_attempts_new (
                id TEXT PRIMARY KEY,
                delivery_id TEXT NOT NULL,
                owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                route_id TEXT REFERENCES routes_new(id) ON DELETE SET NULL,
                destination_id TEXT REFERENCES destinations(id) ON DELETE SET NULL,
                source TEXT NOT NULL,
                title TEXT NOT NULL,
                severity TEXT NOT NULL,
                outcome TEXT NOT NULL CHECK (
                    outcome IN ('delivered', 'failed', 'retry_scheduled')
                ),
                attempt_number INTEGER NOT NULL CHECK (attempt_number >= 1),
                retryable INTEGER NOT NULL DEFAULT 0 CHECK (retryable IN (0, 1)),
                response_status INTEGER,
                error_code TEXT,
                safe_error TEXT,
                created_at INTEGER NOT NULL,
                completed_at INTEGER NOT NULL,
                input_type TEXT NOT NULL DEFAULT '',
                device_name TEXT NOT NULL DEFAULT '',
                event_name TEXT NOT NULL DEFAULT '',
                event_description TEXT NOT NULL DEFAULT '',
                event_status TEXT NOT NULL DEFAULT '',
                UNIQUE (delivery_id, attempt_number)
            )
            """,
            """
            INSERT INTO delivery_attempts_new(
                id, delivery_id, owner_user_id, route_id, destination_id,
                source, title, severity, outcome, attempt_number, retryable,
                response_status, error_code, safe_error, created_at, completed_at,
                input_type, device_name, event_name, event_description, event_status
            )
            SELECT
                id, delivery_id, owner_user_id, route_id, destination_id,
                source, title, severity, outcome, attempt_number, retryable,
                response_status, error_code, safe_error, created_at, completed_at,
                input_type, device_name, event_name, event_description, event_status
            FROM delivery_attempts
            """,
            "DROP TABLE delivery_attempts",
            "DROP TABLE routes",
            "ALTER TABLE routes_new RENAME TO routes",
            "ALTER TABLE delivery_attempts_new RENAME TO delivery_attempts",
            "CREATE INDEX routes_source ON routes(source, enabled, priority)",
            """
            CREATE UNIQUE INDEX routes_configuration_key
            ON routes(configuration_key)
            WHERE configuration_key IS NOT NULL
            """,
            """
            CREATE INDEX delivery_attempts_owner_created
            ON delivery_attempts(owner_user_id, created_at DESC)
            """,
            """
            CREATE INDEX delivery_attempts_destination_created
            ON delivery_attempts(destination_id, created_at DESC)
            """,
            """
            CREATE TABLE route_destinations (
                route_id TEXT NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
                destination_id TEXT NOT NULL REFERENCES destinations(id) ON DELETE CASCADE,
                created_at INTEGER NOT NULL,
                PRIMARY KEY (route_id, destination_id)
            )
            """,
            """
            INSERT INTO route_destinations(route_id, destination_id, created_at)
            SELECT route_id, destination_id, unixepoch()
            FROM route_destination_seed
            WHERE destination_id IS NOT NULL
            """,
            """
            CREATE INDEX route_destinations_destination
            ON route_destinations(destination_id, route_id)
            """,
            """
            CREATE INDEX route_destinations_route
            ON route_destinations(route_id, destination_id)
            """,
            "DROP TABLE route_destination_seed",
        ),
    ),    (
        13,
        "history housekeeping runs",
        (
            """
            CREATE TABLE housekeeping_runs (
                period_key TEXT PRIMARY KEY,
                started_at INTEGER NOT NULL,
                completed_at INTEGER,
                outcome TEXT,
                deliveries_deleted INTEGER NOT NULL DEFAULT 0,
                audit_deleted INTEGER NOT NULL DEFAULT 0,
                backup_runs_deleted INTEGER NOT NULL DEFAULT 0,
                sessions_deleted INTEGER NOT NULL DEFAULT 0
            )
            """,
            """
            CREATE INDEX housekeeping_runs_completed
            ON housekeeping_runs(completed_at DESC)
            """,
        ),
    ),
    (
        14,
        "account mfa and routing flow telemetry",
        (
            """
            ALTER TABLE users
            ADD COLUMN mfa_secret_id TEXT
                REFERENCES secret_records(id) ON DELETE SET NULL
            """,
            """
            ALTER TABLE users
            ADD COLUMN mfa_enabled INTEGER NOT NULL DEFAULT 0
                CHECK (mfa_enabled IN (0, 1))
            """,
            """
            CREATE TABLE routing_flow_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner_user_id TEXT NOT NULL,
                route_id TEXT NOT NULL,
                destination_id TEXT NOT NULL,
                source TEXT NOT NULL,
                filtered INTEGER NOT NULL DEFAULT 0 CHECK (filtered IN (0, 1)),
                created_at INTEGER NOT NULL
            )
            """,
            """
            CREATE INDEX routing_flow_events_created
            ON routing_flow_events(created_at DESC)
            """,
            """
            CREATE INDEX routing_flow_events_route_destination
            ON routing_flow_events(route_id, destination_id, created_at DESC)
            """,
        ),
    ),
    (
        15,
        "email alerts foundation",
        (
            """
            CREATE TABLE email_mailboxes (
                id TEXT PRIMARY KEY,
                owner_user_id TEXT NOT NULL
                    REFERENCES users(id) ON DELETE CASCADE,
                provider TEXT NOT NULL CHECK (
                    provider IN ('gmail', 'microsoft_365', 'imap')
                ),
                name TEXT NOT NULL,
                name_normalized TEXT NOT NULL,
                address TEXT NOT NULL,
                address_normalized TEXT NOT NULL,
                secret_id TEXT
                    REFERENCES secret_records(id) ON DELETE SET NULL,
                settings_json TEXT NOT NULL DEFAULT '{}',
                enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
                connection_state TEXT NOT NULL DEFAULT 'disconnected' CHECK (
                    connection_state IN (
                        'disconnected', 'connecting', 'healthy',
                        'degraded', 'error'
                    )
                ),
                sync_cursor TEXT NOT NULL DEFAULT '',
                last_sync_at INTEGER,
                last_error_code TEXT,
                last_error_safe TEXT,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                UNIQUE (owner_user_id, name_normalized),
                UNIQUE (owner_user_id, provider, address_normalized)
            )
            """,
            """
            CREATE INDEX email_mailboxes_owner_provider
            ON email_mailboxes(owner_user_id, provider, name_normalized)
            """,
            """
            CREATE TABLE email_groups (
                id TEXT PRIMARY KEY,
                owner_user_id TEXT NOT NULL
                    REFERENCES users(id) ON DELETE CASCADE,
                name TEXT NOT NULL,
                name_normalized TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
                quiet_window_seconds INTEGER NOT NULL DEFAULT 0 CHECK (
                    quiet_window_seconds BETWEEN 0 AND 604800
                ),
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                UNIQUE (owner_user_id, name_normalized)
            )
            """,
            """
            CREATE INDEX email_groups_owner_enabled
            ON email_groups(owner_user_id, enabled, name_normalized)
            """,
            """
            CREATE TABLE email_rules (
                id TEXT PRIMARY KEY,
                owner_user_id TEXT NOT NULL
                    REFERENCES users(id) ON DELETE CASCADE,
                group_id TEXT NOT NULL
                    REFERENCES email_groups(id) ON DELETE CASCADE,
                name TEXT NOT NULL,
                name_normalized TEXT NOT NULL,
                classification TEXT NOT NULL CHECK (
                    classification IN (
                        'urgent', 'warning', 'information', 'ignore'
                    )
                ),
                match_mode TEXT NOT NULL DEFAULT 'all' CHECK (
                    match_mode IN ('all', 'any')
                ),
                conditions_json TEXT NOT NULL DEFAULT '[]',
                priority INTEGER NOT NULL DEFAULT 100,
                enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                UNIQUE (group_id, name_normalized)
            )
            """,
            """
            CREATE INDEX email_rules_owner_group_priority
            ON email_rules(owner_user_id, group_id, enabled, priority)
            """,
            """
            CREATE TABLE email_messages (
                id TEXT PRIMARY KEY,
                owner_user_id TEXT NOT NULL
                    REFERENCES users(id) ON DELETE CASCADE,
                mailbox_id TEXT NOT NULL
                    REFERENCES email_mailboxes(id) ON DELETE CASCADE,
                provider_message_id TEXT NOT NULL DEFAULT '',
                internet_message_id TEXT NOT NULL DEFAULT '',
                identity_key TEXT NOT NULL,
                sender TEXT NOT NULL DEFAULT '',
                sender_normalized TEXT NOT NULL DEFAULT '',
                sender_domain TEXT NOT NULL DEFAULT '',
                recipients_json TEXT NOT NULL DEFAULT '[]',
                subject TEXT NOT NULL DEFAULT '',
                folder TEXT NOT NULL DEFAULT '',
                labels_json TEXT NOT NULL DEFAULT '[]',
                provider_deep_link TEXT NOT NULL DEFAULT '',
                metadata_json TEXT NOT NULL DEFAULT '{}',
                received_at INTEGER NOT NULL,
                metadata_expires_at INTEGER,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                UNIQUE (mailbox_id, identity_key)
            )
            """,
            """
            CREATE INDEX email_messages_mailbox_received
            ON email_messages(mailbox_id, received_at DESC)
            """,
            """
            CREATE INDEX email_messages_owner_received
            ON email_messages(owner_user_id, received_at DESC)
            """,
            """
            CREATE INDEX email_messages_sender_domain_received
            ON email_messages(sender_domain, received_at DESC)
            """,
            """
            CREATE INDEX email_messages_metadata_expiry
            ON email_messages(metadata_expires_at)
            WHERE metadata_expires_at IS NOT NULL
            """,
            """
            CREATE TABLE email_message_contents (
                message_id TEXT PRIMARY KEY
                    REFERENCES email_messages(id) ON DELETE CASCADE,
                content_type TEXT NOT NULL,
                raw_content BLOB NOT NULL,
                content_sha256 TEXT NOT NULL,
                stored_at INTEGER NOT NULL,
                expires_at INTEGER
            )
            """,
            """
            CREATE INDEX email_message_contents_expiry
            ON email_message_contents(expires_at)
            WHERE expires_at IS NOT NULL
            """,
            """
            CREATE TABLE email_processing_history (
                id TEXT PRIMARY KEY,
                owner_user_id TEXT NOT NULL
                    REFERENCES users(id) ON DELETE CASCADE,
                message_id TEXT NOT NULL
                    REFERENCES email_messages(id) ON DELETE CASCADE,
                group_id TEXT
                    REFERENCES email_groups(id) ON DELETE SET NULL,
                rule_id TEXT
                    REFERENCES email_rules(id) ON DELETE SET NULL,
                action TEXT NOT NULL CHECK (
                    action IN (
                        'matched', 'ignored', 'promoted', 'duplicate',
                        'suppressed', 'reprocessed', 'error'
                    )
                ),
                classification TEXT CHECK (
                    classification IS NULL
                    OR classification IN (
                        'urgent', 'warning', 'information', 'ignore'
                    )
                ),
                details_json TEXT NOT NULL DEFAULT '{}',
                event_id TEXT,
                created_at INTEGER NOT NULL,
                expires_at INTEGER
            )
            """,
            """
            CREATE INDEX email_processing_history_message_created
            ON email_processing_history(message_id, created_at DESC)
            """,
            """
            CREATE INDEX email_processing_history_owner_created
            ON email_processing_history(owner_user_id, created_at DESC)
            """,
            """
            CREATE INDEX email_processing_history_expiry
            ON email_processing_history(expires_at)
            WHERE expires_at IS NOT NULL
            """,
        ),
    ),
    (
        16,
        "email mailbox sharing",
        (
            """
            ALTER TABLE email_mailboxes
            ADD COLUMN shared INTEGER NOT NULL DEFAULT 0
                CHECK (shared IN (0, 1))
            """,
            """
            CREATE INDEX email_mailboxes_visibility
            ON email_mailboxes(owner_user_id, shared, name_normalized)
            """,
        ),
    ),
    (
        17,
        "one-time MFA recovery codes",
        (
            """
            CREATE TABLE mfa_recovery_codes (
                user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                code_hash TEXT NOT NULL CHECK (length(code_hash) = 64),
                PRIMARY KEY (user_id, code_hash)
            )
            """,
        ),
    ),
    (
        18,
        "source receipt identity",
        (
            "ALTER TABLE routing_flow_events ADD COLUMN source_event_id TEXT",
            "ALTER TABLE delivery_attempts ADD COLUMN source_event_id TEXT",
            "CREATE INDEX routing_flow_events_source_event ON routing_flow_events(source_event_id, created_at)",
            "CREATE INDEX delivery_attempts_source_event ON delivery_attempts(source_event_id, created_at)",
            "CREATE UNIQUE INDEX routing_flow_events_source_destination ON routing_flow_events(source_event_id, destination_id) WHERE source_event_id IS NOT NULL",
        ),
    ),
    (
        19,
        "clear unapproved private-network destinations",
        (
            # Round-11 PR-I: before this release the destination update path
            # let an owner who is not an administrator turn on
            # allow_private_network. Clear it on every destination whose
            # owner is not an administrator; an administrator approves again.
            """
            UPDATE destinations
            SET settings_json = json_set(
                    settings_json, '$.allow_private_network', json('false')
                ),
                enabled = enabled
            WHERE json_valid(settings_json)
              AND json_extract(settings_json, '$.allow_private_network') = 1
              AND owner_user_id NOT IN (SELECT id FROM users WHERE role = 'admin')
            """,
        ),
    ),
    (
        20,
        "audit log indexes",
        (
            # NCE-134: the Audit log page and its seven-day summary read
            # these indexes instead of scanning every event (1.4-1.5 s each
            # at about 900k events). Building them on such a log takes
            # seconds once, at the upgrade; IF NOT EXISTS keeps a rerun
            # harmless. These are the statements schema 20 was first
            # published with; later changes are schema 21, so every copy
            # that already applied 20 gets them too (#747 review r8 L1).
            "CREATE INDEX IF NOT EXISTS audit_events_action ON audit_events(action)",
            "CREATE INDEX IF NOT EXISTS audit_events_outcome ON audit_events(outcome)",
            "CREATE INDEX IF NOT EXISTS audit_events_resource_type ON audit_events(resource_type)",
            "CREATE INDEX IF NOT EXISTS audit_events_created_outcome ON audit_events(created_at, outcome)",
            "CREATE INDEX IF NOT EXISTS audit_events_actor_created ON audit_events(actor_user_id, created_at)",
        ),
    ),
    (
        21,
        "audit log and history time indexes",
        (
            # NCE-134 review r2: (resource_type, created_at, outcome) and
            # (resource_type, resource_id, actor_user_id, action) replace
            # the resource_type-only index, and (created_at, outcome) makes
            # the created_at-only index of schema 1 redundant.
            "CREATE INDEX IF NOT EXISTS audit_events_resource_created ON audit_events(resource_type, created_at, outcome)",
            "CREATE INDEX IF NOT EXISTS audit_events_resource_actor ON audit_events(resource_type, resource_id, actor_user_id, action)",
            "DROP INDEX IF EXISTS audit_events_resource_type",
            "DROP INDEX IF EXISTS audit_events_created_at",
            # Housekeeping finds and counts the records past their retention
            # through these (#747 Code Reviewer r7 note 2): without them, its
            # rowid bounds and the backlog count Settings shows read every
            # row of a large history table.
            "CREATE INDEX IF NOT EXISTS delivery_attempts_created ON delivery_attempts(created_at)",
            "CREATE INDEX IF NOT EXISTS backup_schedule_runs_started ON backup_schedule_runs(started_at)",
            "CREATE INDEX IF NOT EXISTS email_message_contents_stored ON email_message_contents(stored_at)",
            "CREATE INDEX IF NOT EXISTS email_processing_history_created ON email_processing_history(created_at)",
            "CREATE INDEX IF NOT EXISTS email_messages_created ON email_messages(created_at)",
        ),
    ),
)

LATEST_SCHEMA_VERSION = MIGRATIONS[-1][0]
