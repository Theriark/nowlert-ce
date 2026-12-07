"""UI walk UI-EN-13: a mailbox whose folder scan the provider refuses (the
API answers 502) no longer shows Healthy: the failure is recorded on the
mailbox like a synchronization failure, with its safe code and message.
Folders tried with unsaved settings leave the saved mailbox's state alone.
Only fake providers and neutral test names are used."""

from __future__ import annotations

import pytest

from inputs.email_mailboxes import MailboxConnectionError, MailboxConnectionService
from storage.database import Database
from test_email_mailbox_connections import FakeIMAP, user


class RefusingIMAP(FakeIMAP):
    def list(self, reference="", pattern="*"):
        return "NO", [b"server unavailable"]


def _mailbox(tmp_path, factory):
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    actor = user(database)
    service = MailboxConnectionService(database, imap_ssl_factory=factory)
    mailbox = service.create_mailbox(
        actor, actor.user_id, "imap", "alerts@example.com", name="Test mailbox",
        settings={"host": "imap.example.invalid", "port": 993, "security": "ssl"},
        credential={"username": "alerts@example.com", "password": "private-password"},
    )
    service.store.update_mailbox_connection(actor, mailbox.id, connection_state="healthy", clear_error=True)
    return service, actor, mailbox


def test_a_refused_folder_scan_marks_the_mailbox_unhealthy(tmp_path):
    service, actor, mailbox = _mailbox(tmp_path, RefusingIMAP)

    with pytest.raises(MailboxConnectionError) as error:
        service.list_mailbox_folders(actor, mailbox.id)

    assert error.value.code == "provider_request_failed"
    stored = service.store.get_mailbox(actor, mailbox.id)
    assert stored.connection_state == "degraded"
    assert stored.last_error_code == "provider_request_failed"


def test_folders_tried_with_unsaved_settings_leave_the_saved_state(tmp_path):
    service, actor, mailbox = _mailbox(tmp_path, RefusingIMAP)

    with pytest.raises(MailboxConnectionError):
        service.list_mailbox_folders(actor, mailbox.id, settings={"port": 1993})

    assert service.store.get_mailbox(actor, mailbox.id).connection_state == "healthy"


def test_a_working_folder_scan_keeps_the_mailbox_healthy(tmp_path):
    service, actor, mailbox = _mailbox(tmp_path, FakeIMAP)

    folders = service.list_mailbox_folders(actor, mailbox.id)

    assert folders["folders"][0]["id"] == "INBOX"
    assert service.store.get_mailbox(actor, mailbox.id).connection_state == "healthy"


class StrictListIMAP(FakeIMAP):
    """A server that, like Gmail, refuses a LIST whose empty reference is not
    quoted: imaplib sends the arguments as they are, so "" became "LIST  %"."""

    def list(self, reference='""', pattern="*"):
        import imaplib

        if reference != '""':
            raise imaplib.IMAP4.error("LIST command error: BAD [b'Could not parse command']")
        return super().list(reference, pattern)


def test_the_folder_scan_sends_a_quoted_empty_reference(tmp_path):
    # Re-walk UI-EN-13: the saved IMAP connection synchronized (Healthy) while
    # every folder scan failed with 502, because the reference was unquoted.
    service, actor, mailbox = _mailbox(tmp_path, StrictListIMAP)

    folders = service.list_mailbox_folders(actor, mailbox.id)

    assert folders["folders"][0]["id"] == "INBOX"
    assert service.store.get_mailbox(actor, mailbox.id).connection_state == "healthy"


class WrongPasswordIMAP(FakeIMAP):
    """imaplib raises IMAP4.error when LOGIN is answered NO."""

    def login(self, username, password):
        import imaplib

        raise imaplib.IMAP4.error("[AUTHENTICATIONFAILED] Invalid credentials (Failure)")


class DroppedIMAP(FakeIMAP):
    """The connection breaks during LOGIN (imaplib raises IMAP4.abort)."""

    def login(self, username, password):
        import imaplib

        raise imaplib.IMAP4.abort("socket error: EOF")


def test_a_refused_imap_sign_in_asks_for_the_password_not_the_server(tmp_path):
    # #746 Test Engineer F-1: a wrong password was reported as an unreachable
    # server, so the dialog and the card pointed at the wrong fix.
    service, actor, mailbox = _mailbox(tmp_path, WrongPasswordIMAP)

    with pytest.raises(MailboxConnectionError) as error:
        service.list_mailbox_folders(actor, mailbox.id)

    assert error.value.code == "authentication_required"
    stored = service.store.get_mailbox(actor, mailbox.id)
    assert stored.last_error_code == "authentication_required"


def test_a_broken_connection_during_sign_in_is_still_unreachable(tmp_path):
    service, actor, mailbox = _mailbox(tmp_path, DroppedIMAP)

    with pytest.raises(MailboxConnectionError) as error:
        service.list_mailbox_folders(actor, mailbox.id)

    assert error.value.code == "provider_unreachable"


def test_a_socket_error_is_still_unreachable(tmp_path):
    def unreachable(*_args, **_kwargs):
        raise OSError("connection refused")

    service, actor, mailbox = _mailbox(tmp_path, unreachable)

    with pytest.raises(MailboxConnectionError) as error:
        service.list_mailbox_folders(actor, mailbox.id)

    assert error.value.code == "provider_unreachable"
