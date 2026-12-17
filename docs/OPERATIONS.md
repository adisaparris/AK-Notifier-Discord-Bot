# Running AK Notifier

How to update the bot, back it up, restore it, and change a key, once it is
set up ([SETUP.md](SETUP.md)). Every command here runs on the server, from
the repo folder (`~/ak-notifier`). None of them touches Jellyfin.

| To                            | Run                                 |
| ----------------------------- | ----------------------------------- |
| Update to the latest code     | `scripts/deploy.sh`                 |
| Check every setting           | `scripts/doctor.sh`                 |
| Back up now                   | `scripts/backup.sh`                 |
| List the backups              | `scripts/backup.sh --list`          |
| Restore a backup              | `scripts/restore.sh <backup>`       |
| Follow the logs               | `docker compose logs -f bot`        |
| Stop the bot / start it again | `docker compose stop bot` / `start` |
| See the server report again   | `scripts/server-check.sh`           |

## Update

```bash
scripts/deploy.sh
```

It gets the latest code, backs up the database (if the bot is running), builds,
restarts the bot, waits until it reports healthy, and runs the doctor. At the
end it says whether Docker starts with the server (see [After a reboot](#after-a-reboot)).
If the update changed `.env.example`, the new settings are added to the end of
your `.env`, empty, with their notes.

If the bot doesn't come back healthy, `deploy.sh` prints its last log lines and
stops. Run `scripts/doctor.sh` to see which setting is the problem.

**Going back to the version before.** The backup made just before the update is
today's file in `data/backups`. Find the commit you were on, go back to it, and
restore that backup:

```bash
git log --oneline -5
```

```bash
git checkout <the commit before the update>
```

```bash
scripts/deploy.sh --no-pull
```

```bash
scripts/restore.sh ak-notifier-<today's date>.sqlite
```

When the problem is fixed upstream, go back to your branch and update as usual:

```bash
git switch -
```

```bash
scripts/deploy.sh
```

## Back up

**Every night.** At 3:30 AM in `DEFAULT_TIME_ZONE`, the bot copies its database
to `data/backups/ak-notifier-YYYY-MM-DD.sqlite`. Each copy is checked (it
opens, it is whole, it is this bot's) before it is kept. The newest 14 are
kept; older ones are deleted. If the bot was off at 3:30, it makes that night's
backup as soon as it is back.

If a backup fails, the bot DMs you, the dashboard's **Home** says so, and it
tries again an hour later. Home also warns if two nights pass with no backup.
The doctor shows the newest backup on every deploy.

**By hand,** before a change you're unsure of:

```bash
scripts/backup.sh
```

It makes today's backup now (replacing an earlier one from today) and checks
it. `scripts/backup.sh --list` lists what is kept. The dashboard's **Settings**,
under **Backup and restore**, does the same with **Back up now**.

**Keep a copy somewhere else.** The 14 nightly backups are on the same disk as
the bot, so a failed disk takes them too. Once a week or so, download one:
in the dashboard's **Settings**, select **Download** beside a backup (or
**Download a backup** for a copy made this minute), and keep it on your
computer or in your cloud storage. From a computer with SSH access to the
server, `scp` works too:

```bash
scp <you>@<server>:ak-notifier/data/backups/ak-notifier-2026-12-17.sqlite .
```

**What a backup holds:** everything in the database. Follows, who gets pinged,
settings, themes, text lines, Activity, the upcoming schedule, and the Spotify
login (encrypted with `APP_SECRET`). **What it doesn't:** your keys, which are
in `.env`. Keep a copy of `.env` in your password manager: a restore onto a new
server needs it, with the same `APP_SECRET`, or Spotify needs a new login.
The card pictures aren't in it either; they are drawn again as needed.

## Restore

A restore replaces the bot's database with a backup. Three ways:

- **From the dashboard.** **Settings**, **Backup and restore**: **Restore…**
  beside one of the nightly backups, or choose a file under **Restore from a
  file**. Confirm, and the bot restarts with it.
- **On the server**, with a nightly backup by name, or a file from anywhere:

  ```bash
  scripts/restore.sh ak-notifier-2026-12-17.sqlite
  ```

  ```bash
  scripts/restore.sh ~/Downloads/ak-notifier-2026-12-17.sqlite
  ```

  It checks the file first: a damaged file, a file that isn't a backup, or one
  from a newer version of the bot is refused, and nothing changes. Then it
  restarts the bot and waits until it is healthy.

- **Onto a new server, or a clean folder.** Install as in [SETUP.md](SETUP.md)
  step 5, put your saved `.env` in place (with the same `APP_SECRET`), and run
  `scripts/deploy.sh`. Copy the backup file to the server, then run
  `scripts/restore.sh <the file>`. `tailscale serve` needs setting up again on
  a new server (SETUP.md, section 8.3).

**What happens.** The bot swaps the backup in as it starts. The database it
replaces is kept beside it as `data/ak-notifier.db.before-restore-<time>`, and
the bot DMs you that it restored and picked up from there.

**No repeats.** A backup is a moment in the past. The bot that ran after it
kept posting, so anything that was due between the backup and the restore is
taken as already sent and is not posted again: alerts still waiting in the
backup, and anything found after the restore that came out before it. Each one
is in **Activity**, filtered, with "Not sent: it was due before the restore…"
and a **Resend** button, in case the bot before really was down by then.
Everything due after the restore (a follow's delay, a digest, tonight's
episode) goes out as usual.

**Undo a restore** by restoring the copy it kept:

```bash
scripts/restore.sh data/ak-notifier.db.before-restore-<time>
```

The kept copies stay until you delete them. Once you're happy with the
restore, remove them:

```bash
rm data/ak-notifier.db.before-restore-*
```

## Change a key

Keys live only in `.env` on the server. Never paste one into a chat, an issue
or a commit. To change one:

1. Make the new key where the service keeps them (below).
2. Put it in `.env`:

   ```bash
   nano .env
   ```

3. Restart the bot with it, and check it:

   ```bash
   scripts/deploy.sh --no-pull
   ```

   The doctor at the end checks each key with its service, without printing it.

Where each key comes from:

| Setting                 | Make a new one                                                                                                                                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DISCORD_TOKEN`         | [Discord Developer Portal](https://discord.com/developers/applications), your app, **Bot**, **Reset Token**. The old token stops working at once, so the bot is offline until you deploy.                           |
| `YOUTUBE_API_KEY`       | [Google Cloud console](https://console.cloud.google.com/apis/credentials), **Create credentials**, **API key**, restricted to the YouTube Data API v3. Deploy, then delete the old key there.                       |
| `TWITCH_CLIENT_SECRET`  | [Twitch developer console](https://dev.twitch.tv/console/apps), **Manage** on the app, **New Secret**. The old secret stops at once.                                                                                |
| `SPOTIFY_CLIENT_SECRET` | [Spotify dashboard](https://developer.spotify.com/dashboard), the app, **Settings**, **View client secret**, **Rotate client secret**. If **Connections** then says Spotify needs a login, log in again there.      |
| `TMDB_API_KEY`          | TMDB, **Settings**, **API**, where the key was made. Copy the new **API Read Access Token**.                                                                                                                        |
| `ITAD_API_KEY`          | IsThereAnyDeal, your app's page, where the key was made.                                                                                                                                                            |
| `METAFORGE_API_KEY`     | Optional. [metaforge.app/profile#api-keys](https://metaforge.app/profile#api-keys). MetaForge doesn't say whether a key is right, so the doctor can only say it answers.                                            |
| `APP_SECRET`            | Only if you think it leaked. Empty it in `.env` (`APP_SECRET=`); `deploy.sh` makes a new one. The saved Spotify login can't be read with the new one: log in to Spotify again from the dashboard's **Connections**. |
| `OWNER_TAILSCALE_LOGIN` | Not a secret: change it if your Tailscale login changes, or the dashboard turns you away.                                                                                                                           |

If a key leaked, change it first, then look through **Activity** for anything
you didn't expect.

## After a reboot

The bot comes back by itself when two things are true, and `deploy.sh` and
`scripts/server-check.sh` check the first:

- **Docker starts with the server.** `systemctl is-enabled docker` says
  `enabled`. If it doesn't, turn it on. This only makes Docker start at boot;
  each container, Jellyfin's included, still follows its own restart setting:

  ```bash
  sudo systemctl enable docker
  ```

- **The bot's container is set to restart.** `compose.yaml` has
  `restart: unless-stopped`, so Docker starts it again unless you stopped it
  yourself with `docker compose stop bot`.

`tailscale serve --bg` keeps its setting through a reboot, so the dashboard and
the Spotify login come back too.

After a reboot, check:

```bash
docker compose ps
```

The bot is `Up` and `(healthy)` within about a minute.

```bash
tailscale serve status
```

It still lists port 8443. In Discord, `/status` answers, and the dashboard's
**Activity** shows the restart under **Last 7 days**.

Anything that came out while the bot was off posts when it is back. Releases
more than 12 hours old arrive together in one "While I was offline" digest
instead of one alert each.

## The 7-day check

The dashboard's **Activity** starts with **Last 7 days**:

- What went out: alerts sent, digests, filtered, held, failed.
- How often the bot started, and the longest it was off.
- **Posted more than once:** the same source and title in the same place more
  than once, for releases within 12 hours of each other. That means a service
  listed the same thing again under a new ID.
- **Possibly missed:** an alert Discord refused, one still being retried an
  hour after it was due, or a scheduled release still waiting 2 hours after its
  time.

When it says **Nothing missed or posted twice**, there is nothing to check.
Each line otherwise links to the follow or to Activity.

## Logs

```bash
docker compose logs -f bot
```

```bash
docker compose logs --since 1h bot
```

Docker keeps at most three log files of 10 MB for the bot (`compose.yaml`), so
logs never fill the disk. For more detail, set `LOG_LEVEL=debug` in `.env` and
run `scripts/deploy.sh --no-pull`; set it back to `info` after. The logs never
contain a key.

## Disk space

Everything the bot keeps is in `data/`:

```bash
du -sh data data/backups data/cards
```

- **Cards** (the pictures on alerts) are deleted 30 days after they were last
  used. Older alerts show in Activity without their picture.
- **Backups:** the newest 14. Leftovers from a backup interrupted by a restart
  are removed after an hour.
- **`ak-notifier.db.before-restore-*`:** kept until you delete them
  ([Restore](#restore)).
- **`offline-discord.json`** (offline mode only): the newest 500 messages.
