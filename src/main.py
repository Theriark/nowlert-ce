"""
Nowlert

main.py

Application entry point.

Starts the application and initializes all
core components.
"""

from __future__ import annotations

import signal
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from threading import Event

from config import config
from dispatcher import Dispatcher
from inputs.http import HTTPInput
from inputs.http_matrix_parity import install as install_http_matrix_parity
from inputs.email_mailboxes import MailboxSyncScheduler, email_oauth_applications
from inputs.smtp import SMTPInput
from logger import log
from router import Router
from storage.runtime import initialize_state
from storage.bootstrap import BootstrapStore
from storage.default_routes import seed_missing_default_routes
from storage.routes import deduplicate_route_names
from storage.backup_scheduler import BackupScheduler
from storage.housekeeping_scheduler import HousekeepingScheduler
from version import APP_NAME, VERSION


CONFIG_FILE = Path(__file__).resolve().parent.parent / "config" / "config.yaml"


def main() -> int:
    """
    Application entry point.
    """

    log.info("")
    log.info("========================================")
    log.info("%s %s", APP_NAME, VERSION)
    log.info("========================================")
    log.info("Starting application...")
    log.info("")

    smtp = None
    http = None
    backup_scheduler = None
    housekeeping_scheduler = None
    mailbox_sync_scheduler = None
    shutdown_requested = Event()

    def request_shutdown(signum, _frame):
        signal_name = signal.Signals(signum).name
        log.info("Shutdown requested by %s.", signal_name)
        shutdown_requested.set()

    signal.signal(signal.SIGTERM, request_shutdown)
    signal.signal(signal.SIGINT, request_shutdown)

    try:

        install_http_matrix_parity()

        state_database = initialize_state(config, config_path=CONFIG_FILE)

        if state_database is not None:

            renamed_routes = deduplicate_route_names(state_database)
            if renamed_routes:
                log.info(
                    "Renamed %d route(s) whose name repeated an older route's name.",
                    len(renamed_routes),
                )

            seed_missing_default_routes(state_database)

            log.info(
                "Platform state initialized (schema %s).",
                state_database.schema_version,
            )

            bootstrap = BootstrapStore(state_database).rotate_for_startup()
            if bootstrap is not None:
                expires = datetime.fromtimestamp(
                    bootstrap.expires_at,
                    tz=timezone.utc,
                ).isoformat()
                print("", flush=True)
                print("SECURE FIRST-RUN SETUP REQUIRED", flush=True)
                print(
                    "Open the Nowlert WebUI over HTTPS and enter this "
                    "single-use setup token:",
                    flush=True,
                )
                print(bootstrap.token, flush=True)
                print(f"Token expires at {expires}.", flush=True)
                print(
                    "It rotates when Nowlert restarts until an administrator exists.",
                    flush=True,
                )
                print("", flush=True)

        dispatcher = Dispatcher()

        # Router initialization performs the one-way resource migration and
        # applies database-backed runtime settings before background services
        # read regional or backup scheduling values.
        router = Router(state_database) if state_database is not None else Router()

        if state_database is not None:
            backup_scheduler = BackupScheduler(
                state_database,
                config,
                config_path=CONFIG_FILE,
            )
            backup_scheduler.start()
            housekeeping_scheduler = HousekeepingScheduler(state_database, config)
            housekeeping_scheduler.start()
            mailbox_sync_scheduler = MailboxSyncScheduler(
                state_database,
                oauth_applications=email_oauth_applications(config),
            )
            mailbox_sync_scheduler.start()

        smtp = SMTPInput(
            dispatcher=dispatcher,
            router=router,
        )

        smtp.start()

        http_arguments = {
            "dispatcher": dispatcher,
            "router": router,
        }
        if state_database is not None:
            http_arguments["platform_database"] = state_database
        http = HTTPInput(**http_arguments)

        http.start()

        #
        # Keep the application alive
        #

        while not shutdown_requested.is_set():

            time.sleep(1)

    except KeyboardInterrupt:

        log.info("Shutdown requested by user.")

    except Exception:

        log.exception("Unhandled exception.")

        return 1

    finally:

        if mailbox_sync_scheduler is not None:

            mailbox_sync_scheduler.stop()

        if housekeeping_scheduler is not None:

            housekeeping_scheduler.stop()

        if backup_scheduler is not None:

            backup_scheduler.stop()

        if http is not None:

            http.stop()

        if smtp is not None:

            smtp.stop()

    log.info("%s stopped.", APP_NAME)

    return 0


if __name__ == "__main__":

    sys.exit(main())
