"""Phase 6 Email Alerts mailbox-connection regressions."""

from __future__ import annotations

import base64
import json
from urllib.parse import parse_qs, urlsplit

import pytest

from api.platform import PlatformAPI
from email_alert_pipeline import email_message_text
from inputs.email_mailboxes import (
    MailboxConnectionError,
    MailboxConnectionService,
    MailboxSyncScheduler,
    MailboxSyncSummary,
    email_oauth_applications,
)
from storage.database import Database
from storage.ownership import Actor


class Response:
    def __init__(self, status_code=200, payload=None, content=b""):
        self.status_code = status_code
        self._payload = {} if payload is None else payload
        self.content = content

    def json(self):
        return self._payload


class GmailHTTP:
    def __init__(self):
        self.calls = []

    def post(self, url, **kwargs):
        self.calls.append(("post", url, kwargs))
        data = kwargs.get("data") or {}
        if data.get("grant_type") == "authorization_code":
            return Response(
                payload={
                    "access_token": "gmail-access",
                    "refresh_token": "gmail-refresh",
                    "expires_in": 3600,
                }
            )
        return Response(
            payload={"access_token": "gmail-refreshed", "expires_in": 3600}
        )

    def get(self, url, **kwargs):
        self.calls.append(("get", url, kwargs))
        if url.endswith("/labels"):
            return Response(
                payload={
                    "labels": [
                        {"id": "INBOX", "name": "Inbox", "type": "system"},
                        {"id": "SENT", "name": "Sent", "type": "system"},
                        {"id": "Label_1", "name": "Operations", "type": "user"},
                        {"id": "Label_2", "name": "Operations/Nested", "type": "user"},
                    ]
                }
            )
        if url.endswith("/messages"):
            return Response(payload={"messages": [{"id": "gmail-message-1"}]})
        if url.endswith("/messages/gmail-message-1"):
            return Response(
                payload={
                    "id": "gmail-message-1",
                    "threadId": "gmail-thread-1",
                    "historyId": "99",
                    "internalDate": "1790181000000",
                    "labelIds": ["INBOX", "IMPORTANT"],
                    "payload": {
                        "headers": [
                            {
                                "name": "Message-ID",
                                "value": "<gmail-message@example.invalid>",
                            },
                            {
                                "name": "From",
                                "value": "Monitor <monitor@example.invalid>",
                            },
                            {
                                "name": "To",
                                "value": "alerts@example.com",
                            },
                            {
                                "name": "Subject",
                                "value": "Database warning",
                            },
                        ]
                    },
                }
            )
        if url.endswith("/profile"):
            return Response(payload={"historyId": "100"})
        if url.endswith("/history"):
            return Response(payload={"history": []})
        raise AssertionError(url)


class GmailRawHTTP(GmailHTTP):
    def get(self, url, **kwargs):
        params = kwargs.get("params")
        if url.endswith("/messages/gmail-message-1") and params == {"format": "raw"}:
            encoded = base64.urlsafe_b64encode(
                b"From: monitor@example.invalid\n\nprivate body"
            ).decode("ascii").rstrip("=")
            return Response(payload={"raw": encoded})
        return super().get(url, **kwargs)


class MicrosoftHTTP:
    def __init__(self):
        self.calls = []

    def post(self, url, **kwargs):
        self.calls.append(("post", url, kwargs))
        return Response(
            payload={
                "access_token": "graph-access",
                "refresh_token": "graph-refresh",
                "expires_in": 3600,
            }
        )

    def get(self, url, **kwargs):
        self.calls.append(("get", url, kwargs))
        if url.endswith("/me/mailFolders"):
            return Response(
                payload={
                    "value": [
                        {"id": "folder-inbox", "displayName": "Inbox", "isHidden": False},
                        {"id": "folder-ops", "displayName": "Operations", "isHidden": False},
                        {"id": "folder-hidden", "displayName": "Hidden", "isHidden": True},
                    ]
                }
            )
        if "/messages/delta" in url:
            return Response(
                payload={
                    "value": [
                        {
                            "id": "graph-message-1",
                            "internetMessageId": "<graph@example.invalid>",
                            "receivedDateTime": "2026-09-23T15:30:00Z",
                            "subject": "Microsoft alert",
                            "from": {
                                "emailAddress": {
                                    "address": "monitor@example.invalid"
                                }
                            },
                            "toRecipients": [
                                {
                                    "emailAddress": {
                                        "address": "alerts@example.com"
                                    }
                                }
                            ],
                            "ccRecipients": [],
                            "parentFolderId": "folder-1",
                            "categories": ["Operations"],
                            "webLink": (
                                "https://outlook.office.com/mail/deeplink/read/"
                                "graph-message-1"
                            ),
                        }
                    ],
                    "@odata.deltaLink": (
                        "https://graph.microsoft.com/v1.0/me/mailFolders/"
                        "inbox/messages/delta?$deltatoken=opaque"
                    ),
                }
            )
        raise AssertionError(url)


class FakeIMAP:
    def __init__(self, _host, _port, timeout=None):
        self.timeout = timeout
        self.logged_in = False

    def login(self, username, password):
        assert username == "alerts@example.com"
        assert password == "private-password"
        self.logged_in = True
        return "OK", [b"logged in"]

    def list(self, reference='""', pattern="*"):
        assert self.logged_in is True
        # imaplib sends arguments as they are: the empty reference is quoted.
        assert reference == '""'
        assert pattern == "%"
        return "OK", [
            b'(\\HasNoChildren) "/" "INBOX"',
            b'(\\HasNoChildren) "/" "Operations"',
            b'(\\Noselect \\HasChildren) "/" "Archive"',
        ]

    def select(self, folder, readonly=True):
        assert self.logged_in is True
        assert folder == "INBOX"
        assert readonly is True
        return "OK", [b"2"]

    def response(self, name):
        assert name == "UIDVALIDITY"
        return "UIDVALIDITY", [b"777"]

    def uid(self, command, *args):
        command = command.casefold()
        if command == "search":
            return "OK", [b"41 42"]
        if command == "fetch":
            uid = str(args[0])
            if uid == "41":
                body = (
                    b"Message-ID: <imap-41@example.invalid>\r\n"
                    b"From: monitor@example.invalid\r\n"
                    b"To: alerts@example.com\r\n"
                    b"Subject: First IMAP alert\r\n"
                    b"Date: Wed, 23 Sep 2026 15:20:00 +0000\r\n\r\n"
                )
            else:
                body = (
                    b"Message-ID: <imap-42@example.invalid>\r\n"
                    b"From: monitor@example.invalid\r\n"
                    b"To: alerts@example.com\r\n"
                    b"Subject: Second IMAP alert\r\n"
                    b"Date: Wed, 23 Sep 2026 15:21:00 +0000\r\n\r\n"
                )
            return "OK", [(b"metadata", body)]
        raise AssertionError((command, args))

    def close(self):
        return "OK", []

    def logout(self):
        return "BYE", []


class EditableIMAP(FakeIMAP):
    def login(self, username, password):
        assert username == "edited@example.com"
        assert password == "new-password"
        self.logged_in = True
        return "OK", [b"logged in"]

    def list(self, reference="", pattern="*"):
        assert self.logged_in is True
        return "OK", [
            b'(\\HasNoChildren) "/" "INBOX"',
            b'(\\HasNoChildren) "/" "Alerts"',
        ]

    def select(self, folder, readonly=True):
        assert self.logged_in is True
        assert folder in {"INBOX", "Alerts"}
        assert readonly is True
        return "OK", [b"0"]


def user(database, identifier="u" * 32):
    with database.transaction() as connection:
        connection.execute(
            """
            INSERT INTO users(
                id, username, username_normalized, password_hash,
                role, enabled, created_at, updated_at
            ) VALUES (?, 'owner', 'owner', 'hash', 'user', 1, 1, 1)
            """,
            (identifier,),
        )
    return Actor(identifier, "user")


def test_gmail_oauth_and_incremental_metadata_sync(tmp_path):
    now = 2_000_000_000
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    actor = user(database)
    http = GmailHTTP()
    service = MailboxConnectionService(
        database,
        http=http,
        clock=lambda: now,
    )
    mailbox = service.create_mailbox(
        actor,
        actor.user_id,
        "gmail",
        "alerts@example.com",
        name="Gmail alerts",
        credential={
            "client_id": "gmail-client",
            "client_secret": "gmail-secret",
            "redirect_uri": "https://ce.example.test/oauth/gmail",
        },
    )

    oauth = service.oauth_start(actor, mailbox.id)
    query = parse_qs(urlsplit(oauth.authorization_url).query)
    assert query["scope"] == [
        "https://www.googleapis.com/auth/gmail.readonly"
    ]
    assert query["access_type"] == ["offline"]
    state = query["state"][0]

    mailbox = service.oauth_complete(
        actor,
        mailbox.id,
        code="authorization-code",
        state=state,
    )
    assert mailbox.connection_state == "healthy"

    summary = service.sync_mailbox(actor, mailbox.id)
    assert summary.observed == 1
    assert summary.created == 1
    mailbox = service.store.get_mailbox(actor, mailbox.id)
    assert mailbox.sync_cursor == "100"
    assert mailbox.last_sync_at == now
    assert mailbox.last_error_code == ""

    with database.connect() as connection:
        message = connection.execute(
            "SELECT * FROM email_messages"
        ).fetchone()
        contents = connection.execute(
            "SELECT COUNT(*) FROM email_message_contents"
        ).fetchone()[0]
    assert message["provider_message_id"] == "gmail-message-1"
    assert message["internet_message_id"] == "<gmail-message@example.invalid>"
    assert message["subject"] == "Database warning"
    assert message["provider_deep_link"].startswith(
        "https://mail.google.com/mail/u/?"
    )
    assert contents == 0

    second = service.sync_mailbox(actor, mailbox.id)
    assert second.observed == 0
    assert second.created == 0
    assert any("/history" in call[1] for call in http.calls)


def test_gmail_raw_content_is_retrieved_only_on_demand(tmp_path):
    now = 2_000_000_000
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    actor = user(database)
    service = MailboxConnectionService(
        database,
        http=GmailRawHTTP(),
        clock=lambda: now,
    )
    mailbox = service.create_mailbox(
        actor,
        actor.user_id,
        "gmail",
        "alerts@example.com",
        credential={
            "client_id": "client",
            "client_secret": "secret",
            "redirect_uri": "https://example.invalid/oauth",
            "access_token": "existing",
            "refresh_token": "refresh",
            "expires_at": now + 3600,
        },
    )
    service.store.update_mailbox_connection(
        actor,
        mailbox.id,
        connection_state="healthy",
    )
    service.sync_mailbox(actor, mailbox.id)
    with database.connect() as connection:
        message_id = connection.execute(
            "SELECT id FROM email_messages"
        ).fetchone()[0]
        assert connection.execute(
            "SELECT COUNT(*) FROM email_message_contents"
        ).fetchone()[0] == 0

    stored = service.fetch_raw_content(actor, message_id)
    retained = service.store.read_raw_content(actor, message_id)
    assert stored["size_bytes"] > 0
    assert email_message_text(retained) == "private body"
    assert b"X-Nowlert-Retained-Content: sanitized-body-only" in retained


def test_microsoft_365_delta_sync_uses_provider_web_link(tmp_path):
    now = 2_000_000_000
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    actor = user(database)
    service = MailboxConnectionService(
        database,
        http=MicrosoftHTTP(),
        clock=lambda: now,
        # A new Microsoft 365 mailbox needs the instance tenant.
        oauth_applications={"gmail": {}, "microsoft_365": {"tenant_id": "organizations"}},
    )
    mailbox = service.create_mailbox(
        actor,
        actor.user_id,
        "microsoft_365",
        "alerts@example.com",
        name="Microsoft 365",
        settings={"tenant": "organizations", "folder": "inbox"},
        credential={
            "client_id": "graph-client",
            "client_secret": "graph-secret",
            "redirect_uri": "https://example.invalid/oauth/microsoft",
            "access_token": "graph-access",
            "refresh_token": "graph-refresh",
            "expires_at": now + 3600,
        },
    )
    service.store.update_mailbox_connection(
        actor,
        mailbox.id,
        connection_state="healthy",
    )

    summary = service.sync_mailbox(actor, mailbox.id)

    assert summary.created == 1
    mailbox = service.store.get_mailbox(actor, mailbox.id)
    assert mailbox.sync_cursor.startswith(
        "https://graph.microsoft.com/v1.0/"
    )
    with database.connect() as connection:
        row = connection.execute(
            "SELECT provider_deep_link, subject FROM email_messages"
        ).fetchone()
    assert row["subject"] == "Microsoft alert"
    assert row["provider_deep_link"].startswith(
        "https://outlook.office.com/"
    )


def test_imaps_metadata_sync_uses_uid_checkpoint_and_message_id_dedup(tmp_path):
    now = 2_000_000_000
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    actor = user(database)
    service = MailboxConnectionService(
        database,
        imap_ssl_factory=FakeIMAP,
        clock=lambda: now,
    )
    mailbox = service.create_mailbox(
        actor,
        actor.user_id,
        "imap",
        "alerts@example.com",
        name="IMAPS",
        settings={
            "host": "imap.example.invalid",
            "port": 993,
            "security": "ssl",
            "folder": "INBOX",
        },
        credential={
            "username": "alerts@example.com",
            "password": "private-password",
        },
    )

    summary = service.sync_mailbox(actor, mailbox.id)

    assert summary.observed == 2
    assert summary.created == 2
    mailbox = service.store.get_mailbox(actor, mailbox.id)
    assert '"uidvalidity":"777"' in mailbox.sync_cursor
    assert '"last_uid":42' in mailbox.sync_cursor
    assert mailbox.connection_state == "healthy"
    with database.connect() as connection:
        rows = connection.execute(
            """
            SELECT provider_message_id, internet_message_id, metadata_json
            FROM email_messages
            ORDER BY subject
            """
        ).fetchall()
    assert [row["provider_message_id"] for row in rows] == ["", ""]
    assert [row["internet_message_id"] for row in rows] == [
        "<imap-41@example.invalid>",
        "<imap-42@example.invalid>",
    ]
    assert all("imap_uid" in row["metadata_json"] for row in rows)


def test_invalid_oauth_state_is_rejected_without_exposing_credentials(tmp_path):
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    actor = user(database)
    service = MailboxConnectionService(database, http=GmailHTTP())
    mailbox = service.create_mailbox(
        actor,
        actor.user_id,
        "gmail",
        "alerts@example.com",
        credential={
            "client_id": "client",
            "client_secret": "private-client-secret",
            "redirect_uri": "https://example.invalid/oauth",
        },
    )

    with pytest.raises(PermissionError, match="state"):
        service.oauth_complete(
            actor,
            mailbox.id,
            code="code",
            state="invalid",
        )

    public = PlatformAPI._email_mailbox(
        service.store.get_mailbox(actor, mailbox.id)
    )
    assert "sync_cursor" not in public
    assert "credential" not in public
    assert "secret_id" not in public
    assert public["secret_configured"] is True



def test_platform_managed_gmail_oauth_keeps_application_secret_out_of_mailbox_secret(
    tmp_path,
):
    now = 2_000_000_000
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    actor = user(database)
    http = GmailHTTP()
    service = MailboxConnectionService(
        database,
        http=http,
        clock=lambda: now,
        oauth_applications={
            "gmail": {
                "client_id": "instance-gmail-client",
                "client_secret": "instance-gmail-secret",
                "redirect_uri": "https://nowlert.example.com/ui/",
            },
            "microsoft_365": {},
        },
    )

    mailbox = service.create_mailbox(
        actor,
        actor.user_id,
        "gmail",
        "alerts@example.com",
        name="Operations Gmail",
    )

    secret_id = service.store.mailbox_secret_id(actor, mailbox.id)
    stored = json.loads(service.secrets.resolve(actor, secret_id).decode("utf-8"))
    assert len(stored["state_key"]) >= 32
    assert "client_id" not in stored
    assert "client_secret" not in stored
    assert "redirect_uri" not in stored

    oauth = service.oauth_start(actor, mailbox.id)
    query = parse_qs(urlsplit(oauth.authorization_url).query)
    assert query["client_id"] == ["instance-gmail-client"]
    assert query["redirect_uri"] == ["https://nowlert.example.com/ui/"]

    state = query["state"][0]
    service.oauth_complete(
        actor,
        mailbox.id,
        code="authorization-code",
        state=state,
    )

    stored = json.loads(service.secrets.resolve(actor, secret_id).decode("utf-8"))
    assert stored["access_token"] == "gmail-access"
    assert stored["refresh_token"] == "gmail-refresh"
    assert "client_id" not in stored
    assert "client_secret" not in stored
    assert "redirect_uri" not in stored


def test_mailbox_provider_status_exposes_configuration_without_oauth_secrets(tmp_path):
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    service = MailboxConnectionService(
        database,
        oauth_applications={
            "gmail": {
                "client_id": "configured",
                "client_secret": "private-secret",
                "redirect_uri": "https://nowlert.example.com/ui/",
            },
            "microsoft_365": {},
        },
    )

    status = service.provider_status()

    assert status == {
        "imap": {
            "label": "IMAP / IMAPS",
            "configured": True,
            "authentication": "credentials",
        },
        "gmail": {
            "label": "Gmail",
            "configured": True,
            "authentication": "oauth",
        },
        "microsoft_365": {
            "label": "Microsoft 365",
            "configured": False,
            "authentication": "oauth",
        },
    }
    assert "private-secret" not in json.dumps(status)



def test_oauth_applications_read_instance_secret_files(tmp_path):
    gmail_secret = tmp_path / "gmail-client-secret"
    microsoft_secret = tmp_path / "microsoft-client-secret"
    gmail_secret.write_text("gmail-private\n", encoding="utf-8")
    microsoft_secret.write_text("microsoft-private\n", encoding="utf-8")

    applications = email_oauth_applications(
        environment={
            "NOWLERT_EMAIL_GMAIL_CLIENT_ID": "gmail-client-id",
            "NOWLERT_EMAIL_GMAIL_CLIENT_SECRET_FILE": str(gmail_secret),
            "NOWLERT_EMAIL_GMAIL_REDIRECT_URI": "https://nowlert.example/ui/",
            "NOWLERT_EMAIL_MICROSOFT_CLIENT_ID": "microsoft-client-id",
            "NOWLERT_EMAIL_MICROSOFT_CLIENT_SECRET_FILE": str(
                microsoft_secret
            ),
            "NOWLERT_EMAIL_MICROSOFT_REDIRECT_URI": "https://nowlert.example/ui/",
        }
    )

    assert applications["gmail"] == {
        "client_id": "gmail-client-id",
        "client_secret": "gmail-private",
        "redirect_uri": "https://nowlert.example/ui/",
    }
    assert applications["microsoft_365"] == {
        "client_id": "microsoft-client-id",
        "client_secret": "microsoft-private",
        "redirect_uri": "https://nowlert.example/ui/",
    }


def test_microsoft_oauth_uses_instance_tenant_id(tmp_path):
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    actor = user(database)
    service = MailboxConnectionService(
        database,
        oauth_applications={
            "gmail": {},
            "microsoft_365": {
                "client_id": "client",
                "client_secret": "secret",
                "redirect_uri": "https://nowlert.example/ui/",
                "tenant_id": "152cc14d-5969-4329-a9a0-c1ddb5e3232b",
            },
        },
    )
    mailbox = service.create_mailbox(
        actor, actor.user_id, "microsoft_365", "alerts@example.test",
        name="Alerts", settings={"folder": "inbox"},
    )
    start = service.oauth_start(actor, mailbox.id)
    assert "login.microsoftonline.com/152cc14d-5969-4329-a9a0-c1ddb5e3232b/oauth2/v2.0/authorize" in start.authorization_url

def test_gmail_folder_discovery_returns_only_top_level_labels(tmp_path):
    now = 2_000_000_000
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    actor = user(database)
    service = MailboxConnectionService(
        database,
        http=GmailHTTP(),
        clock=lambda: now,
        oauth_applications={
            "gmail": {
                "client_id": "client",
                "client_secret": "secret",
                "redirect_uri": "https://nowlert.example/ui/",
            },
            "microsoft_365": {},
        },
    )
    mailbox = service.create_mailbox(
        actor,
        actor.user_id,
        "gmail",
        "alerts@example.com",
        name="Gmail alerts",
        credential={
            "access_token": "existing",
            "refresh_token": "refresh",
            "expires_at": now + 3600,
        },
    )

    result = service.list_mailbox_folders(actor, mailbox.id)

    assert result["folders"] == [
        {"id": "INBOX", "name": "Inbox"},
        {"id": "Label_1", "name": "Operations"},
        {"id": "SENT", "name": "Sent"},
    ]
    assert result["selected"] == "INBOX"
    assert result["username"] == ""


def test_microsoft_folder_discovery_returns_root_mail_folders(tmp_path):
    now = 2_000_000_000
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    actor = user(database)
    service = MailboxConnectionService(
        database,
        http=MicrosoftHTTP(),
        clock=lambda: now,
        oauth_applications={
            "gmail": {},
            "microsoft_365": {
                "client_id": "client",
                "client_secret": "secret",
                "redirect_uri": "https://nowlert.example/ui/",
                "tenant_id": "organizations",
            },
        },
    )
    mailbox = service.create_mailbox(
        actor,
        actor.user_id,
        "microsoft_365",
        "alerts@example.com",
        name="Microsoft alerts",
        credential={
            "access_token": "graph-access",
            "refresh_token": "graph-refresh",
            "expires_at": now + 3600,
        },
    )

    result = service.list_mailbox_folders(actor, mailbox.id)

    assert result["folders"] == [
        {"id": "folder-inbox", "name": "Inbox"},
        {"id": "folder-ops", "name": "Operations"},
    ]
    assert result["selected"] == "folder-inbox"


def test_imap_folder_discovery_and_edit_rotates_credentials_without_exposure(tmp_path):
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    actor = user(database)
    service = MailboxConnectionService(
        database,
        imap_ssl_factory=EditableIMAP,
    )
    mailbox = service.create_mailbox(
        actor,
        actor.user_id,
        "imap",
        "alerts@example.com",
        name="IMAP alerts",
        settings={
            "host": "imap.example.invalid",
            "port": 993,
            "security": "ssl",
        },
        credential={
            "username": "edited@example.com",
            "password": "new-password",
        },
    )

    folders = service.list_mailbox_folders(actor, mailbox.id)
    assert folders["folders"] == [
        {"id": "INBOX", "name": "INBOX"},
        {"id": "Alerts", "name": "Alerts"},
    ]
    assert folders["username"] == "edited@example.com"

    service.store.update_mailbox_connection(
        actor,
        mailbox.id,
        connection_state="healthy",
        sync_cursor='{"uidvalidity":"777","last_uid":42}',
    )
    updated = service.update_mailbox(
        actor,
        mailbox.id,
        name="Edited IMAP",
        settings={"folder": "Alerts"},
        credential={
            "username": "edited@example.com",
            "password": "new-password",
        },
    )

    assert updated.name == "Edited IMAP"
    assert updated.settings["folder"] == "Alerts"
    assert updated.sync_cursor == ""
    assert updated.connection_state == "healthy"

    secret_id = service.store.mailbox_secret_id(actor, mailbox.id)
    secret = json.loads(service.secrets.resolve(actor, secret_id).decode("utf-8"))
    assert secret == {
        "password": "new-password",
        "username": "edited@example.com",
    }
    public = PlatformAPI._email_mailbox(updated)
    assert "credential" not in public
    assert "password" not in json.dumps(public)


def test_gmail_folder_change_resets_cursor_and_filters_incremental_history(tmp_path):
    now = 2_000_000_000
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    actor = user(database)
    http = GmailHTTP()
    service = MailboxConnectionService(
        database,
        http=http,
        clock=lambda: now,
        oauth_applications={
            "gmail": {
                "client_id": "client",
                "client_secret": "secret",
                "redirect_uri": "https://nowlert.example/ui/",
            },
            "microsoft_365": {},
        },
    )
    mailbox = service.create_mailbox(
        actor,
        actor.user_id,
        "gmail",
        "alerts@example.com",
        credential={
            "access_token": "existing",
            "refresh_token": "refresh",
            "expires_at": now + 3600,
        },
    )
    service.store.update_mailbox_connection(
        actor,
        mailbox.id,
        connection_state="healthy",
        sync_cursor="99",
    )

    updated = service.update_mailbox(
        actor,
        mailbox.id,
        settings={"label": "Label_1"},
    )

    assert updated.settings["label"] == "Label_1"
    assert updated.sync_cursor == ""

    service.store.update_mailbox_connection(
        actor,
        mailbox.id,
        connection_state="healthy",
        sync_cursor="100",
    )
    service.sync_mailbox(actor, mailbox.id)
    history_call = next(call for call in http.calls if call[1].endswith("/history"))
    assert history_call[2]["params"]["labelId"] == "Label_1"


def test_transient_sync_failure_stays_retryable_without_losing_credentials(tmp_path):
    class OfflineIMAP:
        def __init__(self, *_args, **_kwargs):
            raise OSError("temporary network failure")

    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    actor = user(database)
    service = MailboxConnectionService(
        database,
        imap_ssl_factory=OfflineIMAP,
    )
    mailbox = service.create_mailbox(
        actor,
        actor.user_id,
        "imap",
        "alerts@example.com",
        name="IMAP alerts",
        settings={
            "host": "imap.example.invalid",
            "port": 993,
            "security": "ssl",
            "folder": "INBOX",
        },
        credential={
            "username": "alerts@example.com",
            "password": "private-password",
        },
    )
    service.store.update_mailbox_connection(
        actor,
        mailbox.id,
        connection_state="healthy",
    )

    with pytest.raises(MailboxConnectionError) as raised:
        service.sync_mailbox(actor, mailbox.id)

    assert raised.value.code == "provider_unreachable"
    mailbox = service.store.get_mailbox(actor, mailbox.id)
    assert mailbox.connection_state == "degraded"
    assert mailbox.last_error_code == "provider_unreachable"
    assert mailbox.secret_configured is True


def test_background_sync_retries_existing_transient_error_but_not_auth_error(tmp_path):
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    actor = user(database)
    service = MailboxConnectionService(database)

    transient = service.create_mailbox(
        actor,
        actor.user_id,
        "imap",
        "transient@example.com",
        name="Transient",
        settings={
            "host": "imap.example.invalid",
            "port": 993,
            "security": "ssl",
            "folder": "INBOX",
        },
        credential={"username": "transient@example.com", "password": "secret"},
    )
    fatal = service.create_mailbox(
        actor,
        actor.user_id,
        "imap",
        "fatal@example.com",
        name="Fatal",
        settings={
            "host": "imap.example.invalid",
            "port": 993,
            "security": "ssl",
            "folder": "INBOX",
        },
        credential={"username": "fatal@example.com", "password": "secret"},
    )

    service.store.update_mailbox_connection(
        actor,
        transient.id,
        connection_state="error",
        error_code="provider_unreachable",
        safe_error="IMAP mailbox could not be connected",
    )
    service.store.update_mailbox_connection(
        actor,
        fatal.id,
        connection_state="error",
        error_code="authentication_required",
        safe_error="IMAP authentication failed",
    )

    attempted = []

    def fake_sync(sync_actor, mailbox_id, **_options):
        attempted.append((sync_actor.user_id, mailbox_id))
        return MailboxSyncSummary(
            mailbox_id=mailbox_id,
            provider="imap",
            observed=0,
            created=0,
            duplicates=0,
            cursor_changed=False,
            last_sync_at=1,
        )

    service.sync_mailbox = fake_sync

    summaries = service.sync_ready_mailboxes()

    assert [item.mailbox_id for item in summaries] == [transient.id]
    assert attempted == [(actor.user_id, transient.id)]


def test_authentication_failure_remains_error_and_requires_user_action(tmp_path):
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    actor = user(database)
    service = MailboxConnectionService(database)
    mailbox = service.create_mailbox(
        actor,
        actor.user_id,
        "imap",
        "alerts@example.com",
        name="IMAP alerts",
        settings={
            "host": "imap.example.invalid",
            "port": 993,
            "security": "ssl",
            "folder": "INBOX",
        },
        credential={"username": "alerts@example.com", "password": "secret"},
    )

    service._connection_failure(
        actor,
        mailbox,
        MailboxConnectionError(
            "authentication_required",
            "IMAP authentication failed",
        ),
    )

    mailbox = service.store.get_mailbox(actor, mailbox.id)
    assert mailbox.connection_state == "error"
    assert mailbox.last_error_code == "authentication_required"


def test_routine_sync_does_not_publish_connecting_state(tmp_path):
    now = 2_000_000_000
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    actor = user(database)
    service = MailboxConnectionService(
        database,
        http=GmailHTTP(),
        clock=lambda: now,
        oauth_applications={
            "gmail": {
                "client_id": "client",
                "client_secret": "secret",
                "redirect_uri": "https://nowlert.example/ui/",
            },
            "microsoft_365": {},
        },
    )
    mailbox = service.create_mailbox(
        actor,
        actor.user_id,
        "gmail",
        "alerts@example.com",
        name="Gmail alerts",
        credential={
            "access_token": "existing",
            "refresh_token": "refresh",
            "expires_at": now + 3600,
        },
    )
    service.store.update_mailbox_connection(
        actor,
        mailbox.id,
        connection_state="healthy",
    )

    states = []
    original_update = service.store.update_mailbox_connection

    def recording_update(*args, **kwargs):
        if kwargs.get("connection_state"):
            states.append(kwargs["connection_state"])
        return original_update(*args, **kwargs)

    service.store.update_mailbox_connection = recording_update

    service.sync_mailbox(actor, mailbox.id)

    assert "connecting" not in states
    assert states[-1] == "healthy"
    assert service.store.get_mailbox(actor, mailbox.id).connection_state == "healthy"


def test_mailbox_sync_scheduler_runs_immediately_on_fast_background_thread():
    class RecordingService:
        def __init__(self):
            self.calls = 0
            self.called = __import__("threading").Event()

        def sync_ready_mailboxes(self):
            self.calls += 1
            self.called.set()
            return []

    service = RecordingService()
    scheduler = MailboxSyncScheduler(object(), service=service)

    assert scheduler.interval_seconds == 5

    scheduler.start()
    try:
        assert service.called.wait(1)
        assert service.calls == 1
        assert scheduler._thread is not None
        assert scheduler._thread.daemon is True
        assert scheduler._thread.name == "nowlert-email-mailboxes"
    finally:
        scheduler.stop()


def test_mailbox_sync_scheduler_clamps_interval_to_safe_bounds():
    service = type("Service", (), {"sync_ready_mailboxes": lambda self: []})()

    assert (
        MailboxSyncScheduler(
            object(),
            interval_seconds=1,
            service=service,
        ).interval_seconds
        == 5
    )
    assert (
        MailboxSyncScheduler(
            object(),
            interval_seconds=7200,
            service=service,
        ).interval_seconds
        == 3600
    )




class RacingGmailHTTP(GmailHTTP):
    """Gmail whose mailbox moves on between the history and profile reads."""

    def __init__(self):
        super().__init__()
        self.profile_calls = 0
        self.order = []

    def get(self, url, **kwargs):
        if url.endswith("/profile"):
            self.profile_calls += 1
            self.order.append("profile")
            self.calls.append(("get", url, kwargs))
            # A new message arrives after the first read; later reads see a
            # newer checkpoint than the one the history response described.
            return Response(payload={"historyId": str(100 + 100 * (self.profile_calls - 1))})
        if url.endswith("/messages"):
            self.order.append("list")
        if url.endswith("/history"):
            self.order.append("history")
            self.calls.append(("get", url, kwargs))
            return Response(
                payload={
                    "historyId": "150",
                    "history": [
                        {"id": "101", "messagesAdded": [{"message": {"id": "gmail-message-1"}}]}
                    ],
                }
            )
        return super().get(url, **kwargs)


def _gmail_service(tmp_path, http):
    now = 2_000_000_000
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    actor = user(database)
    service = MailboxConnectionService(
        database,
        http=http,
        clock=lambda: now,
        oauth_applications={
            "gmail": {
                "client_id": "client",
                "client_secret": "secret",
                "redirect_uri": "https://nowlert.example/ui/",
            },
            "microsoft_365": {},
        },
    )
    mailbox = service.create_mailbox(
        actor,
        actor.user_id,
        "gmail",
        "alerts@example.com",
        credential={
            "access_token": "existing",
            "refresh_token": "refresh",
            "expires_at": now + 3600,
        },
    )
    service.store.update_mailbox_connection(
        actor, mailbox.id, connection_state="healthy", sync_cursor=""
    )
    return service, actor, mailbox


def test_gmail_initial_sync_takes_checkpoint_before_listing_messages(tmp_path):
    http = RacingGmailHTTP()
    service, actor, mailbox = _gmail_service(tmp_path, http)
    service.sync_mailbox(actor, mailbox.id)
    assert http.order.index("profile") < http.order.index("list")
    assert service.store.get_mailbox(actor, mailbox.id).sync_cursor == "100"


def test_gmail_incremental_sync_advances_to_history_snapshot_not_a_later_profile(tmp_path):
    http = RacingGmailHTTP()
    service, actor, mailbox = _gmail_service(tmp_path, http)
    service.store.update_mailbox_connection(
        actor, mailbox.id, connection_state="healthy", sync_cursor="100"
    )
    summary = service.sync_mailbox(actor, mailbox.id)
    assert summary.observed == 1
    # A message that arrived after the history response (historyId 150) must
    # still be returned by the next history read, so the cursor is 150, not
    # whatever the profile reports afterwards.
    assert service.store.get_mailbox(actor, mailbox.id).sync_cursor == "150"
    assert http.profile_calls == 0


def test_gmail_sync_limit_does_not_skip_history_records(tmp_path):
    class LimitedHTTP(RacingGmailHTTP):
        def get(self, url, **kwargs):
            if url.endswith("/history"):
                self.calls.append(("get", url, kwargs))
                return Response(
                    payload={
                        "historyId": "500",
                        "history": [
                            {"id": "101", "messagesAdded": [{"message": {"id": "gmail-message-1"}}]},
                            {"id": "102", "messagesAdded": [{"message": {"id": "gmail-message-2"}}]},
                            {"id": "103", "messagesAdded": [{"message": {"id": "gmail-message-3"}}]},
                        ],
                    }
                )
            if url.endswith("/messages/gmail-message-2") or url.endswith("/messages/gmail-message-3"):
                response = super().get(url.rsplit("-", 1)[0] + "-1", **kwargs)
                payload = dict(response._payload)
                number = url[-1]
                payload["id"] = "gmail-message-" + number
                payload["payload"] = {
                    "headers": [
                        {"name": "Message-ID", "value": f"<gmail-message-{number}@example.invalid>"},
                        {"name": "From", "value": "Monitor <monitor@example.invalid>"},
                        {"name": "To", "value": "alerts@example.com"},
                        {"name": "Subject", "value": f"Message {number}"},
                    ]
                }
                return Response(payload=payload)
            return super().get(url, **kwargs)

    http = LimitedHTTP()
    service, actor, mailbox = _gmail_service(tmp_path, http)
    service.update_mailbox(actor, mailbox.id, settings={"max_messages_per_sync": 2})
    service.store.update_mailbox_connection(
        actor, mailbox.id, connection_state="healthy", sync_cursor="100"
    )
    summary = service.sync_mailbox(actor, mailbox.id)
    assert summary.observed == 2
    # Only records 101 and 102 were consumed, so record 103 is read next time.
    assert service.store.get_mailbox(actor, mailbox.id).sync_cursor == "102"



def test_background_sync_audits_new_mail_and_error_changes_not_every_poll(tmp_path):
    class ScriptedHTTP(RacingGmailHTTP):
        mode = "empty"

        def get(self, url, **kwargs):
            if url.endswith("/history"):
                self.calls.append(("get", url, kwargs))
                if self.mode == "empty":
                    return Response(payload={"historyId": "150", "history": []})
                if self.mode == "failing":
                    return Response(status_code=500, payload={})
            return super().get(url, **kwargs)

    def sync_audit_rows(service):
        with service.store.database.connect() as connection:
            return connection.execute(
                "SELECT outcome FROM audit_events WHERE action = 'email.mailbox.sync' ORDER BY id"
            ).fetchall()

    http = ScriptedHTTP()
    service, actor, mailbox = _gmail_service(tmp_path, http)
    service.store.update_mailbox_connection(
        actor, mailbox.id, connection_state="healthy", sync_cursor="100"
    )
    before = len(sync_audit_rows(service))

    service.sync_ready_mailboxes()
    service.sync_ready_mailboxes()
    assert len(sync_audit_rows(service)) == before  # empty polls: no rows

    service.sync_mailbox(actor, mailbox.id)
    assert len(sync_audit_rows(service)) == before + 1  # manual sync: always

    http.mode = "failing"
    service.sync_ready_mailboxes()
    service.sync_ready_mailboxes()
    service.sync_ready_mailboxes()
    rows = sync_audit_rows(service)
    assert [row[0] for row in rows[before + 1:]] == ["failed"]  # first failure only

    http.mode = "mail"
    service.sync_ready_mailboxes()
    rows = sync_audit_rows(service)
    assert [row[0] for row in rows[before + 1:]] == ["failed", "success"]  # new mail



@pytest.mark.parametrize(
    ("payload", "code"),
    [
        ({"error": "invalid_grant"}, "authentication_required"),
        ({"error": "invalid_request"}, "provider_request_failed"),
    ],
)
def test_revoked_refresh_token_needs_reconnect_instead_of_endless_retries(
    tmp_path, payload, code
):
    class RevokedTokenHTTP(RacingGmailHTTP):
        def post(self, url, **kwargs):
            if (kwargs.get("data") or {}).get("grant_type") == "refresh_token":
                self.calls.append(("post", url, kwargs))
                return Response(status_code=400, payload=payload)
            return super().post(url, **kwargs)

    service, actor, _unused = _gmail_service(tmp_path, RevokedTokenHTTP())
    mailbox = service.create_mailbox(
        actor,
        actor.user_id,
        "gmail",
        "expired@example.com",
        credential={"access_token": "old", "refresh_token": "revoked", "expires_at": 0},
    )
    service.store.update_mailbox_connection(
        actor, _unused.id, connection_state="error", error_code="authentication_required"
    )
    service.store.update_mailbox_connection(
        actor, mailbox.id, connection_state="healthy", sync_cursor="100"
    )

    with pytest.raises(MailboxConnectionError) as raised:
        service.sync_mailbox(actor, mailbox.id)
    assert raised.value.code == code
    state = service.store.get_mailbox(actor, mailbox.id).connection_state
    if code == "authentication_required":
        assert state == "error"
        assert service.sync_ready_mailboxes() == []  # not retried every poll
    else:
        assert state == "degraded"


def test_provider_status_reports_an_unreadable_credential_file(tmp_path):
    # A client secret or certificate file that the deployment
    # named but Nowlert cannot read is shown in the provider status, with no
    # path or contents, instead of only a startup warning.
    from inputs.email_mailboxes import email_oauth_applications

    missing_secret = tmp_path / "private" / "gmail-client-secret"
    missing_certificate = tmp_path / "private" / "microsoft-certificate"
    applications = email_oauth_applications(
        environment={
            "NOWLERT_EMAIL_GMAIL_CLIENT_ID": "gmail-client",
            "NOWLERT_EMAIL_GMAIL_CLIENT_SECRET_FILE": str(missing_secret),
            "NOWLERT_EMAIL_GMAIL_REDIRECT_URI": "https://nowlert.example.com/ui/",
            "NOWLERT_EMAIL_MICROSOFT_CLIENT_ID": "microsoft-client",
            "NOWLERT_EMAIL_MICROSOFT_CERTIFICATE_FILE": str(missing_certificate),
            "NOWLERT_EMAIL_MICROSOFT_TENANT_ID": "tenant",
        }
    )
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    status = MailboxConnectionService(database, oauth_applications=applications).provider_status()

    assert status["gmail"]["configured"] is False
    assert status["gmail"]["issue"] == "credential_file_unreadable"
    assert status["microsoft_365"]["configured"] is False
    assert status["microsoft_365"]["issue"] == "credential_file_unreadable"
    assert "issue" not in status["imap"]
    encoded = json.dumps(status)
    assert str(tmp_path) not in encoded and "private" not in encoded


def test_provider_status_has_no_issue_when_the_credential_file_is_readable(tmp_path):
    from inputs.email_mailboxes import email_oauth_applications

    secret = tmp_path / "gmail-client-secret"
    secret.write_text("file-secret\n", encoding="utf-8")
    applications = email_oauth_applications(
        environment={
            "NOWLERT_EMAIL_GMAIL_CLIENT_ID": "gmail-client",
            "NOWLERT_EMAIL_GMAIL_CLIENT_SECRET_FILE": str(secret),
            "NOWLERT_EMAIL_GMAIL_REDIRECT_URI": "https://nowlert.example.com/ui/",
        }
    )
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    status = MailboxConnectionService(database, oauth_applications=applications).provider_status()

    assert status["gmail"]["configured"] is True
    assert "issue" not in status["gmail"]
    assert "file-secret" not in json.dumps(status)


TENANT_NOT_CONFIGURED = "Microsoft 365 tenant is not configured by the Nowlert administrator"


def _microsoft_service(database, tenant_id=None):
    application = {
        "client_id": "client",
        "client_secret": "secret",
        "redirect_uri": "https://nowlert.example/ui/",
    }
    if tenant_id is not None:
        application["tenant_id"] = tenant_id
    return MailboxConnectionService(
        database,
        oauth_applications={"gmail": {}, "microsoft_365": application},
    )


def test_a_new_microsoft_mailbox_needs_the_instance_tenant(tmp_path):
    # Without NOWLERT_EMAIL_MICROSOFT_TENANT_ID the provider reports not
    # configured, and creating a mailbox is refused the same way: there is
    # no "common" fallback, even when the request names a tenant.
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    actor = user(database)
    service = _microsoft_service(database)
    assert service.provider_status()["microsoft_365"]["configured"] is False
    for settings in ({"folder": "inbox"}, {"tenant": "common", "folder": "inbox"}):
        with pytest.raises(MailboxConnectionError) as refused:
            service.create_mailbox(
                actor, actor.user_id, "microsoft_365", "alerts@example.test",
                name="Alerts", settings=settings,
            )
        assert refused.value.code == "provider_not_configured"
        assert str(refused.value) == TENANT_NOT_CONFIGURED


def test_signing_in_needs_the_instance_tenant_but_a_stored_tenant_keeps_syncing(tmp_path):
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    actor = user(database)
    configured = _microsoft_service(database, tenant_id="organizations")
    mailbox = configured.create_mailbox(
        actor, actor.user_id, "microsoft_365", "alerts@example.test",
        name="Alerts", settings={"folder": "inbox"},
    )
    assert mailbox.settings["tenant"] == "organizations"
    # The instance tenant is removed later: a new sign-in is refused...
    unset = _microsoft_service(database)
    with pytest.raises(MailboxConnectionError) as refused:
        unset.oauth_start(actor, mailbox.id)
    assert refused.value.code == "provider_not_configured"
    assert str(refused.value) == TENANT_NOT_CONFIGURED
    # ...but the stored tenant is kept, so token refresh and sync still use it.
    stored = unset.store.get_mailbox(actor, mailbox.id)
    assert stored.settings["tenant"] == "organizations"
    credentials = unset._credentials(actor, stored)
    credentials = {**credentials, **unset._oauth_application("microsoft_365", credentials)}
    assert unset.microsoft._token_url(stored, credentials) == (
        "https://login.microsoftonline.com/organizations/oauth2/v2.0/token"
    )
