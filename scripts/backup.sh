#!/usr/bin/env bash
# Backs up the bot's database now, into data/backups (docs/OPERATIONS.md).
# The bot also does this by itself every night at 3:30 AM and keeps the last 14.
#
#   scripts/backup.sh          back up now
#   scripts/backup.sh --list   list the backups kept
#
# It only touches its own Docker project ("ak-notifier") and data/ here.

set -euo pipefail

cd "$(dirname "$0")/.."

compose() { docker compose --project-name ak-notifier "$@"; }

export AK_UID=${SUDO_UID:-$(id -u)} AK_GID=${SUDO_GID:-$(id -g)}

if [[ -n $(compose ps -q --status running bot 2>/dev/null) ]]; then
  exec docker compose --project-name ak-notifier exec -T bot node dist/cli/backup.js "$@"
fi
exec docker compose --project-name ak-notifier run --rm --no-deps -T bot node dist/cli/backup.js "$@"
