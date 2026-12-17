# AK Notifier: build plan for Claude Code

AK Notifier is a self-hosted Discord bot that posts a good-looking alert whenever something you follow has something new: a podcast episode, a video, an episode airing, a stream going live, a game deal, a manga chapter, a movie release, or a change on a website. Friends in the same server can follow things too. The owner also gets a private web dashboard.

Service limits in this plan were checked on 15 December 2026. Section 5 lists what to re-check before coding each source.

**The look is approved.** This plan comes with a `brand/` folder (the bot's profile picture) and a `design/` folder (finished cards in all four themes). Both go in the repo root next to this file. Section 6 explains how to use them.

---

## 1. Working rules for Claude Code

Copy this section into `CLAUDE.md` at the start of Phase 0.

1. Build one phase at a time, in order. At the end of a phase, run its checks, show the owner the result, and stop until they say to continue.
2. Never ask the owner to paste a key, token or password into chat. They go in `.env` on the server, which is git-ignored. Keep `.env.example` current.
3. Everything must run without real keys. Each source has saved sample responses in `fixtures/`, and `npm run demo` drives the whole bot from them.
4. Tests never call a live service.
5. Before coding a source, open its current docs and confirm the endpoint, limit and login method in section 5. If something has changed, say so before working around it.
6. The server also runs the owner's Jellyfin. Do not touch Jellyfin's files, containers, ports or settings. Do not reboot the machine or upgrade system packages without asking.
7. The card designs are approved. Match the files in `design/cards/`, and do not restyle them. After any card change, render it to PNG, open it, and compare it side by side with the matching file before calling it finished.

---

## 2. Decisions already made

**Chosen by the owner**

| Topic | Decision |
|---|---|
| Sources | Podcasts, YouTube, TV, anime, Twitch, games, manga, movies, websites and feeds |
| Hosting | The owner's always-on Ubuntu server, alongside Jellyfin |
| Control | Discord commands and a web dashboard |
| Audience | The owner and friends, in one Discord server |
| Dashboard access | Owner only, from anywhere |
| Episode timing | When the episode airs |
| Look | Cinematic dark by default, plus Neon, Minimal and Manga, and a setting to switch. Approved designs are in `design/cards/` |
| Profile picture | "Signal": white AK with a glowing amber dot, in `brand/` |
| Spotify | The owner has Premium, so the official API is available |

**Defaults picked for this plan (easy to change)**

| Topic | Default |
|---|---|
| Stack | TypeScript on Node 24 LTS, discord.js 14, SQLite, Fastify, React with Vite |
| Packaging | One Docker container, one database file |
| Private access | Tailscale |
| Time zone | America/Chicago, with a per-person override |
| Region | United States, for movie dates, prices and podcast availability |

**Out of scope:** Jellyfin "now in your library" alerts, dub release alerts, before-it-airs reminders, running in more than one Discord server, and Reddit (section 5 explains why). The source interface in section 4 leaves room for the first three.

---

## 3. What using it feels like

### An alert

```
Severance S3E4 is out now  @Adisa @Friend          <- plain text, shows on the lock screen
[ rendered 1200x630 card: artwork, title, details ]
[ Watch ]  [ Ping me for this ]  [ More ]
```

**Alerts must be normal Discord messages, not Components V2.** Push notifications for Components V2 messages arrive with no text preview ([discord-api-docs #8662](https://github.com/discord/discord-api-docs/issues/8662)), which defeats the point of a notifier. So:

- **Alerts:** regular `content` text, one attached PNG card, and one row of buttons.
- **Menus, setup and `/following`:** Components V2, where layout matters and nobody needs a push preview.

Rules for the text line:

- Put the name first and mentions last, so the lock screen shows what matters.
- Aim for under 100 characters before the mentions.
- Escape Markdown in titles. Set `allowedMentions` to the exact user IDs being pinged, so a video titled "@everyone" can never ping the server.

### Following something

`/follow what:<link, @handle or name> type:<optional>`

- A link is recognized automatically, with no type needed.
- A name runs one search on submit and shows up to five matches in a menu. If no type was given, ask for it first.
- Do not search on each keystroke. YouTube allows only 100 searches a day and AniList 30 requests a minute, so live autocomplete would use them up. Autocomplete may only suggest things already in the database.
- The reply shows the matched item, its latest release, the destination channel, and an **Edit** button.

### Commands

| Command | Who | What it does |
|---|---|---|
| `/setup` | Owner | Picks or creates a channel per category, sets the default theme, sends a sample card |
| `/follow`, `/unfollow`, `/following` | Everyone | Add, remove and browse follows |
| `/edit` | Creator or owner | Opens the settings for one follow |
| `/upcoming` | Everyone | The next 7 days of episodes, movies and scheduled streams |
| `/me` | Everyone | Personal settings: ping or DM, quiet hours, time zone, DM theme |
| `/theme` | Owner | Shows all themes as sample cards and sets the default |
| `/test` | Everyone | Sends a private sample of a follow's alert |
| `/status` | Owner | Source health, quota used today, last error, Spotify reconnect date |

### Shared follows

If three people follow the same show in the same channel, the bot posts **one** message and pings all three. **Ping me for this** on any alert adds or removes the person who pressed it. **More** opens a private menu to pause for a week, edit, or unfollow.

---

## 4. Architecture

```
 Sources -> Scheduler -> Events -> Rules -> Deliveries -> Renderer -> Discord
                           |                    |
                           +------ SQLite ------+------ Dashboard (Fastify + React)
```

One Node process runs the bot, scheduler and dashboard API. Rendering runs in a worker thread so it cannot block Discord.

### Repo layout

```
ak-notifier/
  CLAUDE.md  PLAN.md  .env.example  Dockerfile  compose.yaml
  src/
    core/        scheduler, rules, deliveries, time, config
    db/          schema, migrations
    providers/   one folder per source, plus fake/
    render/      themes/, layouts/, fonts/, worker
    discord/     commands, buttons, menus, delivery
    web/         API routes, auth
  dashboard/     React app
  brand/         avatar (supplied), banner and icons (to draw)
  design/        approved cards and sample art (supplied, do not edit)
  fixtures/      saved responses and artwork
  scripts/       server-check, deploy, doctor, demo, gallery, backup, restore
  test/
```

### Source interface

Every source implements the same interface, so adding one later means adding one folder.

```ts
interface Provider {
  id: string;
  label: string;
  category: 'podcasts' | 'youtube' | 'shows' | 'anime' | 'twitch'
          | 'games' | 'manga' | 'movies' | 'sites';
  mode: 'poll' | 'schedule';             // schedule = air time is known ahead
  filters: ZodSchema;                    // drives the Discord form and dashboard form
  resolve(input: string): Promise<Candidate[]>;        // link, handle or name
  check(sources: Source[], ctx: Ctx): Promise<CheckResult>;  // batched
  intervalMs(sourceCount: number): number;
  card(event: Event): CardData;          // title, subtitle, facts, art, link
}
```

### Data model

| Table | Holds | Unique on |
|---|---|---|
| `sources` | One followed thing: provider, external ID, title, link, art, check state, failure count | provider + external ID |
| `follows` | A source posting to a channel: theme, filters, delay, delivery mode, text template, paused until | source + channel |
| `subscribers` | Who is attached to a follow, and how: ping, DM or silent | follow + user |
| `events` | One new thing that happened, with publish time and saved details | source + kind + external ID |
| `deliveries` | One message to send: due time, status, attempts, Discord message ID | event + destination |
| `users` | Time zone, quiet hours, DM theme, follow limit | Discord ID |
| `themes`, `templates` | Built-in and custom looks and text lines | name |
| `settings`, `connections`, `api_usage` | Server settings, encrypted Spotify token, daily counts per service | |

Store every time in UTC. Show times in Discord with `<t:...>` so each person sees their own zone.

### Behavior that must be right

- **No flood on follow.** The first check records existing items as already seen. Only later items alert.
- **No duplicates.** The unique keys above are the guarantee. Send with a Discord `nonce` and `enforceNonce`, so a crash between sending and saving does not double-post.
- **No lost alerts.** Write the delivery to the database before sending. Retry with growing waits and honor `Retry-After`.
- **Downtime.** After an outage, items more than 12 hours old go into one "While I was offline" digest per channel.
- **Quiet failure is not allowed.** After 5 failures in a row, mark the source unhealthy and DM the owner once. Send one more message when it recovers.
- **Removed or renamed items.** Keep the follow, show a warning in `/following`, and never delete it automatically.

---

## 5. Sources

| Source | Service | Key | How often | Alert types |
|---|---|---|---|---|
| Podcasts | Spotify Web API | Yes | 30 min per show, spread out | New episode |
| YouTube | YouTube Data API, RSS as backup | Yes | See formula | Video, Short, live, premiere |
| TV | TVmaze for times, TMDB for art | TMDB only | Refresh every 6 h, post at air time | Episode, season premiere, finale |
| Anime | AniList | No | Refresh every 30 min, post at air time | Episode |
| Twitch | Twitch API | Yes | 60 s | Live, category change, ended |
| Movies | TMDB | Yes | Daily | In theaters, digital release |
| Manga | MangaDex | No | 30 min | New chapter |
| Game deals | IsThereAnyDeal | Yes | 2 h | Target price, % off, new low |
| Free games | GamerPower | No | 30 min | Giveaway |
| Patch notes | Steam news | No | 30 min | Update |
| Minecraft | Mojang version manifest, PaperMC Fill v3 | No | 15 min | Release, snapshot, Paper build |
| Feeds | RSS, Atom, JSON Feed | No | 15 min | New item |
| Web pages | Direct fetch | No | 30 min | Page changed |
| Rob Run | MetaForge | Optional | 3 min (5 if its data stops moving); followed servers every 10 min, then 3 min near the wipe | Server open, opening soon, wipe reminders, wiped, maintenance |

### Podcasts (Spotify)

- Use the **authorization code** login with the owner's account. Developers report 403 errors on metadata calls made with client credentials since the February 2026 changes.
- `GET /shows/{id}/episodes` is still available. The batch endpoint `GET /shows` was removed, so it is one request per show. Always send `market=US`. Search returns at most 10 results.
- **The login expires 6 months after it is granted**, and refreshing does not extend it. Save the grant date, show a countdown on the dashboard, and DM the owner a reconnect link 14 days and 3 days before.
- A 429 with reason `QUOTA_EXCEEDED` is different from a normal rate limit. Stop calling, tell the owner, and lengthen the interval. Spotify does not publish the quota number.
- Offer **Import my podcasts**, which reads `GET /me/shows` and lets the owner tick which to follow.
- **Artwork rules:** Spotify forbids cropping, blurring, or placing anything on top of cover art. Podcast cards use the side-by-side layout in section 6.
- Read first: [migration guide](https://developer.spotify.com/documentation/web-api/tutorials/february-2026-migration-guide), [building with agents](https://developer.spotify.com/personal/documentation/web-api/tutorials/building-with-ai), [design rules](https://developer.spotify.com/documentation/design).

### YouTube

- Most tutorials use the channel RSS feed. It has had repeated outages since December 2025, returning 404 for channels that exist. Use the **Data API as primary** and RSS only when the API is down or out of quota. Never treat an RSS 404 as a deleted channel.
- Read each channel's uploads playlist with `playlistItems.list`, which costs 1 unit out of 10,000 a day. Budget 8,000 units for checks:

  `interval in minutes = max(5, channels x 0.18)`

  That gives 5 minutes for 25 channels, 9 for 50, and 18 for 100.
- `search.list` has its own limit of **100 calls a day**. Resolve links and @handles with `channels.list` instead, and search only when someone submits a plain name.
- For each new video, call `videos.list` once for duration and live status. If it is 3 minutes or shorter, look for it in the channel's Shorts playlist (the channel ID with `UC` replaced by `UUSH`). That prefix is undocumented, so if it fails, fall back to duration alone.
- Filters: videos, Shorts, live, premieres, minimum length, title contains, title excludes. Shorts are **off** by default.
- Skip YouTube's push system. It needs a publicly reachable address, and this server stays private.

### TV (TVmaze and TMDB)

- TVmaze allows 20 requests per 10 seconds without a key. Refresh followed shows, save the next air times, and post when the time arrives. Re-check an episode just before posting in case it moved.
- Streaming shows often have a date but no air time, which makes the timestamp a placeholder. When the air time is blank, use a **default drop time** setting, with an override per show.
- If several episodes of a show release together, post one card such as "Season 3: 8 episodes".
- Spoiler-safe option per follow: hide the episode title and use show art instead of an episode still.
- Credit TVmaze (CC BY-SA) and TMDB on the dashboard's About page.

### Anime (AniList)

- The limit is 90 requests a minute on paper but currently **30**. Request all followed titles in one batched query, and honor `Retry-After`.
- Air times are for the original broadcast. Streaming sites can be later, so offer a **delay** per follow.
- The title language setting covers English, romaji and Japanese. The button uses AniList's streaming links when present.

### Twitch

- Poll `GET /helix/streams` with an app token. One request covers up to 100 channels. Twitch's WebSocket option allows only about 10 channels, and its webhooks need a public address.
- Remember the stream ID. If a stream drops and returns within 15 minutes, do not alert again.
- When the stream ends, edit the original message to show "Ended" and the length.

### Manga and movies

- MangaDex allows about 5 requests a second and requires a `User-Agent`. Stay at 2 a second. Download covers rather than hotlinking them.
- Several groups may upload the same chapter. Alert once per chapter number and language. Prefer the official publisher link when there is one, and credit MangaDex and the group otherwise.
- Some titles are missing from MangaDex. Check whether the MangaUpdates API can fill the gap, and report back before adding it.
- Movies use TMDB release dates for the US, with theatrical and digital as separate switches.

### Games

- Price rules per game: at or below a target, at least X% off, or a new all-time low. Alert once per sale, not on every check.
- Free games can be filtered by store and by type (full game or in-game loot).
- Paper: use `fill.papermc.io/v3`, since the old v2 API has been shut down. Send a `User-Agent` with contact details. Default to stable builds, with alpha and beta as options.

### Websites and feeds

- Given any link, look for a feed first. If there is none, offer to watch the page.
- Page watching: take a CSS selector in a Discord form and reply with the text it matched, compare normalized text, and show what changed. Ignore patterns for dates and counters. The dashboard adds a visual version of this in Phase 6.
- Send `ETag` and `If-Modified-Since`, respect `robots.txt`, and never check a page more often than every 15 minutes.
- **Security, required:** friends can submit links and the bot sits inside the owner's home network. Block every private, loopback, link-local and Tailscale address, check the resolved IP at connection time and after every redirect, allow only http and https, and cap size (5 MB) and time (15 s). Without this, someone could use the bot to reach the router or Jellyfin.
- New page watches from friends wait for the owner's approval.
- **Reddit is not supported.** Reddit switched off its RSS feeds on 13 November 2026 and closed self-service API access in 2025. If someone pastes a Reddit link, say so plainly.

### Rob Run (MetaForge)

- Added after Phase 7. `PLAN-ROBRUN.md` is its plan: new servers, the daily server, reminders before your own server wipes, and maintenance, from `metaforge.app/api/rob-run/servers`.
- No key needed (20 requests a minute per address); an optional `METAFORGE_API_KEY` gets its own limit. The bot stays under 10 a minute and credits MetaForge with a **Data: MetaForge** link on every Rob Run alert.

---

## 6. Visual design

### What is supplied

| Path | Contents |
|---|---|
| `brand/avatar.png`, `brand/avatar.svg` | The approved profile picture, 1024x1024 |
| `design/cards/*.png` | The 12 approved cards at 1200x630. **These are the target** |
| `design/cards/*.html` | The same 12 cards as markup, with every size, color and position. Open in a browser to inspect |
| `design/art/` | The sample artwork used in the cards. Reuse it in `fixtures/` |
| `design/art-effects.py` | Reference code for the Neon tint and the Manga halftone |

File names are `<theme>-<alert>`, such as `cinematic-episode`. "Saltwater Kings", "Tiny Workshop" and "Night Signal" are invented, so they are safe to use in tests and demos. If the HTML and this section disagree, follow the HTML.

### How to render

Satori turns the text and shapes into SVG, resvg turns that into a transparent PNG, and `sharp` places it over the artwork. This avoids running a browser next to Jellyfin.

All 12 designs were tried with Satori 0.65.0 and resvg 2.6.2. They work, with these rules:

1. **Keep photos and grain out of Satori.** With artwork embedded, single cards took up to 59 seconds. With artwork placed by `sharp` instead, each card tested took about half a second or less. Do all resizing, cropping, blurring, tinting, halftones and rounded corners in `sharp`, and cache the result per artwork.
2. **Never use `<br>`.** Satori turns the lines into side-by-side columns. Make each line its own block inside a column. The supplied HTML already does this.
3. **Give each font file its own family name.** Registering several files as "Dela Gothic One" made the cards silently fall back to a different font. Register the Latin and Japanese files under separate names and list both.
4. **Use static font files** from the `@fontsource` packages. Satori draws variable fonts at their default weight only.
5. Set `display: flex` on every element that has children. Satori requires it.
6. Bundle Noto Sans JP, KR and SC plus an emoji set, so other titles never show empty boxes.

Layer order, bottom to top: background color, artwork, grain, fades and shapes, text.

### Rules for every card

- Canvas is 1200x630. A Compact size is 1200x400. A Text only option sends no image.
- A phone shows the card roughly 315 to 350 px wide, so **no text smaller than 40 px** on the canvas.
- Each card has a label ("New episode"), a title, one subtitle line, and up to three facts. Anything else belongs in the text line or behind a button.
- **Titles use two lines at most.** Start at the size in the table below and step down until the title fits its area. At the smallest size, cut with an ellipsis.
- The Cinematic label color comes from the artwork. Lighten or darken it until it reaches 4.5:1 contrast for text and 3:1 for shapes. The other themes use their fixed accents.
- Add alt text to every image: the title and what happened.

### Layouts

| Layout | Used for | Arrangement | Approved example |
|---|---|---|---|
| **Backdrop** | TV, anime, movies, games | Large art with the text at the left | `*-episode` |
| **Screen** | YouTube, Twitch | Whole 16:9 thumbnail at the top right, uncovered. Label, channel and length at the top left. Title across the bottom | `*-video` |
| **Cover** | Podcasts, manga | Whole cover, uncropped, beside the text | `*-podcast` |
| **Plain** | Sites, patch notes, missing art | Large type and the category icon, no photo | To design |
| **List** | Digests, season drops | Up to six rows with small art, then "+ N more" | To design |

Design Plain and List in all four themes using the same fonts, colors and spacing, then show the owner before using them.

### Themes

Each theme is one file of settings (colors, fonts, corners, texture, fade style) used by both the cards and the dashboard.

| Theme | Background | Text | Accent | Fonts |
|---|---|---|---|---|
| **Cinematic** (default) | `#0B0B0E` | `#F4F1EA` | From artwork | Barlow Condensed 600/700, Barlow 500/600 |
| **Neon** | `#120A24` | `#F3ECFF` | `#2DE2FF` labels, `#FF3DBB` glow, `#FF8AD6` facts | Chakra Petch 600/700 |
| **Minimal** | `#F7F7F4` | `#16181A`, `#55595E` secondary | `#2F5BFF` | Hanken Grotesk 500/600/700 |
| **Manga** | `#FFFFFF` | `#0A0A0A` | `#E5262B` | Dela Gothic One |

Title size in px, from starting size down to smallest:

| Theme | Backdrop | Screen | Cover |
|---|---|---|---|
| **Cinematic** | 158 to 64 | 96 to 64 | 96 to 64 |
| **Neon** | 116 to 52 | 73 to 52 | 72 to 52 |
| **Minimal** | 124 to 56 | 92 to 56 | 84 to 56 |
| **Manga** | 81 to 48 | 60 to 48 | 65 to 48 |

In the Cinematic and Neon Screen layouts, the starting size fits one line only. A two-line title must be 72 px or smaller in Cinematic, and 60 px or smaller in Neon, to stay clear of the thumbnail.

What makes each theme itself:

- **Cinematic:** 28 px black bars at the top and bottom of the Backdrop layout, a dark fade from the left and another from the bottom, and film grain at 26%. Screen uses a blurred, dimmed copy of the thumbnail as its background. Cover uses a very dark shade of the cover's main color.
- **Neon:** artwork recolored by brightness, from deep purple through magenta to pale cyan. A thin cut-corner frame runs from cyan to magenta with a soft glow, and titles glow slightly.
- **Minimal:** 80 px margins, small art with 6 px corners, and one blue dot beside the label. No textures, shadows or lines.
- **Manga:** slanted panels with 10 px ink borders, halftone artwork, speed lines behind Screen, and red label boxes.

**Manga sound effects:** the large red Japanese lettering on the Backdrop layout is a sound effect. The sample reads ゴーン, a bell toll, because its art shows a bell. Real alerts use a fixed list: ドーン (a boom) for episodes, movies and games, and キター ("it's here!") for streams going live. Do not generate others. Add a setting to turn them off.

### Spotify podcasts

- Spotify's artwork rules override the theme. Never crop, tint, blur or cover a podcast cover. Effects apply only to the area around it.
- Use 8 px corners, and background `#191414` if no color can be extracted.
- Add the full Spotify logo, using the official file from Spotify's design page. The approved cards leave it out, so place it at the bottom right of the text area and show the owner.
- The button reads **Listen on Spotify**.

### Which theme wins

The follow's own theme, then the category's, then the server default. A channel message looks the same for everyone, so a personal theme applies only to that person's DMs.

**Custom themes:** in the dashboard, duplicate a theme and change its colors, fonts, corners, texture and layout, with a live preview.

### Brand

- **Profile picture:** use `brand/avatar.png` exactly as supplied. If the file is missing, its source is in the appendix.
- **Dashboard icon:** make the favicon and app icon from `brand/avatar.svg`.
- **Banner (to draw):** 680x240, built from overlapping approved cards fading into black, with the amber dot and arcs from the profile picture.
- **Category icons (to draw):** nine simple line icons drawn as one set. Do not imitate service logos.

---

## 7. Customization

**Per follow:** channel, theme, card size, accent color, filters, include and exclude words, delay, spoiler-safe, text template, buttons shown, and delivery (instant, daily digest or weekly digest).

**Per person:** ping, DM or silent for each follow, quiet hours, time zone, DM theme.

**Server-wide:** default theme, theme and channel per category, digest times, default drop time, follow limit per person (25 to start), and who may add page watches.

**Text templates** use variables such as `{name}`, `{title}`, `{season}`, `{episode}`, `{chapter}`, `{duration}`, `{price}`, `{discount}` and `{time}`. Unknown variables are rejected when saving, with a message naming the variable.

**Quiet hours in a shared channel:** the message still posts for everyone, without pinging the person who is in quiet hours. They get one DM summary when quiet hours end. Editing a message to add a mention does not trigger a ping, so a DM is the only way to do this.

**Settings order:** follow, then category, then server. The dashboard marks each value as inherited or changed, with a reset button.

---

## 8. Dashboard

| Page | Contents |
|---|---|
| Home | What is coming in the next 7 days, recent alerts, anything needing attention |
| Follows | Search, filter by category or person, bulk edit, import podcasts |
| Follow editor | All settings beside a live preview of the Discord message, plus **Send test** |
| Themes | Gallery and editor |
| Activity | Every event and what happened to it: sent, filtered out, held, or failed, with the reason and a **Resend** button |
| Connections | Status of each service, quota used today, Spotify reconnect countdown |
| Settings | Server defaults, channels, people, backup and restore |

- The preview uses the same renderer as the bot, so what it shows is exactly what gets posted.
- It must work well on a phone, with full keyboard support and reduced-motion respected.
- The dashboard theme follows the server default, and can be set separately.

**Access**

- The app listens on `127.0.0.1:8420` only. `tailscale serve` provides a private HTTPS address reachable from the owner's own devices.
- Run `tailscale serve status` first. If Jellyfin already uses it, choose another HTTPS port and leave the existing entry alone.
- Accept requests only when the `Tailscale-User-Login` header matches `OWNER_TAILSCALE_LOGIN`. This is safe only because the app is not reachable any other way, so never bind it to `0.0.0.0`.
- Check the `Origin` header on every change.
- Never turn on Tailscale Funnel, which would make it public.

---

## 9. What the owner sets up

Claude Code writes `docs/SETUP.md` with exact steps for each. `npm run doctor` then reports each key as working, missing or rejected, without printing it.

| Item | Where | Needed by |
|---|---|---|
| Discord bot token, server ID, owner ID | Discord Developer Portal | Phase 1 |
| Profile picture: upload `brand/avatar.png` to the bot | Discord Developer Portal | Phase 1 |
| Tailscale on the server and your devices | tailscale.com | Phase 3 (Spotify login), Phase 6 |
| YouTube Data API key | Google Cloud Console | Phase 3 |
| Spotify app, with the dashboard's `https://.../auth/spotify/callback` address | Spotify Developer Dashboard | Phase 3 |
| Twitch app | Twitch Developer Console | Phase 3 |
| TMDB key | themoviedb.org | Phase 4 |
| IsThereAnyDeal key | isthereanydeal.com/apps | Phase 5 |
| MetaForge key (optional) | metaforge.app/profile#api-keys | Rob Run |

The bot needs the `Guilds` intent only, with no privileged intents. Permissions: View Channels, Send Messages, Embed Links, Attach Files, Read Message History. Add Manage Channels only if `/setup` should create channels.

---

## 10. Phases

### Phase 0: Check the server and create the project
- Read-only report: Ubuntu version, CPU type, free memory and disk, Docker, Tailscale, ports in use, and how Jellyfin runs. Change nothing. If Claude Code is working from the repo and not on the server itself, write `scripts/server-check.sh` for the owner to run there and send back. It must not print any keys or passwords.
- Set up `CLAUDE.md`, linting, type checks, tests, and a CI run on each push. Confirm that `brand/` and `design/` are in the repo.

**Done when:** the owner has seen the report, and CI passes on an empty app.

### Phase 1: The engine
- Database, scheduler, events, deliveries, retries, fake source, and the basic bot with `/status` and `/test`.
- Docker setup with limits of 1 CPU and 768 MB so Jellyfin keeps priority. Deploy to the server now, and again after every phase, with one `scripts/deploy.sh` that the owner can run there.

**Done when:**
- A fake event posts once to a real channel.
- Killing the container in the middle of a send and restarting it gives exactly one message.
- Following a source with 15 old items posts nothing.
- A title containing `@everyone` pings nobody.

### Phase 2: The look
- Build the renderer and the Backdrop, Screen and Cover layouts in all four themes, to match `design/cards/`.
- Design the Plain and List layouts, the banner and the category icons.
- `npm run gallery` builds a page showing every layout in every theme, with each rendered card beside its approved file.

**Done when:**
- The 12 rendered cards match the approved files side by side, with the same fonts, sizes, positions and line breaks.
- The owner has approved Plain, List, the Spotify logo placement, the banner and the icons.
- These all render cleanly: a 120-character title, a Japanese title, an emoji title, very light art, very dark art, and no art.
- A card renders in under 2 seconds on the server.
- Cards are readable at 315 px wide.
- A phone's lock screen shows the alert text.

### Phase 3: YouTube, Twitch, podcasts
- The three sources, `/setup`, `/follow`, `/unfollow`, `/following`, `/edit`, `/theme`, and the alert buttons.
- Spotify login, reconnect reminders, and podcast import. This needs the small web server and the private Tailscale address from section 8, so set those up here with only the Spotify callback page. The rest of the dashboard comes in Phase 6.
- The "While I was offline" digest, using the List layout.

**Done when:**
- A real upload, stream and podcast episode each arrive correctly.
- Two people following one channel get one message with two pings.
- With the YouTube API turned off, RSS takes over. With both off, the owner gets one DM.

### Phase 4: TV, anime, movies, manga
- The four sources and `/upcoming`.

**Done when:**
- An episode posts within 2 minutes of its listed air time.
- An episode moved to another day does not post on the old one.
- An 8-episode drop makes one card.
- Two groups uploading the same chapter make one alert.

### Phase 5: Games and websites
- Deals, giveaways, patch notes, Minecraft and Paper, feeds, and page watching.

**Done when:**
- A sale alerts once, not on every check.
- Tests prove the bot refuses `localhost`, home-network addresses, Tailscale addresses, and a public link that redirects to any of them.
- A page with a changing clock does not alert when the clock is ignored.

### Phase 6: Dashboard and deep customization
- All dashboard pages, text templates, digests, quiet hours, `/me`, and custom themes.

**Done when:**
- The preview image and the posted image are identical.
- Every filtered or held alert shows its reason in Activity.
- The dashboard opens from the owner's phone on mobile data, and does not open from a device outside the Tailscale network.

### Phase 7: Hardening
- Nightly database backup keeping 14 copies, a tested restore, log rotation, and artwork cleanup after 30 days.
- `docs/SETUP.md`, `docs/OPERATIONS.md` (update, back up, restore, rotate a key), and `docs/ADD-A-SOURCE.md`.

**Done when:**
- A backup restores onto a clean folder and the bot picks up where it left off with no repeats.
- After a server reboot the bot returns by itself.
- It has run for 7 days with no missed or duplicate alerts in Activity.

---

## 11. Known risks

| Risk | Plan |
|---|---|
| Spotify tightens its API again | Podcasts are one isolated source. Most shows can also be followed by feed with `/follow` |
| AniList or MangaDex goes down | Saved schedules still post on time. Other sources are unaffected |
| Air times are wrong or late | Per-follow delay, plus the last-minute re-check |
| Jellyfin slows down during rendering | CPU and memory limits, at most 2 renders at once, and artwork kept out of Satori (section 6) |
| Alerts get noisy | Shorts off by default, filters, digests, quiet hours, and pause |

---

## Appendix: profile picture source

The same file as `brand/avatar.svg`.

```svg
<svg width="1024" height="1024" viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg">
<defs>
<radialGradient id="s1" gradientUnits="userSpaceOnUse" cx="846" cy="322" r="620">
<stop offset="0" stop-color="#3A2410"/>
<stop offset="1" stop-color="#3A2410" stop-opacity="0"/>
</radialGradient>
<radialGradient id="s2">
<stop offset="0" stop-color="#FFB65C" stop-opacity=".7"/>
<stop offset="1" stop-color="#FFB65C" stop-opacity="0"/>
</radialGradient>
</defs>
<rect width="1024" height="1024" fill="#0B0B0E"/>
<rect width="1024" height="1024" fill="url(#s1)"/>
<g transform="translate(512 512) scale(0.87) translate(-572 -468)">
<path d="M160.0 730.0 L282.0 330.0 L378.0 330.0 L500.0 730.0 L408.0 730.0 L386.6 660.0 L273.4 660.0 L252.0 730.0ZM330.0 474.3 L294.1 592.0 L365.9 592.0ZM524.0 330.0 L620.0 330.0 L620.0 481.2 L662.9 409.2 L784.9 409.2 L736.8 490.0 L846.0 730.0 L721.6 730.0 L659.7 594.0 L620.0 594.0 L620.0 730.0 L524.0 730.0Z" fill="#F4F1EA"/>
<circle cx="846" cy="322" r="150" fill="url(#s2)"/>
<circle cx="846" cy="322" r="58" fill="#FFB65C"/>
<path d="M858.8 216.8 A106 106 0 0 1 951.2 309.3" fill="none" stroke="#FFB65C" stroke-width="32" stroke-linecap="round" opacity="1"/>
<path d="M866.5 153.2 A170 170 0 0 1 1014.8 301.6" fill="none" stroke="#FFB65C" stroke-width="32" stroke-linecap="round" opacity="0.6"/>
</g>
</svg>
```
