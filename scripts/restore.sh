#!/usr/bin/env bash
# Restores the bot's database from a backup (docs/OPERATIONS.md, "Restore").
#
#   scripts/restore.sh ak-notifier-2026-12-17.sqlite   one of the backups in data/backups
#   scripts/restore.sh ~/ak-notifier-2026-12-17.sqlite a backup file from anywhere
#
# It checks the file, then restarts the bot, which swaps it in. The database
# it replaces is kept as data/ak-notifier.db.before-restore-<time>. It only
# touches its own Docker project ("ak-notifier") and data/ here.

set -euo pipefail

usage() { sed -n '2,9s/^# \{0,1\}//p' "$0"; }
say() { printf '%s\n' "$*"; }
fail() {
  printf '\nrestore: %s\n' "$*" >&2
  exit 1
}

case ${1:-} in
  -h | --help)
    usage
    exit 0
    ;;
  -*) fail "unknown option: $1 (try --help)" ;;
  '')
    usage
    exit 2
    ;;
esac
[[ $# -eq 1 ]] || fail 'Give one backup (try --help).'

given=$1
here=$PWD
cd "$(dirname "$0")/.."
repo=$PWD

PROJECT=ak-notifier
HEALTH_WAIT_SECONDS=${AK_HEALTH_WAIT_SECONDS:-120}
compose() { docker compose --project-name "$PROJECT" "$@"; }

export AK_UID=${SUDO_UID:-$(id -u)} AK_GID=${SUDO_GID:-$(id -g)}

# The bot's container sees only data/, as /data. A file from elsewhere is
# copied in for the check, and the copy removed after.
if [[ $given != */* && -f data/backups/$given ]]; then
  inside=/data/backups/$given
else
  [[ $given == /* ]] || given=$here/$given
  [[ -f $given ]] || fail "There's no backup file at $1."
  mkdir -p data
  upload=data/.restore-upload.sqlite
  trap 'rm -f "$repo/$upload"' EXIT
  cp -- "$given" "$upload"
  if [[ $EUID -eq 0 ]]; then chown "$AK_UID:$AK_GID" "$upload"; fi
  inside=/$upload
fi

if [[ -z $(compose ps -q --status running bot 2>/dev/null) ]]; then
  compose run --rm --no-deps -T bot node dist/cli/restore.js "$inside" ||
    fail 'Nothing was changed.'
  say ''
  say 'The bot is not running. Start it with scripts/deploy.sh: it swaps the backup in as it starts.'
  exit 0
fi

compose exec -T bot node dist/cli/restore.js "$inside" ||
  fail 'Nothing was changed: the bot carries on as it was.'

say ''
say 'Restarting the bot to swap it in.'
compose restart bot
container=$(compose ps -q bot)
waited=0
health=starting
while ((waited < HEALTH_WAIT_SECONDS)); do
  health=$(docker inspect --format '{{.State.Health.Status}}' "$container" 2>/dev/null || echo gone)
  [[ $health == healthy ]] && break
  sleep 3
  waited=$((waited + 3))
done
if [[ $health != healthy ]]; then
  say "The bot is $health. Its last log lines:"
  compose logs --no-color --tail 30 bot || true
  fail 'The bot did not come back healthy. See docs/OPERATIONS.md, "Restore".'
fi
say 'Restored, and the bot is healthy. It DMs you what it picked up.'
say 'The database it replaced is kept in data/ as ak-notifier.db.before-restore-<time>.'
