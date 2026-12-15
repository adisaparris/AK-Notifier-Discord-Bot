# Setting up AK Notifier

This covers everything up to Phase 1: the Discord bot and the server install.
Later phases add their own steps here.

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
own Docker container, limited to 1 CPU and 768 MB, with no open ports, and
never touches Jellyfin.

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

## Everyday use

These commands run from `~/ak-notifier`.

| To                        | Run                          |
| ------------------------- | ---------------------------- |
| Update to the latest code | `scripts/deploy.sh`          |
| Check the settings        | `scripts/doctor.sh`          |
| Follow the logs           | `docker compose logs -f bot` |
| Stop the bot              | `docker compose stop bot`    |
| Start it again            | `docker compose start bot`   |

The database is `data/ak-notifier.db`. Nightly backups arrive in Phase 7.

## Trying it without Discord

Set `DISCORD_MODE=offline` in `.env` and run `scripts/deploy.sh`. Nothing
goes to Discord. Messages are written to `data/offline-discord.json`
instead, and `scripts/fake.sh` works the same way. On a computer with Node 24,
`npm run demo` runs the whole engine on saved samples, with no keys.
