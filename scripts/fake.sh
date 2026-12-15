#!/usr/bin/env bash
# Drives the test source inside the running bot, for the Phase 1 checks.
# scripts/fake.sh --help lists the commands.

set -euo pipefail

cd "$(dirname "$0")/.."

compose() { docker compose --project-name ak-notifier "$@"; }

export AK_UID=${SUDO_UID:-$(id -u)} AK_GID=${SUDO_GID:-$(id -g)}

if [[ -n $(compose ps -q --status running bot 2>/dev/null) ]]; then
  exec docker compose --project-name ak-notifier exec -T bot node dist/cli/fake.js "$@"
fi
printf 'The bot is not running, so this only changes its data. Start it with scripts/deploy.sh.\n' >&2
exec docker compose --project-name ak-notifier run --rm --no-deps -T bot node dist/cli/fake.js "$@"
