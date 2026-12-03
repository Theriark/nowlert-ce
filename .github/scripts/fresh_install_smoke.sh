#!/usr/bin/env bash
# Follow the README quick start in a throwaway copy and check that Nowlert
# starts with an empty secrets/ folder (Gate 2 finding H-1).
#
# Usage: fresh_install_smoke.sh <image>
# Runs in its own Compose project, directory and host ports; it never touches
# another deployment. Prints the container log and exits non-zero when the
# service does not become healthy.
set -euo pipefail

IMAGE="${1:?image tag required}"
SOURCE="$(cd "$(dirname "$0")/../.." && pwd)"
WORK="$(mktemp -d)"
PROJECT="nowlert-fresh-install-$$"
HTTP_PORT="${FRESH_INSTALL_HTTP_PORT:-28080}"
SMTP_PORT="${FRESH_INSTALL_SMTP_PORT:-28025}"

cleanup() {
  (cd "$WORK" && docker compose -p "$PROJECT" -f compose.production.yaml down -v --remove-orphans >/dev/null 2>&1) || true
  rm -rf "$WORK"
}
trap cleanup EXIT

# The files a fresh clone has (README step 1).
cp "$SOURCE/compose.production.yaml" "$SOURCE/.env.example" "$WORK/"
mkdir -p "$WORK/config"
cp "$SOURCE/config/config.example.yaml" "$WORK/config/"
cd "$WORK"

cp .env.example .env
cp config/config.example.yaml config/config.yaml
mkdir -p logs/emails secrets state external-backups
chmod 600 .env config/config.yaml
chmod 700 logs logs/emails secrets state external-backups
{
  echo "NOWLERT_UID=$(id -u)"
  echo "NOWLERT_GID=$(id -g)"
  echo "NOWLERT_IMAGE=$IMAGE"
  echo "NOWLERT_HTTP_PORT=$HTTP_PORT"
  echo "NOWLERT_SMTP_PORT=$SMTP_PORT"
} >> .env
echo "secrets/ contents: $(ls -A secrets | wc -l) file(s)"

# README step 2 (the image is the one CI just built, so no pull).
docker compose -p "$PROJECT" -f compose.production.yaml config >/dev/null
docker compose -p "$PROJECT" -f compose.production.yaml up -d

healthy=0
for _ in $(seq 1 45); do
  state="$(docker compose -p "$PROJECT" -f compose.production.yaml ps -a --format '{{.State}}' | head -1)"
  if [ "$state" != "running" ] && [ -n "$state" ]; then
    echo "container state: $state"
    break
  fi
  if curl -fsS "http://127.0.0.1:${HTTP_PORT}/api/health" >/dev/null 2>&1; then
    healthy=1
    break
  fi
  sleep 2
done

echo "----- startup log -----"
# The first-run setup token is printed on the line after its prompt; mask it
# so a CI log never shows one, even for this throwaway container.
docker compose -p "$PROJECT" -f compose.production.yaml logs --no-color --tail 80 2>&1 \
  | awk 'mask { sub(/\|.*/, "| <setup token masked>"); mask = 0 } /single-use setup token:/ { mask = 1 } { print }' \
  || true
echo "-----------------------"
if [ "$healthy" != 1 ]; then
  echo "::error::Fresh install did not start (README quick start, empty secrets/)"
  exit 1
fi
echo "Fresh install is healthy: GET /api/health answered on port ${HTTP_PORT}"
