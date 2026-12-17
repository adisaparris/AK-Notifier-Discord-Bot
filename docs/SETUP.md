# Setting up AK Notifier

This covers the whole install: the Discord bot, the server, each service's
key, and a check after each phase. Once it is running,
[OPERATIONS.md](OPERATIONS.md) covers updates, backups and restores, and
[ADD-A-SOURCE.md](ADD-A-SOURCE.md) how to add a service.

Keys and IDs go in `.env` on the server, and nowhere else. Never paste them
into a chat, an issue or a commit. `scripts/doctor.sh` checks them without
printing them.

## 1. Create the Discord application

1. Open the [Discord Developer Portal](https://discord.com/developers/applications)
   and sign in.
2. Select **New Application**, name it `AK Notifier`, accept the terms and
   select **Create**.

## 2. Set up the bot

On the application's **Bot** page:

1. **Icon**: upload `brand/avatar.png` from this repo (on GitHub, open the
   file and select **Download raw file**). Select **Save Changes**.
2. **Public Bot**: turn it **off**, so only you can add it to a server.
3. **Privileged Gateway Intents**: leave all three **off**. The bot needs none
   of them.
4. **Token**: select **Reset Token** and confirm. Discord shows the token once.
   Keep the page open: it goes into `.env` on the server in step 5. If you lose
   it, reset it again; the old one stops working.

## 3. Invite the bot to your server

1. On the **General Information** page, copy the **Application ID**. This one
   is not secret.
2. Open this link in your browser, after replacing `APPLICATION_ID`:

   ```
   https://discord.com/oauth2/authorize?client_id=APPLICATION_ID&scope=bot+applications.commands&permissions=117760
   ```

   It asks for **View Channels**, **Send Messages**, **Embed Links**,
   **Attach Files** and **Read Message History**, and nothing else. Read
   Message History lets the bot check, after a crash, whether its last alert
   went out, so it never posts twice.

3. Pick your server and select **Authorize**.

If an alert channel is private, add the bot to it: channel settings,
**Permissions**, **Add members or roles**, then `AK Notifier`.

## 4. Copy the IDs

In Discord, turn on **User Settings**, **Advanced**, **Developer Mode**. Then:

- **Server ID**: right-click the server icon, **Copy Server ID**. This is
  `DISCORD_GUILD_ID`.
- **Your user ID**: right-click your name, **Copy User ID**. This is
  `DISCORD_OWNER_ID`. Only this person can use `/status`, and they get the
  bot's health DMs.
- **A channel ID** for the checks in step 6: right-click a text channel,
  **Copy Channel ID**.

## 5. Install on the server

The bot lives in `~/ak-notifier`, beside your other services. It runs in its
own Docker container, limited to 1 CPU and 768 MB, and never touches
Jellyfin. From Phase 3 it has one port, 8420, open on `127.0.0.1` only, for the
Spotify login page (section 8).

```bash
cd ~
```

```bash
git clone https://github.com/adisaparris/AK-Notifier-Discord-Bot.git ak-notifier
```

```bash
cd ak-notifier
```

Until Phase 1 is merged, use its branch:

```bash
git checkout claude/exciting-lovelace-x7whi6
```

The first run creates `.env`, readable only by you, and stops:

```bash
scripts/deploy.sh
```

Open it and fill in `DISCORD_TOKEN`, `DISCORD_GUILD_ID` and `DISCORD_OWNER_ID`:

```bash
nano .env
```

Then deploy for real:

```bash
scripts/deploy.sh
```

It builds the image, starts the bot, waits until it reports healthy, and then
checks each setting with Discord. Every line should start with ✓. If one
starts with ✗, it says what to fix. Fix it in `.env` and run
`scripts/deploy.sh` again.

If Docker says "permission denied", run the scripts with `sudo`. The data
folder and `.env` stay owned by you.

## 6. Check Phase 1

Use the channel ID from step 4 in place of `CHANNEL_ID`. The test show,
"Saltwater Kings", is invented.

1. **Following a source with 15 old items posts nothing.**

   ```bash
   scripts/fake.sh follow CHANNEL_ID
   ```

   Wait 30 seconds. The channel stays empty.

2. **A fake event posts once.**

   ```bash
   scripts/fake.sh publish --title "The Lantern Fleet"
   ```

   Within about 10 seconds, the channel gets one message:
   "Saltwater Kings S2 E8 is out now: The Lantern Fleet", with a **Watch**
   button. Wait a minute: there is still only one.

3. **Killing the container in the middle of a send gives one message.**

   ```bash
   scripts/fake.sh publish --title "Crash test" --crash-after-send
   ```

   The bot kills itself right after Discord accepts the message and before it
   can save that it did, which is the worst moment for a crash. Docker
   restarts it. The restart count goes up by one:

   ```bash
   docker inspect --format '{{.RestartCount}}' ak-notifier-bot-1
   ```

   The channel has exactly one "Crash test" message. The log says the
   restarted bot found the interrupted message already in the channel, and
   did not send it again:

   ```bash
   docker compose logs bot | grep -i interrupted
   ```

   Killing it yourself with `docker kill ak-notifier-bot-1` also works, but
   it rarely lands in the middle of a send, and Docker treats a manual kill
   as a stop: bring the bot back with `docker compose start bot`.

4. **A title containing `@everyone` pings nobody.**

   ```bash
   scripts/fake.sh publish --title "@everyone @here come watch"
   ```

   The message shows the text, but nobody is pinged and nobody gets a
   notification.

5. **The commands.** In Discord, `/status` shows the test source as working,
   and today's counts. Only you can use it, and only you see the answer.
   `/test`, then pick Saltwater Kings, shows you a private sample of the alert.

6. **Health DMs** (optional).

   ```bash
   scripts/fake.sh fail 5
   ```

   Within a minute you get one DM saying the source is failing, and a second
   DM when it works again.

7. **Clean up.**

   ```bash
   scripts/fake.sh unfollow CHANNEL_ID
   ```

`scripts/fake.sh show` lists the follows and the last 10 deliveries at any
point.

## 7. Check Phase 2

Update first, with `scripts/deploy.sh`. Alerts now carry a card, in the
Cinematic theme until Phase 3 adds the commands that choose a theme. Every
layout in every theme is in the gallery: on a computer with Node 24, run
`npm run gallery` and open `gallery/index.html`.

1. **Cards draw fast enough.**

   ```bash
   scripts/doctor.sh
   ```

   The **Cards** line says how long a card takes. It must be under 2000 ms.

2. **An alert carries its card.**

   ```bash
   scripts/fake.sh follow CHANNEL_ID
   ```

   ```bash
   scripts/fake.sh publish --title "The Lighthouse Keepers"
   ```

   The message is the same text as before, with the card under it. The card
   has a description for screen readers: the alert in words.

3. **The phone.** Lock your phone, then publish again:

   ```bash
   scripts/fake.sh publish --title "Lock screen test"
   ```

   The notification on the lock screen shows the text, "Saltwater Kings …
   is out now: Lock screen test". Open it: the card is readable at the
   phone's width.

4. **Other scripts** (optional).

   ```bash
   scripts/fake.sh publish --title "星降る港の魔法使いと沈んだ鐘の物語"
   ```

   The card shows the Japanese title in Japanese type, on two lines at most.

5. **`/test`** shows the private sample with its card.

6. **Clean up.**

   ```bash
   scripts/fake.sh unfollow CHANNEL_ID
   ```

Cards are kept in `data/cards/` for three days, then deleted.

## 8. Set up Phase 3

Phase 3 adds YouTube, Twitch and Spotify podcasts. Each needs a key from its
service, and Spotify also needs a private web page for its login. Do these
in any order; a source without its key just says it isn't set up yet.

Update first. Get the new code before running the deploy script, so the new
version of the script is the one that runs:

```bash
git pull
```

```bash
scripts/deploy.sh
```

It adds the Phase 3 settings to the end of `.env`, empty, each with a note
saying what it is. Your existing lines stay as they are. It also makes
`APP_SECRET`, once, without showing it. That secret encrypts the saved
Spotify login. Keep it: if it changes, connect Spotify again.

From now on `scripts/deploy.sh` alone is enough: when an update changes the
script, it runs the new version itself.

### 8.1 YouTube

1. Open the [Google Cloud Console](https://console.cloud.google.com/) and
   create a project named `AK Notifier`.
2. In **APIs & Services**, **Library**, find **YouTube Data API v3** and
   select **Enable**.
3. In **APIs & Services**, **Credentials**, select **Create credentials**,
   **API key**.
4. Select the new key, and under **API restrictions** choose **Restrict key**
   and tick **YouTube Data API v3** only. **Save**.
5. Put the key in `.env` as `YOUTUBE_API_KEY`.

It is free. The bot uses at most 8,000 of the 10,000 daily units for checks,
and when the units run out it reads YouTube's RSS feeds until midnight
Pacific, when they reset.

### 8.2 Twitch

Twitch only lets you register an app once your account's email is verified
and **two-factor authentication** is on (Twitch, **Settings**, **Security
and Privacy**).

1. Open the [Twitch Developer Console](https://dev.twitch.tv/console), log
   in, and on the **Applications** tab select **Register Your Application**.
2. **Name**: `AK Notifier` and a few random letters (names are unique across
   Twitch). **OAuth Redirect URLs**: `http://localhost`, then **Add** (the bot
   never uses it). **Category**: Application Integration. If it asks for a
   **Client Type**, choose Confidential. Tick **I'm not a robot**.
3. Select **Create**, then **Manage** on the new app.
4. Copy the **Client ID** into `.env` as `TWITCH_CLIENT_ID`. Select
   **New Secret** and put it in `.env` as `TWITCH_CLIENT_SECRET`.

### 8.3 The private address for the Spotify login

Spotify sends you back to the bot after you log in, and it only sends you to
an HTTPS address. The bot's page stays private: `tailscale serve` gives it an
HTTPS address that only your own Tailscale devices can open, and the bot
checks it is you.

1. **Find the Tailscale to use.** The Phase 0 check found Tailscale installed
   on the server itself, with apt, running as the `tailscaled` service.
   Jellyfin uses the server's network directly, so it reaches your tailnet
   through this same Tailscale. Check it is running:

   ```bash
   systemctl is-active tailscaled
   ```

   It says `active`. The steps below add one entry to it, on port 8443, and
   change nothing Jellyfin uses. If your Jellyfin setup also has a Tailscale
   container, leave that container alone: nothing here touches it. If the
   command does not say `active`, stop here and say so before going on.

2. In the [Tailscale admin console](https://login.tailscale.com/admin/dns),
   on the **DNS** page, check **MagicDNS** is on, then turn on
   **HTTPS Certificates**. This puts the server's Tailscale name (like
   `homeserver.tail1234.ts.net`) in public certificate logs. It doesn't make
   anything reachable from the internet.
3. On the server, see what `tailscale serve` already does:

   ```bash
   tailscale serve status
   ```

   Leave every entry it lists alone. The bot uses port 8443, which Caddy and
   Jellyfin don't.

4. Point port 8443 at the bot:

   ```bash
   sudo tailscale serve --bg --https=8443 http://127.0.0.1:8420
   ```

   Run `tailscale serve status` again. It shows the new address, like
   `https://homeserver.tail1234.ts.net:8443`. Never use `tailscale funnel`:
   that would make the page public.

5. In `.env`, set:

   - `PUBLIC_URL`: that address, without a slash at the end.
   - `OWNER_TAILSCALE_LOGIN`: your Tailscale login, as the admin console's
     **Users** page shows it (an email address, or a name like
     `you@github`). Every other login gets "Not allowed".

### 8.4 Spotify

Spotify only lets an app in Development mode run for an owner with
**Spotify Premium**. That is enough here: the bot logs in as you alone.

1. Open the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard),
   log in with the Spotify account that has Premium, and select
   **Create app**.
2. **App name**: `AK Notifier`. **App description**: `Podcast alerts for my
Discord server`. **Redirect URI**: your `PUBLIC_URL` followed by
   `/auth/spotify/callback`, for example
   `https://homeserver.tail1234.ts.net:8443/auth/spotify/callback`, then
   **Add**. It must match exactly. Accept the terms and **Save**.
3. The app's page opens. Copy the **Client ID** into `.env` as
   `SPOTIFY_CLIENT_ID`. Select **View client secret** and put it in `.env`
   as `SPOTIFY_CLIENT_SECRET`.

The app starts on Spotify's **Personal** tier, for your own use. That is all
the bot needs; you don't have to add anyone in **User Management**.

### 8.5 Let `/setup` create channels (optional)

`/setup` can create `#youtube`, `#twitch` and `#podcasts` for you. That needs
**Manage Channels**: in Discord, **Server Settings**, **Roles**,
`AK Notifier`, turn on **Manage Channels**. Skip this to pick channels you
made yourself.

### 8.6 Deploy and check

```bash
scripts/deploy.sh
```

The doctor at the end checks each new key with its service, without printing
it. Every line should start with ✓ (or `·` for a source you skipped).

## 9. Check Phase 3

1. **`/setup`** (only you can open it). Pick a channel for each kind of alert,
   or select **Create**. Pick a theme and select **Send a sample card**.
2. **Connect Spotify.** In `/setup`, select **Connect Spotify**, on a device
   signed in to your Tailscale. Log in to Spotify and allow it. The page says
   "Spotify is connected", and the bot DMs you the date to reconnect by.
   It DMs you again 14 and 3 days before then.
3. **Import podcasts.** In `/setup`, select **Import my podcasts**, and pick
   shows or **Follow all**.
4. **A real upload.** `/follow` a YouTube channel that uploads often, by its
   link or `@handle`. The reply shows its latest video. When it next uploads,
   the alert arrives in its channel within about 5 minutes. Shorts are
   skipped unless you turn them on in `/edit`.
5. **Two pings.** Ask a friend to `/follow` the same YouTube channel, in the
   same Discord channel. Following pings you, so the next upload is one
   message that pings you both. Anyone can also select **Ping me for this**
   on an alert to join, or select it again to leave.
6. **A real stream.** `/follow` a Twitch channel. When it goes live, the alert
   arrives within about a minute. When the stream ends, the same message
   changes to say how long it ran.
7. **A real episode.** When a podcast you follow releases an episode, the
   alert arrives within about 30 minutes, with the Spotify logo on the card.
8. **RSS takes over.** In the Google Cloud Console, **APIs & Services**,
   **Enabled APIs**, open YouTube Data API v3 and select **Disable API**.
   Within a few minutes you get one DM saying YouTube turned down the API
   key and the bot is using the RSS backup. Uploads keep arriving. Select **Enable API** again
   afterwards. (With both the API and RSS down, you get one DM when YouTube
   goes down and one when it comes back. You can't easily turn RSS off, so
   `npm run demo` and the tests check that part.)
9. **While I was offline.** Stop the bot for a night:

   ```bash
   docker compose stop bot
   ```

   Start it in the morning:

   ```bash
   docker compose start bot
   ```

   Alerts more than 12 hours old, from while it was off, come as one
   "While I was offline" message per channel instead of one each.

10. **`/following`, `/edit`, `/unfollow`, `/theme`.** Each answers only you.
    `/edit` changes one follow; `/theme` changes the look for each kind of
    alert, and shows each theme as a card.

`/status` now has a **Services** section when a service is failing, and the
Spotify reconnect date.

## 10. Set up Phase 4

Phase 4 adds TV (from TVmaze), anime (AniList), movies (TMDB) and manga
(MangaDex), and the `/upcoming` command. Only TMDB needs a key. Without it,
movies say they aren't set up, and TV uses TVmaze's artwork.

### 10.1 TMDB

Use a computer for this: TMDB's sign-up pages don't work well on a phone.

1. Make a free account at [themoviedb.org](https://www.themoviedb.org/signup)
   and confirm your email.
2. Open your account's **Settings**, then **API**, and request an API key.
   Choose **Developer**, accept the terms, and fill in the form:
   **Type of Use** Personal, **Application Name** `AK Notifier`,
   **Application URL** `http://localhost`, and a line saying it posts
   release alerts in a private Discord server.
3. Back on the **API** page, copy the **API Read Access Token** (the long
   one) into `.env` as `TMDB_API_KEY`. The shorter **API Key** works too.

### 10.2 Manga languages (optional)

`MANGA_LANGUAGES` is `en` to begin with: only English chapters send alerts.
To add more, list MangaDex's language codes, separated by commas, such as
`en,es-la,pt-br`.

### 10.3 Let `/setup` create the new channels (optional)

`/setup` now offers `#tv`, `#anime`, `#movies` and `#manga` as well. With
**Manage Channels** on (section 8.5), **Create** makes the ones not set yet.

### 10.4 Deploy and check

```bash
scripts/deploy.sh
```

It adds `TMDB_API_KEY` and `MANGA_LANGUAGES` to the end of `.env`, each with
its note, if they aren't there yet. Fill in the key, then run it again:

```bash
scripts/deploy.sh
```

The doctor should say `✓ TMDB_API_KEY working`.

## 11. Check Phase 4

1. **`/setup`.** Pick a channel for TV, anime, movies and manga, or select
   **Create**. Under **Drop time**, check the time: TV episodes and movies
   that are listed with a date but no time post then (8:00 AM to begin
   with). `/edit` sets another time for one show.
2. **Follow a show.** `/follow` a TV show that airs this week, by its
   tvmaze.com link or by name with **type** set to **TV show**. Nothing old
   posts. When the episode airs, its alert arrives within 2 minutes of the
   listed time.
3. **`/upcoming`.** Anyone can use it. It lists the next 7 days: episodes,
   movies, and the scheduled YouTube and Twitch streams of what's followed.
   Days follow `DEFAULT_TIME_ZONE`; Discord shows each time in your own.
4. **Anime.** `/follow` an airing anime by its anilist.co link or by name.
   Its alerts arrive at broadcast time; in `/edit`, choose the title
   language (English, romaji or Japanese) and a delay, such as 30 minutes
   for the stream to go up. The button opens the stream when AniList lists
   one.
5. **A movie.** `/follow` a movie by its themoviedb.org link or by name. It
   posts on its US release date at the drop time. In `/edit`, **In
   theaters** and **Digital release** are separate switches.
6. **Manga.** `/follow` a manga by its mangadex.org link or by name. A new
   chapter sends one alert, however many groups upload it. The button goes
   to the official release when there is one, and to MangaDex otherwise,
   with the group named on the card.
7. **Spoiler-safe.** In `/edit` for a TV show, turn on **Spoiler-safe**: its
   alerts and `/upcoming` leave out episode titles, and the card shows the
   show's artwork instead of a scene from the episode.

TVmaze updates its answers about once an hour, so a schedule change made in
the last hour can still be missed. If AniList or MangaDex is down, episodes
already listed still post on time from the saved schedule.

## 12. Set up Phase 5

Phase 5 adds game deals (from IsThereAnyDeal), free games (GamerPower), Steam
patch notes, Minecraft releases and Paper builds, website feeds, and
watching a web page for changes. Only IsThereAnyDeal needs a key. Without
it, game deals say they aren't set up, and patch notes need the game's
Steam store link instead of its name.

### 12.1 IsThereAnyDeal

1. Make a free account at [isthereanydeal.com](https://isthereanydeal.com)
   and sign in.
2. Open [isthereanydeal.com/apps/my/](https://isthereanydeal.com/apps/my/)
   and register an app: name it `AK Notifier`, and say it posts game deal
   alerts in a private Discord server.
3. Copy the app's **API key** into `.env` as `ITAD_API_KEY`.

Prices are in US dollars. IsThereAnyDeal asks to be credited, so deal
alerts end with "IsThereAnyDeal", and their links are left exactly as it
gives them.

### 12.2 Let `/setup` create the new channels (optional)

`/setup` now offers `#games` and `#websites` as well. With **Manage
Channels** on (section 8.5), **Create** makes the ones not set yet.

### 12.3 Deploy and check

```bash
scripts/deploy.sh
```

It adds `ITAD_API_KEY` to the end of `.env`, with its note, if it isn't
there yet. Fill it in, then run it again:

```bash
scripts/deploy.sh
```

The doctor should say `✓ ITAD_API_KEY working`.

## 13. Check Phase 5

1. **`/setup`.** Pick a channel for Games and for Websites, or select
   **Create**.
2. **A game deal.** `/follow` a game with **type** set to **Game deals**, by
   name, Steam store link or isthereanydeal.com link. Nothing posts for a
   sale already on. In `/edit`, **Alert for** picks the rule: any sale, at
   least 25 to 90% off, an all-time low, or **At or below a price I set**,
   which asks for the price. A sale alerts once, however many times it's
   checked (every 2 hours); a new, lower price is a new alert.
3. **Free games.** `/follow` anything with **type** set to **Free games**.
   In `/edit`, choose full games, in-game loot, or betas and playtests, and
   which stores (none picked means any store).
4. **Patch notes.** `/follow` a game's Steam store link with **type** set to
   **Patch notes (Steam)**. In `/edit`, other news from the developer can be
   turned on as well.
5. **Minecraft and Paper.** `/follow` with **type** set to **Minecraft
   releases** (snapshots are a switch in `/edit`) or **Paper builds** (stable
   builds only, unless `/edit` says beta or every build).
6. **A website.** `/follow` any site's link. The bot finds its feed (RSS,
   Atom or JSON Feed) and posts new items. A Reddit link gets a plain answer:
   Reddit has no feeds any more.
7. **Watching a page.** `/follow` a page with no feed, such as a shop page.
   The bot offers to watch it: **Pick a part, or ignore dates…** takes a CSS
   selector (such as `#price`) and what to ignore, then shows the exact text
   it will compare. Pages are checked every 30 minutes (never more often than
   every 15), and an alert shows the lines that changed. A friend's watch is
   sent to you as a DM with **Approve** and **Decline**; nothing is checked
   until you approve it.
8. **Your home network stays private.** `/follow http://192.168.1.1` (or
   your Jellyfin's address) is refused, and so is any public link that
   redirects there. The bot only opens public web addresses on ports 80 and
   443, reads at most 5 MB, and gives up after 15 seconds.

The bot respects a site's `robots.txt` for watched pages: if the site asks
bots to stay away, the page can't be watched.

## 14. Set up Phase 6

Phase 6 adds the dashboard, text lines, digests, quiet hours, `/me` and
custom themes. It needs no new keys. The dashboard is the private address
from section 8.3, so check that entry is still there and nothing else
changed:

```bash
tailscale serve status
```

It still lists port 8443 pointing at `http://127.0.0.1:8420`, beside the
entries that were there before (leave those alone). If 8443 is gone, add it
again with step 4 of section 8.3. Then update:

```bash
scripts/deploy.sh
```

Open `PUBLIC_URL` (like `https://homeserver.tail1234.ts.net:8443`) in a
browser on one of your Tailscale devices. On a phone, **Add to Home Screen**
gives it an icon of its own.

## 15. Check Phase 6

1. **It opens on your phone, away from home.** Turn Wi-Fi off, so the phone
   is on mobile data, with the Tailscale app on. Open `PUBLIC_URL`: the
   dashboard opens on **Home**.
2. **It doesn't open outside your Tailscale network.** Turn the Tailscale
   app off (or try a computer that isn't in your tailnet) and open the same
   address: the browser can't reach it. A device in your tailnet signed in
   as someone else gets "Not for you".
3. **The preview is the post.** Open **Follows**, pick a follow, and change
   its theme, card size or label colour. The preview redraws beside it.
   Select **Send test**: the DM you get has the same picture as the preview.
   **Save**, and the next alert posts that way. Each setting says whether
   it is inherited (from its kind of alert, or the server) or changed, with
   **Reset**.
4. **Text lines.** In the editor's **Text line**, type `{title} is out {nope}`
   and save: it is refused with "{nope} isn’t a variable", and a list of the
   ones there are. The chips under it insert them.
5. **Every alert says what happened to it.** Open **Activity**. Each alert
   says sent, filtered, held, in a digest or failed, and why: for example
   "Filtered out: Shorts are turned off" or "Held: quiet hours until 8:00
   AM". **Resend** posts one again.
6. **Quiet hours.** In Discord, run `/me`, select **Time zone and quiet
   hours…** and set hours around now, then pick a follow in the list below
   and select **DM me**. Its next alert is held (Activity says until when), and you
   get one DM summary when quiet hours end. In a shared channel, the alert
   still posts, without pinging you.
7. **Digests.** In `/edit` (or the follow editor's **Delivery**), choose
   **In the daily digest**. Alerts wait, and post together at the digest
   time in **Settings** (6:00 PM to start).
8. **Your own theme.** In **Themes**, select **Duplicate** on any theme,
   change its colours, fonts, corners or grain, and watch the preview. Save
   it, then pick it for a follow, a kind of alert, or your DMs in `/me`.
9. **Backup.** In **Settings**, select **Download a backup** and keep the
   file. **Restore** puts a backup back: it keeps the current database
   beside it, then restarts the bot.
10. **About** shows the TMDB, TVmaze, IsThereAnyDeal and GamerPower credits.

## 16. Set up Phase 7

Phase 7 adds nightly backups, a tested restore, artwork cleanup and a 7-day
report. It needs no new keys. Update:

```bash
scripts/deploy.sh
```

It now makes a backup before it updates, and its **After a reboot** step says
whether Docker starts with the server. If it says it doesn't, turn that on
(it only makes Docker start at boot; Jellyfin's container still follows its
own restart setting):

```bash
sudo systemctl enable docker
```

Then:

```bash
scripts/doctor.sh
```

**Backups** says "none yet: the bot makes one every night at 3:30 AM", in
`DEFAULT_TIME_ZONE`. After the first night it says which is the newest.
Backups are kept on the same disk as the bot, so copy one somewhere else now
and then (`docs/OPERATIONS.md`, "Back up").

## 17. Check Phase 7

`docs/OPERATIONS.md` has each step in more detail.

1. **A backup.** Make one now:

   ```bash
   scripts/backup.sh
   ```

   It says where it saved it and that it opens and is whole. The dashboard's
   **Settings**, **Backup and restore**, lists it, with **Download** and
   **Restore…**.

2. **A restore onto a clean folder, with no repeats.** Note the name the
   backup got. Then stop the bot and put its data aside, so the next start
   is like a new install:

   ```bash
   docker compose stop bot
   ```

   ```bash
   mv data data-before-test
   ```

   Start a fresh, empty bot, and restore the backup into it:

   ```bash
   scripts/deploy.sh --no-pull
   ```

   ```bash
   scripts/restore.sh data-before-test/backups/ak-notifier-2026-12-17.sqlite
   ```

   (with your backup's name). It ends with "Restored, and the bot is
   healthy". You get a DM that it restored and picked up from there. `/following`
   lists your follows, and nothing that already posted posts again: anything
   that was due before the restore is in **Activity** as filtered, "Not sent:
   it was due before the restore…", with **Resend**. The next new upload or
   release posts as usual.

   When you're done, keep the restored data, or put the old folder back:

   ```bash
   docker compose stop bot && rm -rf data && mv data-before-test data && docker compose start bot
   ```

3. **A reboot.** When it suits you (Jellyfin restarts too), reboot the
   server. Don't start anything by hand afterwards. Within a couple of
   minutes:

   ```bash
   docker compose ps
   ```

   says the bot is `Up` and `(healthy)`, and

   ```bash
   tailscale serve status
   ```

   still lists port 8443. `/status` answers in Discord, the dashboard opens,
   and anything that came out while it was down posts.

4. **7 days.** Leave it running for a week, then open **Activity**. **Last 7
   days** says "Nothing missed or posted twice". It also shows how often the
   bot started and the longest it was off. Anything listed there links to
   the follow it is about.

## 18. Set up Rob Run

Rob Run alerts come from [MetaForge](https://metaforge.app/rob-run/servers)'s
server lists: a new server opening, a warning before the daily server, your
own server about to wipe, and maintenance. Each person picks their own in
`/robrun alerts`. MetaForge needs no key.

### 18.1 A MetaForge key (optional)

Without a key, the bot shares MetaForge's limit of 20 requests a minute with
everything else on your network. The bot uses at most 10, so this is usually
fine. A free key gets a limit of its own:

1. Sign in at [metaforge.app](https://metaforge.app).
2. Open [metaforge.app/profile#api-keys](https://metaforge.app/profile#api-keys)
   and make a key.
3. Put it in `.env` as `METAFORGE_API_KEY`.

Leave `ROBRUN_CYCLE_HOURS=168` as it is: servers wipe 7 days after they
open. The bot compares this with real servers every day and DMs you if it
seems to have changed. It never changes it by itself.

### 18.2 Deploy and check

```bash
scripts/deploy.sh
```

It adds `METAFORGE_API_KEY` and `ROBRUN_CYCLE_HOURS` to the end of `.env`,
with their notes. The doctor then says:

- `· METAFORGE_API_KEY not set: …` without a key, which is fine. It doesn't
  call MetaForge then.
- `✓ METAFORGE_API_KEY MetaForge answers for Rob Run` with one. MetaForge
  doesn't say whether a key is right (a wrong key counts as none), so this
  can't tell you that.

### 18.3 Where it posts

Rob Run posts in your Games channel (`/setup`). To use another channel, open
`/robrun alerts` and pick one under **Channel for Rob Run alerts** (only you
see that menu), or use the dashboard's **Rob Run** page. Every Rob Run alert,
followed servers included, moves there.

## 19. Check Rob Run

1. **Turn it on.** `/robrun alerts` opens a private panel: **Turn Rob Run
   alerts on**, then pick server types (Fresh Fish is on, Seasoned is off),
   regions (US, Europe or both), **The daily server only** or **Every new
   server** with a limit (one alert an hour unless you change it), the
   reminders before your server wipes (24 hours and 1 hour unless you change
   them), and **Opening soon**, **My server wiped** and **Maintenance**.
   **DM me instead** sends yours by DM. Turning it on with servers already
   running posts nothing.
2. **A real daily server.** The US daily server opens at 01:00 UTC (7:00 PM
   in Chicago in winter), Europe's at 17:00 UTC. Within 10 minutes the
   channel gets "Fresh Fish server open: US … Wipes …", pinging only the
   people who want it, with **This is my server**, **Ping me for these**,
   **More** and **Data: MetaForge**. Check it on your phone's lock screen
   too.
3. **Your server.** Press **This is my server**, or use `/robrun server`
   with what the game shows, such as `US-0 6330` (`us-0 6330`, `eu-0 5450`
   and just `6330` work too). A name alone gives a menu to pick from. You get
   the reminders you chose, then "Your server wiped: … Next daily server
   opens …" with **Pick my next server**. After that the bot stops checking
   it. A reminder that had already passed when you followed it is skipped.
4. **`/robrun next`.** Shows the next daily servers and your servers with
   the time they have left, from what the bot saved. It never asks MetaForge.
5. **The dashboard.** **Rob Run** shows your alerts, the channel, followed
   servers with time left, and the newest openings. **Connections** has
   MetaForge's last answer and today's requests.
6. **8 days.** Leave it running for 8 days, long enough for a server to
   open and wipe. Then **Activity**'s **Last 7 days** should say "Nothing
   missed or posted twice".

You may get a DM about Rob Run:

- **A new server type.** MetaForge listed one the bot didn't know. It's
  switched off for everyone; turn it on in `/robrun alerts` if you want it.
- **Something missing from MetaForge's answer.** MetaForge doesn't
  document which servers have closed, or maintenance. If either goes, the
  bot carries on: wiped servers are noticed when they stop being listed, and
  the maintenance alert stops.
- **The wipe cycle looks different.** Servers have been closing after
  about some other number of hours. If the game changed it, set
  `ROBRUN_CYCLE_HOURS` to match and run `scripts/deploy.sh`.
- **MetaForge isn't answering.** As for any service. No server is called
  wiped while MetaForge is down; if it stays down, you get "should have
  wiped by now" 2 hours after the wipe time.

## Everyday use

These commands run from `~/ak-notifier`. `docs/OPERATIONS.md` covers
updates, backups, restores, changing a key and what to do after a reboot.

| To                        | Run                                 |
| ------------------------- | ----------------------------------- |
| Update to the latest code | `scripts/deploy.sh`                 |
| Check the settings        | `scripts/doctor.sh`                 |
| Follow the logs           | `docker compose logs -f bot`        |
| Stop the bot              | `docker compose stop bot`           |
| Start it again            | `docker compose start bot`          |
| Back up now               | `scripts/backup.sh`                 |
| Restore a backup          | `scripts/restore.sh <name or file>` |

The database is `data/ak-notifier.db`. The bot backs it up every night at
3:30 AM into `data/backups`, keeping 14. The dashboard's **Settings** makes a
backup any time, downloads one, or restores one.

## Trying it without Discord

Set `DISCORD_MODE=offline` in `.env` and run `scripts/deploy.sh`. Nothing
goes to Discord. Messages are written to `data/offline-discord.json`
instead, and `scripts/fake.sh` works the same way. On a computer with Node 24,
`npm run demo` runs the whole engine on saved samples, with no keys, and
`npm run demo:dashboard` opens the dashboard on them at
`http://127.0.0.1:8421`.
