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

# compose.production.yaml names its container "nowlert-ce". The throwaway run
# gets its own container name through an override file, so it can never clash
# with (or replace) a Nowlert container already running on the host.
compose() {
  docker compose -p "$PROJECT" -f compose.production.yaml -f fresh-install.override.yaml "$@"
}

cleanup() {
  (cd "$WORK" && compose down -v --remove-orphans >/dev/null 2>&1) || true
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

cat > fresh-install.override.yaml <<OVERRIDE
services:
  nowlert-ce:
    container_name: "$PROJECT"
OVERRIDE
resolved_name="$(compose config --format json | python3 -c 'import json,sys; print(json.load(sys.stdin)["services"]["nowlert-ce"]["container_name"])')"
if [ "$resolved_name" != "$PROJECT" ]; then
  echo "::error::throwaway container name is $resolved_name, expected $PROJECT"
  exit 1
fi
echo "throwaway container name: $resolved_name"

# README step 2 (the image is the one CI just built, so no pull).
compose config >/dev/null
compose up -d

healthy=0
for _ in $(seq 1 45); do
  state="$(compose ps -a --format '{{.State}}' | head -1)"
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
compose logs --no-color --tail 80 2>&1 \
  | awk 'mask { sub(/\|.*/, "| <setup token masked>"); mask = 0 } /single-use setup token:/ { mask = 1 } { print }' \
  || true
echo "-----------------------"
if [ "$healthy" != 1 ]; then
  echo "::error::Fresh install did not start (README quick start, empty secrets/)"
  exit 1
fi
echo "Fresh install is healthy: GET /api/health answered on port ${HTTP_PORT}"
