#!/usr/bin/env bash
# Reports each setting in .env as working, missing or rejected, without
# printing any of them. The same as npm run doctor, inside the bot's container.

set -euo pipefail

cd "$(dirname "$0")/.."

[[ -f .env ]] || {
  printf 'No .env yet. Run scripts/deploy.sh once to create it, then fill it in.\n' >&2
  exit 1
}

compose() { docker compose --project-name ak-notifier "$@"; }

export AK_UID=${SUDO_UID:-$(id -u)} AK_GID=${SUDO_GID:-$(id -g)}

if [[ -n $(compose ps -q --status running bot 2>/dev/null) ]]; then
  exec docker compose --project-name ak-notifier exec -T bot node dist/doctor.js
fi
exec docker compose --project-name ak-notifier run --rm --no-deps -T bot node dist/doctor.js
