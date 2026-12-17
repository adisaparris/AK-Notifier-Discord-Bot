#!/usr/bin/env bash
# Installs or updates AK Notifier on this server. Run it from the repo folder:
#
#   scripts/deploy.sh             pull the latest code, rebuild, restart, check
#   scripts/deploy.sh --no-pull   the same, with the code as it is now
#
# It only touches its own Docker project ("ak-notifier"), its own image and
# the data/ folder here. It never stops, prunes or changes other containers,
# so Jellyfin is left alone. It never prints a value from .env.

set -euo pipefail

cd "$(dirname "$0")/.."

PROJECT=ak-notifier
REQUIRED_LIVE=(DISCORD_TOKEN DISCORD_GUILD_ID DISCORD_OWNER_ID)
HEALTH_WAIT_SECONDS=${AK_HEALTH_WAIT_SECONDS:-120}

say() { printf '%s\n' "$*"; }
step() { printf '\n== %s\n' "$*"; }
fail() {
  printf '\ndeploy: %s\n' "$*" >&2
  exit 1
}
compose() { docker compose --project-name "$PROJECT" "$@"; }

# The last value set for a key in .env, read without printing it.
setting() {
  local line value=''
  while IFS= read -r line || [[ -n $line ]]; do
    line=${line#"${line%%[![:space:]]*}"}
    [[ $line == "$1="* ]] || continue
    value=${line#*=}
  done <.env
  value=${value%$'\r'}
  value=${value#\"}
  value=${value%\"}
  value=${value#\'}
  value=${value%\'}
  printf '%s' "$value"
}

pull=true
for arg in "$@"; do
  case $arg in
    --no-pull) pull=false ;;
    -h | --help)
      sed -n '2,10s/^# \{0,1\}//p' "$0"
      exit 0
      ;;
    *) fail "unknown option: $arg (try --help)" ;;
  esac
done

step 'Checking tools'
command -v docker >/dev/null || fail 'Docker is not installed.'
docker compose version >/dev/null 2>&1 || fail 'Docker Compose v2 ("docker compose") is not available.'
docker info >/dev/null 2>&1 ||
  fail 'Cannot talk to Docker. Run this as a user in the docker group, or with sudo.'
say 'Docker and Compose are ready.'

# The data folder and .env belong to the person deploying, even under sudo.
AK_UID=${SUDO_UID:-$(id -u)}
AK_GID=${SUDO_GID:-$(id -g)}
export AK_UID AK_GID

if $pull; then
  step 'Getting the latest code'
  command -v git >/dev/null || fail 'git is not installed.'
  git_as_owner=(git)
  if [[ $EUID -eq 0 && -n ${SUDO_USER:-} ]]; then
    git_as_owner=(sudo -u "$SUDO_USER" git)
  fi
  before=$(cksum <scripts/deploy.sh)
  "${git_as_owner[@]}" pull --ff-only ||
    fail 'git pull failed. If you changed files here, undo or commit them, then try again.'
  say "Now at $("${git_as_owner[@]}" log -1 --format='%h %s')"
  # Bash keeps running the copy of this script it started with. If the
  # update changed it, run the new one instead, so its new steps happen now.
  if [[ $(cksum <scripts/deploy.sh) != "$before" ]]; then
    say 'This script changed in the update: running the new version.'
    exec bash scripts/deploy.sh --no-pull
  fi
fi

step 'Checking settings'
if [[ ! -f .env ]]; then
  cp .env.example .env
  chmod 600 .env
  [[ $EUID -eq 0 ]] && chown "$AK_UID:$AK_GID" .env
  say 'Created .env from .env.example. It is only readable by you.'
  say 'Fill it in (docs/SETUP.md, step 5), then run scripts/deploy.sh again.'
  exit 1
fi
chmod 600 .env 2>/dev/null || true

# Settings that .env.example gained since .env was made are added to the end
# of .env, with their notes and section headings, ready to fill in. Lines
# already in .env, even commented out, are left exactly as they are. Only
# names are printed.
added=()
new_lines=''
section=''      # the current section's heading, until one of its settings is added
note=''         # the comment lines just above a setting
gap=false       # a blank line came before the note
heading=false   # reading the lines of a section heading
last_added=false
while IFS= read -r line || [[ -n $line ]]; do
  if [[ $line == '# ----'* ]]; then
    section="$line"$'\n'
    heading=true
    note=''
  elif [[ -z ${line//[[:space:]]/} ]]; then
    heading=false
    note=''
    gap=true
  elif [[ $line == '#'* ]]; then
    if $heading; then section+="$line"$'\n'; else note+="$line"$'\n'; fi
  elif [[ $line =~ ^([A-Z][A-Z0-9_]*)= ]]; then
    key=${BASH_REMATCH[1]}
    if grep -Eq "^[[:space:]]*#?[[:space:]]*${key}=" .env; then
      last_added=false
    else
      [[ -n $section ]] && new_lines+=$'\n'"$section"
      if $gap || ! $last_added; then new_lines+=$'\n'; fi
      new_lines+="${note}${line}"$'\n'
      section=''
      added+=("$key")
      last_added=true
    fi
    note=''
    gap=false
  fi
done <.env.example
if ((${#added[@]} > 0)); then
  [[ -z $(tail -c1 .env) ]] || printf '\n' >>.env
  printf '%s' "$new_lines" >>.env
  chmod 600 .env
  [[ $EUID -eq 0 ]] && chown "$AK_UID:$AK_GID" .env
  say "Added new settings to the end of .env: ${added[*]}"
  say 'Fill in the ones you need (docs/SETUP.md, section 8). The rest can stay empty.'
fi
unset added new_lines section note gap heading last_added line key

# APP_SECRET encrypts the saved Spotify login. Made once, here, and never shown.
if [[ -z $(setting APP_SECRET) ]]; then
  secret=$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n')
  [[ ${#secret} -eq 64 ]] || fail 'Could not make APP_SECRET from /dev/urandom.'
  if grep -q '^APP_SECRET=[[:space:]]*$' .env; then
    sed -i "s/^APP_SECRET=[[:space:]]*$/APP_SECRET=${secret}/" .env
  else
    printf '\nAPP_SECRET=%s\n' "$secret" >>.env
  fi
  unset secret
  chmod 600 .env
  [[ $EUID -eq 0 ]] && chown "$AK_UID:$AK_GID" .env
  say 'Made APP_SECRET in .env (value not shown). Keep it: it unlocks the saved Spotify login.'
fi

mode=$(setting DISCORD_MODE)
mode=${mode:-live}
case $mode in
  live)
    missing=()
    for key in "${REQUIRED_LIVE[@]}"; do
      [[ -n $(setting "$key") ]] || missing+=("$key")
    done
    if ((${#missing[@]} > 0)); then
      fail "Missing in .env: ${missing[*]}. See docs/SETUP.md, step 5."
    fi
    say 'Discord settings are filled in (values not shown).'
    ;;
  offline) say 'DISCORD_MODE=offline: messages go to data/offline-discord.json, not Discord.' ;;
  *) fail 'DISCORD_MODE in .env must be live or offline.' ;;
esac

mkdir -p data
[[ $EUID -eq 0 ]] && chown -R "$AK_UID:$AK_GID" data

# A backup before the new version changes anything. Older versions have no
# backup command, and a bot that isn't running has nothing new to save.
if [[ -n $(compose ps -q --status running bot 2>/dev/null) ]] &&
  compose exec -T bot test -f dist/cli/backup.js 2>/dev/null; then
  step 'Backing up the database before the update'
  compose exec -T bot node dist/cli/backup.js ||
    say 'The backup failed. Carrying on: the nightly backups are in data/backups.'
fi

step 'Building'
compose build --pull bot

step 'Starting'
compose up -d bot

step "Waiting for the bot to report healthy (up to ${HEALTH_WAIT_SECONDS} s)"
container=$(compose ps -q bot)
[[ -n $container ]] || fail 'The bot container did not start. See: docker compose logs bot'
waited=0
health=starting
while ((waited < HEALTH_WAIT_SECONDS)); do
  health=$(docker inspect --format '{{.State.Health.Status}}' "$container" 2>/dev/null || echo gone)
  state=$(docker inspect --format '{{.State.Status}}' "$container" 2>/dev/null || echo gone)
  [[ $health == healthy ]] && break
  if [[ $state == restarting || $state == exited ]]; then
    health=$state
    break
  fi
  sleep 3
  waited=$((waited + 3))
done

if [[ $health != healthy ]]; then
  say "The bot is $health. Its last log lines:"
  compose logs --no-color --tail 30 bot || true
  fail 'The bot did not start properly. Run scripts/doctor.sh to check the settings.'
fi
say 'Healthy.'

step 'Checking settings with Discord'
compose exec -T bot node dist/doctor.js || true

step 'After a reboot'
# Read-only: whether Docker starts with the server. The bot's container has
# "restart: unless-stopped", so Docker brings it back if Docker itself starts.
on_boot=unknown
if command -v systemctl >/dev/null 2>&1; then
  on_boot=no
  for unit in docker.service snap.docker.dockerd.service; do
    if [[ $(systemctl is-enabled "$unit" 2>/dev/null) == enabled ]]; then
      on_boot=yes
    fi
  done
fi
case $on_boot in
  yes) say 'Docker starts with the server, and brings the bot back by itself.' ;;
  no)
    say 'Docker is not set to start with the server, so the bot would stay off after a reboot.'
    say 'To fix it: sudo systemctl enable docker   (docs/OPERATIONS.md, "After a reboot")'
    ;;
  *) say 'Could not tell whether Docker starts with the server (no systemctl).' ;;
esac

step 'Running'
compose ps bot
say ''
say 'Recent log lines:'
compose logs --no-color --tail 10 bot
say ''
say 'Deployed. Logs: docker compose logs -f bot   Test source: scripts/fake.sh --help'
