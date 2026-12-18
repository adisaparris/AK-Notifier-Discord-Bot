# AK Notifier

The build plan is `PLAN.md`; Rob Run, added after Phase 7, has its own, `PLAN-ROBRUN.md`.
These working rules are copied from `PLAN.md`'s section 1.

## Working rules

1. Build one phase at a time, in order. At the end of a phase, run its checks, show the owner the result, and stop until they say to continue.
2. Never ask the owner to paste a key, token or password into chat. They go in `.env` on the server, which is git-ignored. Keep `.env.example` current.
3. Everything must run without real keys. Each source has saved sample responses in `fixtures/`, and `npm run demo` drives the whole bot from them.
4. Tests never call a live service.
5. Before coding a source, open its current docs and confirm the endpoint, limit and login method in section 5. If something has changed, say so before working around it.
6. The server also runs the owner's Jellyfin. Do not touch Jellyfin's files, containers, ports or settings. Do not reboot the machine or upgrade system packages without asking.
7. The card designs are approved. Match the files in `design/cards/`, and do not restyle them. After any card change, render it to PNG, open it, and compare it side by side with the matching file before calling it finished.

## Commands

| Command                  | What it does                                       |
| ------------------------ | -------------------------------------------------- |
| `npm run check`          | Lint, format check, type check and tests, as in CI |
| `npm run lint`           | ESLint, with type-aware rules                      |
| `npm run lint:sh`        | ShellCheck on `scripts/*.sh`                       |
| `npm run format`         | Prettier (skips `brand/`, `design/` and the plans) |
| `npm run typecheck`      | `tsc --noEmit` on the bot, then on the dashboard   |
| `npm test`               | Vitest                                             |
| `npm run build`          | Compile `src/` and the dashboard to `dist/`        |
| `npm start`              | Run `dist/index.js` (reads `.env` if there is one) |
| `npm run demo`           | The whole engine on fixtures, offline, no keys     |
| `npm run demo:dashboard` | The dashboard on fixtures, at 127.0.0.1:8421       |
| `npm run doctor`         | Report each setting as working, missing, rejected  |
| `npm run fake`           | Drive the test source (`-- --help`)                |
| `npm run gallery`        | Every card layout in every theme, in `gallery/`    |
| `npm run brand`          | Redraw the banner and icons (approved: ask first)  |

## Notes

- Node 24 (see `.nvmrc`). TypeScript stays on 6.0 until typescript-eslint supports 7.
- `brand/` and `design/` are supplied and approved. The banner and icons were drawn in Phase 2 and
  approved by the owner, along with the Plain and List layouts and the Spotify logo placement.
  `test/supplied-assets.test.ts` fails if any of their files change. Refresh
  `test/supplied-assets.sha256` only when the owner supplies or approves a new version.
  The Rob Run cards were approved in all four themes after Phase 7: the Plain layout, the
  cracked-safe icon (`EXTRA_ICONS` in `src/render/icons.ts`) and the Cinematic accents
  (`ACCENTS` in `src/providers/robrun/openings.ts`).
- On the server: `scripts/deploy.sh` installs or updates, `scripts/doctor.sh` checks settings,
  `scripts/fake.sh` drives the test source. Node is not installed there; everything runs in Docker.
- `scripts/deploy.sh` only touches its own Compose project, `ak-notifier`. `test/deploy.test.ts`
  enforces that, and that it never prints a value from `.env`.
- `scripts/server-check.sh` must stay read-only and must never print a secret.
  `test/server-check.test.ts` enforces both.
- The web server (`src/web/`) serves the Spotify login and the dashboard. It listens on
  `127.0.0.1:8420`; in Docker it binds inside the container and `compose.yaml` publishes it on
  `127.0.0.1` only. `tailscale serve` on port 8443 gives it HTTPS. It refuses any request whose
  `Tailscale-User-Login` is not `OWNER_TAILSCALE_LOGIN`, and any change without our `Origin`.
  Never bind it to `0.0.0.0` on the host, and never use Tailscale Funnel. `test/web.test.ts`
  checks all of this.
- `scripts/deploy.sh` makes `APP_SECRET` once if it is empty, and never prints it. It encrypts
  the saved Spotify login. It also appends settings that `.env.example` gained to an existing
  `.env` (with their notes, never changing a line already there), and re-runs itself when
  `git pull` changed it, because bash keeps running the old copy. So a new setting needs only
  a line in `.env.example`.
- `fixtures/youtube`, `fixtures/twitch`, `fixtures/spotify`, `fixtures/tvmaze`, `fixtures/tmdb`,
  `fixtures/anilist` and `fixtures/mangadex` are saved API answers. `FixtureWeb` serves them in
  tests and `npm run demo`; `web.turnOff(host)` makes a service fail. The TV, anime, movie and
  manga half of the demo (`src/demo-releases.ts`) runs on its own clock from 15 December 2026,
  so the saved schedules line up.
- TV, anime and movies are `schedule` sources: a check saves what is ahead in the `upcoming`
  table, and the source is checked again at each air time before anything posts. A release with
  only a date goes out at the drop time (`/setup`, or per follow in `/edit`), in
  `DEFAULT_TIME_ZONE`. `/upcoming` reads that table and never calls a service.
- MangaDex turns hotlinked images away: covers are downloaded when the card is drawn, never given
  to Discord as a link. Every MangaDex request sends our User-Agent and no Via header. Alerts
  credit the group, and MangaDex unless the button already does.
- Links people give (feeds, watched pages) only ever go through `src/net/safe-fetch.ts`: http and
  https on ports 80 and 443, the resolved address checked at connection time and after every
  redirect (no private, loopback, link-local, Tailscale or reserved address), 5 MB and 15 s at most.
  `test/safe-fetch.test.ts` enforces it. Never fetch a user's link with plain `fetch`.
- `fixtures/itad`, `fixtures/gamerpower`, `fixtures/steam`, `fixtures/mojang`, `fixtures/paper` and
  `fixtures/sites` are Phase 5's saved answers (`games-fixtures.ts`, `sites/fixtures.ts`).
  `src/demo-games-sites.ts` runs on its own clock from 16 December 2026.
- IsThereAnyDeal's terms: credit it ("· IsThereAnyDeal" on deal alerts) and never change its data
  or links. GamerPower asks for a link back ("via GamerPower"). PaperMC's Fill v3 refuses requests
  without a User-Agent that has contact details: keep the repo URL in `USER_AGENT`.
- Watched pages respect `robots.txt` (feeds don't need to) and are never checked more often than
  every 15 minutes. A friend's page watch waits in `watch_requests` until the owner approves it
  from the DM.
- TMDB's logo and notice ("This product uses the TMDB API but is not endorsed or certified by
  TMDB."), and TVmaze's CC BY-SA credit, are on the dashboard's About page. The logo is
  `dashboard/public/tmdb.svg`, TMDB's own file unchanged, and stays smaller than our mark.
- The dashboard (Phase 6) is React and Vite in `dashboard/`, built into `dist/dashboard` by
  `npm run build`. It talks only to `/api/*` (`src/web/dashboard.ts`, `follows-api.ts`,
  `settings-api.ts`); `src/web/api-types.ts` holds the types both sides use and imports nothing.
  Its previews and Send test call `renderAlert`, the code that posts alerts, so the preview is
  the posted image byte for byte (`test/dashboard-api.test.ts`). No inline scripts: the CSP
  allows only our own.
- `npm run demo:dashboard` serves the dashboard on fixtures at `http://127.0.0.1:8421`, with a
  throwaway database and a proxy standing in for `tailscale serve`.
- Settings go follow, then kind of alert (category), then server, then the built-in default.
  Held alerts (quiet hours, digests) are pending deliveries with a future time and a note; every
  filtered or held one has a reason that Activity shows.
- A restore from the dashboard is staged beside the database and swapped in at the next start
  (`src/db/backup.ts`); the old database is kept as `.before-restore-<time>`.
- Phase 7's housekeeping (`src/core/housekeeping.ts`) runs every 5 minutes: the nightly backup at
  3:30 AM in `DEFAULT_TIME_ZONE` into `data/backups` (14 kept, each checked before it is kept,
  retried hourly with a DM if it fails), and cards unused for 30 days deleted.
- No repeats after a restore (`src/core/restore.ts`): at the start that swaps it in, anything due
  before the cut (the replaced database's last heartbeat, or the restore time) is skipped with a
  reason and Resend, and so is a new find due before it, for a day. `test/phase7.test.ts` restores
  onto a clean folder and checks this, and so does the demo's last part (`src/demo-backup.ts`).
- Activity's "Last 7 days" (`src/core/report.ts`) lists repeats and possible misses, and the
  starts recorded in `runs:recent`.
- `scripts/backup.sh` and `scripts/restore.sh` touch only the `ak-notifier` project and `data/`
  (`test/backup-scripts.test.ts`). `deploy.sh` backs up before it updates, and checks read-only
  whether Docker starts at boot; it never enables it.
- `docs/OPERATIONS.md` (update, back up, restore, change a key, reboots) and `docs/ADD-A-SOURCE.md`
  are for the owner and the next person to add a service: keep them current.
- Rob Run (`PLAN-ROBRUN.md`, `src/providers/robrun/`, `src/core/robrun.ts`, `src/discord/robrun*.ts`):
  two sources share one MetaForge client capped at 10 requests a minute. `robrun-openings` keeps
  one follow per region and type in the Rob Run channel (`robrun:channel`, else the games
  channel); each person's settings (`robrun:person:<id>`, from `/robrun alerts`) make them a
  subscriber with options. The provider's `audience` hook picks who an alert is for: the
  channel message pings only them, and nothing posts if nobody matches. `robrun-server` follows
  one server (`region:type:id:startTs`) until it wipes, then ends the follow (`ended_at`).
- MetaForge's `closed`, `maintenance` and `firstSeen` are undocumented: every answer is
  schema-checked, and without them Rob Run carries on with less and DMs the owner once.
  Unavailable, failed or empty is never proof of a wipe. Every Rob Run alert, `/robrun next`
  and the dashboard link to MetaForge ("Data: MetaForge"). No Rob Run or MetaForge logos.
- `fixtures/robrun` are MetaForge's saved lists; `RobRunWorld` (`src/providers/robrun/fixtures.ts`)
  opens and closes servers, starts maintenance and answers 429 in tests, `npm run demo`
  (`src/demo-robrun.ts`, on its own clock from 17 December 2026 21:11 UTC) and the dashboard demo.
