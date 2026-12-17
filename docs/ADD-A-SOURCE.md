# Adding a source

A source is one service the bot checks, such as YouTube or GamerPower. Adding
one means one folder under `src/providers/`, its saved answers under
`fixtures/`, and tests. The engine does the rest: what is new, who gets it,
retries, digests, quiet hours, Activity and the dashboard. Read
[PLAN.md](../PLAN.md) section 4 for how the parts fit.

Before writing code, read the service's current documentation (rule 5 in
`CLAUDE.md`).

## 1. Check the service's docs

Open the service's own docs, not a blog post, and write down in PLAN.md
section 5, with the date you checked:

- **The endpoint** you will call, and what it returns.
- **The limit:** requests a second, a day, or a quota in units.
- **The login:** none, a key in a header, or OAuth (which needs the web
  server and a page, as Spotify has).
- **The terms:** a credit, a link back, a User-Agent with contact details,
  anything about images or caching.

If something differs from what PLAN.md says, stop and tell the owner before
working around it.

## 2. Save its answers

Call the service once by hand and save real responses in
`fixtures/<source>/`: a normal answer, one with something new in it, an empty
one, and each error you handle (a bad key, out of quota, not found). Trim them
to what the bot reads. Replace real names with invented ones (as Tiny Workshop
and Lantern Harbour are) and remove anything personal. Never save a key.

Then write `src/providers/<source>/fixtures.ts`, which serves them from
memory with `FixtureWeb` (see `src/providers/youtube/fixtures.ts` or
`src/providers/games-fixtures.ts`):

- `web.route(host, (url, init) => …)` answers requests to the service's host
  with the saved file that fits the request.
- A small piece of state moves the service on to its next saved answer, such
  as `youtube.publish(videoId, at)` or a sale starting.
- `web.turnOff(host)` makes the service fail, for the outage tests.

## 3. Write the provider

`src/providers/<source>/index.ts` exports `create<Source>Provider(options)`,
which returns a `Provider` (`src/providers/types.ts`). The parts:

| Part                                     | What it does                                                                                                                                                                              |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`, `label`, `category`                | The source's name in commands and the dashboard, and the kind of alert it is. Use an existing category: a new one needs a card layout, an icon and a channel, which are the owner's call. |
| `mode`                                   | `poll` checks on an interval. `schedule` is for services that know air times ahead: items still ahead are saved for `/upcoming`, and the source is checked again at each time.            |
| `resolve(input)`                         | What someone typed in `/follow` (a link, a handle, a name) to a list of matches.                                                                                                          |
| `check(sources, ctx)`                    | Everything each source has now, old and new alike. The engine decides what is new: the first check records what is already there, and posts nothing.                                      |
| `intervalMs(count)`                      | How often to check, from the limit in step 1 and how many sources share it.                                                                                                               |
| `card(event, source, filters)`           | What the alert shows: label, name, title, up to three facts, art, the button.                                                                                                             |
| `filters`, `filterToggles`, …, `accepts` | The follow's options in `/edit` and the dashboard, as a zod schema; `accepts` says why an item was filtered out, for Activity.                                                            |
| `unavailable()`                          | Why it can't be used now, such as a missing key. The source is still listed and says so.                                                                                                  |
| `audience(event, follow, people, now)`   | Optional. For a follow shared by people with their own settings (Rob Run): who of them this alert is for. The channel message pings only them, and nothing posts if nobody matches.       |

Rules every source follows:

- **Requests** go through `request`/`requestJson` in `src/providers/http.ts`,
  which send our `USER_AGENT`, and take `fetch` from the options so the tests
  can pass `FixtureWeb`'s.
- **Links people give** (a feed, a page) only ever go through
  `src/net/safe-fetch.ts`, as `safeFetch` in the options. Never plain `fetch`.
- **Limits:** count quota with `ctx.countApiCall(service)`, space requests with
  `src/providers/pace.ts`, and honour `Retry-After`. A whole-service failure
  (down, out of quota, key refused) is `scope: 'service'`, so the owner gets one
  message, not one per follow.
- **A moment not to miss** (Rob Run's warning 15 minutes before the daily
  server): return `checkAgainAt` with the check's result, and the next check is
  no later than that.
- **Images** the service turns away when hotlinked (as MangaDex does) are
  downloaded when the card is drawn, never given to Discord as a link.
- **Credits** a service's terms ask for go in the card's `credit`, and on the
  dashboard's About page (`dashboard/src/pages/About.tsx`).
- **Keys** go in `src/core/config.ts`, in `.env.example` with a note on where to
  get one, and in `src/doctor-sources.ts`, which checks the key with the service
  without printing it. `deploy.sh` adds the new line to existing `.env` files.

## 4. Register it

- `src/providers/index.ts`: add it to `createSources`.
- `src/discord/commands.ts`: add it to `FOLLOW_TYPES`, the `/follow` choices.
- `src/web/settings-api.ts`: its name in `SERVICE_NAMES` if it counts quota,
  for the dashboard's Connections page.

## 5. Test it

Write `test/<source>.test.ts` against the fixtures (see `test/phase5.test.ts`).
Tests never call a live service. Cover at least:

- `resolve` finds it from each kind of input, and says nothing for junk.
- The first check posts nothing; a new item then posts once, with its card.
- Each filter turns away what it should, with the reason Activity shows.
- The service going down: no alerts lost, one message to the owner, and it
  catches up when it is back.
- A bad key or the quota running out, as the service really answers.

## 6. Add it to the demo

Add a few steps to `src/demo.ts` (or `src/demo-games-sites.ts` /
`src/demo-releases.ts`, which run on their own clocks) so that `npm run demo`
follows it, sees something new, and posts it. The demo uses the same fixtures
and needs no key.

## 7. Check

```bash
npm run check
```

```bash
npm run demo
```

If the source changes how a card looks, run `npm run gallery`, open the
pictures, and compare them side by side with `design/cards/` before calling it
done (rule 7). The approved designs are not restyled.

Then update `docs/SETUP.md` with how the owner gets a key, if it needs one.
