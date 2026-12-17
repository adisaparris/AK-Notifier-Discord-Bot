# AK Notifier add-on: Rob Run server wipes

This adds Rob Run to AK Notifier. It builds on `PLAN.md`, and every working rule there still applies. Save this file in the repo root as `PLAN-ROBRUN.md`.

**When to build it:** after Phase 3 of `PLAN.md`, because it needs the engine, the card renderer, follows and alert buttons. If the project isn't there yet, commit this file, finish the current phase, and come back to it after Phase 3.

API facts here were checked against live responses on 15 December 2026.

---

## 1. How wipes work in Rob Run

There is no single wipe day. This shapes the whole feature.

- Each server (the game calls it a State) runs for **7 days from the moment it opened**, then wipes and closes for good.
- New servers open all day. Each region also opens a **daily server** at a fixed time: 01:00 UTC for the US and 17:00 UTC for Europe.
- So "a server wiped" and "a fresh server opened" are separate events, on different servers.

**Why the filters matter.** Live server counts divided by 7 give roughly this many new servers a day:

| | Fresh Fish | Seasoned |
|---|---|---|
| **US** | 17 | 9 |
| **Europe** | 51 | 11 |

Alerting on everything would mean about 89 messages a day. The default is the daily server only, which is one a day for each region and type.

### Server types

| Shown in the bot | API `type` | Who can join | Default |
|---|---|---|---|
| **Fresh Fish** | `first-timers` | Anyone | On |
| **Seasoned** | `veterans` | 500 years of jail time or $17.99 in purchases, plus TPM 2.0 and Secure Boot | Off |
| **Career Criminals** | Not in the API yet. Likely `repeat-offenders` | Not announced | Hidden |

The game and fan sites use both sets of names. Use the left column everywhere people can see, and accept either name as input.

Build the type list from the `types` array in the API response, not from a fixed list. When a new type appears, add it switched off and DM the owner once. If its name is "Repeat Offenders", show it as Career Criminals. For anything else, show the API's own name.

---

## 2. What people can turn on and off

### Alerts

| Alert | What it says | Default |
|---|---|---|
| **Fresh server open** | A new server of a type and region you chose has opened | On |
| **Opening soon** | The daily server opens in 15 minutes | Off |
| **My server: reminders** | Your own server wipes in 24 hours, 6 hours, 1 hour or 15 minutes | 24 hours and 1 hour |
| **My server: wiped** | Your server has wiped, and when the next one opens | On |
| **Maintenance** | Rob Run maintenance started or ended | Off |

### Filters

| Setting | Choices | Default |
|---|---|---|
| Server type | Fresh Fish, Seasoned, plus any new type | Fresh Fish |
| Region | US, Europe | US |
| Which servers | Daily server only, or every new server | Daily only |
| Limit (every new server) | At most one alert per 15 minutes, 1 hour, 3 hours or 6 hours | 1 hour |

**Everyone has their own settings.** One friend can choose Seasoned in the US while another chooses Fresh Fish in both regions. The bot posts one message per server opening and pings only the people whose settings match. If nobody's settings match, it posts nothing.

With "every new server", the limit combines openings: show the newest server, then "+3 more since the last alert".

Rob Run alerts go to the games channel unless the owner picks another in `/setup`. The shared options from `PLAN.md` (theme, card size, pause, quiet hours, alerts by DM) apply to Rob Run as soon as each one is built. Quiet hours and DMs arrive in Phase 6.

### Commands

| Command | What it does |
|---|---|
| `/robrun alerts` | Opens your private settings panel, with toggle buttons for types, regions and alerts |
| `/robrun server` | Follows the server you play on, by ID or name |
| `/robrun next` | Shows the next daily openings, and the newest server of each type and region |

`/robrun server` details:

- Accept the ID as the game shows it, such as `US-0 6330` or `eu-0 5450`, and also just `6330`. In-game `us` is `na` in the API.
- Names repeat across servers, so never match on a name alone. Show a menu with name, ID, region, type, and time left before the wipe.
- Someone can follow more than one server.

---

## 3. The API

Base URL `https://metaforge.app/api/rob-run`. Docs: https://metaforge.app/api-access/rob-run

### The only endpoint this needs

`GET /servers?region=na&type=first-timers&sort=age&desc=0&page=1`

| Parameter | Values |
|---|---|
| `region` | `eu` or `na`. Defaults to `eu`, so always send it |
| `type` | `first-timers` or `veterans`. Defaults to `first-timers`, so always send it |
| `sort`, `desc` | `sort=age&desc=0` returns the newest first |
| `q` | Search by name or ID |
| `page` | 25 servers a page |

### Fields to use

| Field | Meaning |
|---|---|
| `servers[].id`, `name` | Server ID (a number) and name |
| `servers[].startTs` | When it opened, in milliseconds |
| `servers[].scheduled` | `true` for the daily server. It does not mean "opens in the future" |
| `region.nextScheduledTs` | When the region's next daily server opens |
| `region.fetchedAt` | When MetaForge last refreshed this region |
| `region.closed[]` | The 50 most recently closed servers of the requested type, with `id`, `startTs` and `lastSeen` |
| `region.unavailable` | `true` when MetaForge has no data for the region |
| `types[]` | Every server type, with its ID, name and count |
| `maintenance` | `active`, `since`, `endedAt`, `notice` |

**The wipe time is `startTs` plus 7 days.** Twelve closed servers were checked, and each was last seen between 0 and 10 minutes before that point.

**Some of these fields are not in MetaForge's docs:** `closed`, `maintenance` and `firstSeen` appear in live responses only, so they could change without notice. Check every response against a schema. If `closed` goes missing, fall back to "the server is no longer listed". If `maintenance` goes missing, switch that alert off. DM the owner once either way.

### Fields to avoid

- `wipes` and `peak` were 0 on every server checked, and `recordedSince` was always empty. Do not use them to detect a wipe.
- `occupancy` is a small number (0 to 3 was seen) that the docs do not explain. It is not a player count, so do not show it.
- `fullAt` is not explained either. Do not build a "server is full" alert on it.
- `/servers/{region}/{id}/history` returns 404 until history exists. This feature does not need it.

### Confirm before coding

Save real responses into `fixtures/robrun/`, then check two things and report back:

1. That the response still has every field in the table above.
2. That Europe's daily servers are marked `scheduled: true` and open at 17:00 UTC, for both types. This is already confirmed for the US: both types had one that opened at exactly 01:00:00 UTC.

### Limits and credit

- Without a key, the limit is **20 requests a minute** per IP address. A free key from https://metaforge.app/profile#api-keys has its own limit. Read it from `METAFORGE_API_KEY` and send it as `X-API-Key`. Everything must also work without a key.
- **Check every 3 minutes.** MetaForge asks apps not to poll faster than its data changes, and its data appeared to refresh every few minutes. If `fetchedAt` has not moved for three checks, slow down to every 5 minutes until it does.
- Only check the regions and types somebody has switched on. That is at most 4 requests per round today.
- Look up followed servers with `q=<id>`, matching on `startTs` too. Every 10 minutes is enough, then every 3 minutes from 15 minutes before the wipe.
- Cap the whole feature at 10 requests a minute.
- Send a `User-Agent` that names the bot and gives a contact, such as `AK-Notifier/1.0 (contact)`.
- `/robrun next` reads saved data and never calls the API. `/robrun server` makes one search in each region and type when submitted.
- On a 429, stop and wait the number of seconds in `Retry-After`.
- **Credit is required.** MetaForge asks bots to show a visible link to metaforge.app wherever its data appears. Put a **Data: MetaForge** link button on every Rob Run alert and on `/robrun next`, and a link in the dashboard.

---

## 4. How it fits the existing code

Add two providers in the `games` category. The provider interface does not change.

| Provider | Mode | One source is |
|---|---|---|
| `robrun-openings` | `poll` | One region and type, such as US Fresh Fish |
| `robrun-server` | `schedule` | One server, keyed by region, ID **and** `startTs` |

IDs are only four digits and could be reused, so `startTs` must be part of every key.

### Database changes

- `subscribers.options` (JSON): one person's choices on a shared follow, such as daily only, the limit, and reminder times.
- `follows.ended_at`: marks a followed server as finished after its wipe. Keep the record, hide it from `/following`, and stop checking it.

### Rules that must be right

**Openings**

- The first check records every current server as already seen and alerts on none.
- A new opening is a `region + id + startTs` not seen before. If the whole first page is new, read further pages until a known server appears.
- MetaForge sometimes lists a server late (28 minutes in one case). Alert if it opened within the last 2 hours. If it is older, record it and stay quiet.
- After downtime, do not replay every opening. Post only the latest daily server if it opened within the last 12 hours, and skip the rest.
- Take the daily time from `nextScheduledTs`, never from a fixed clock time. Openings can run late, so keep watching for 90 minutes. If nothing opens, write it to Activity and do not alert.
- "Opening soon" fires once per opening, even if `nextScheduledTs` moves.

**My server**

- Save the wipe time when the follow is created. Reminders then work even if MetaForge is down.
- Skip reminders that are already in the past when someone follows a server. After downtime, send only the most recent one that still makes sense, and never a reminder after the wipe.
- Call it wiped when the 7 days are up **and** the server is in `closed`, or missing from two checks in a row. If MetaForge is unavailable, wait up to 2 hours, then post "should have wiped by now".
- If a server disappears more than 30 minutes early, say it closed early. First require three checks in a row with the region available and no maintenance.
- A region marked `unavailable`, a failed request or an empty list is never proof of a wipe.

**Cycle length**

- The developer has said 7 days may change. Keep it as one setting, `ROBRUN_CYCLE_HOURS=168`.
- Once a day, compare it with the real lifetime of recently closed servers. If the middle value is off by more than an hour, DM the owner. Never change it automatically.

---

## 5. The alerts

### Text

Put the important part first, as in `PLAN.md`. Use Discord timestamps so each person sees their own time zone.

```
Fresh Fish server open: US 6330 Nuevo Cerro. Wipes <t:...:F>  @Adisa
US Fresh Fish daily server opens <t:...:R>  @Adisa
Your server wipes in 1 hour: US 6330 Nuevo Cerro  @Adisa
Your server wiped: US 6330 Nuevo Cerro. Next daily server opens <t:...:R>  @Adisa
Rob Run maintenance has started  @Adisa
```

Check these on a real phone. If a lock screen shows the raw `<t:...>` code, write the time out in the owner's time zone and keep the Discord timestamp on a second line.

### Buttons

| Alert | Buttons |
|---|---|
| Fresh server open | **This is my server**, **Ping me for these**, **More**, **Data: MetaForge** |
| My server reminder | **Change reminders**, **More**, **Data: MetaForge** |
| My server wiped | **Pick my next server**, **More**, **Data: MetaForge** |

**This is my server** follows that server in one press, so nobody has to type an ID. **Pick my next server** lists the newest servers of the same type and region.

### Cards

Use the **Plain** layout from `PLAN.md` in the active theme, with one new category icon: a cracked safe, drawn to match the other nine.

| Part | Opening | Wipe |
|---|---|---|
| Label | Fresh Fish server open | Server wiped, or Wipes in 1 hour |
| Title | Nuevo Cerro | Nuevo Cerro |
| Subtitle | US 6330 | US 6330 |
| Fact | Daily server, or New server | Fresh Fish |

- Never put a clock time on the image. An image cannot adjust to each person's time zone.
- The Plain layout has no artwork to take a color from, so in Cinematic use `#4FE0C4` for Fresh Fish, `#FFB65C` for Seasoned and `#FF5A3C` for wipes. Other themes keep their own accents.
- Do not use Rob Run or MetaForge logos, screenshots or artwork.
- Show the owner the cards in all four themes before using them.

### Dashboard

When the dashboard exists, add a Rob Run page with the same toggles, the followed servers with time left, and the newest openings. Add MetaForge to Connections with its last successful check and requests used. If the dashboard is not built yet, add this to Phase 6 of `PLAN.md`.

---

## 6. Build steps

Stop after each step and show the owner.

### Step 1: Check the API
- Do the two checks in section 3, save the fixtures, and add MetaForge to `npm run doctor`.

**Done when:** both checks are reported, and the fixtures cover both regions, both types, an unavailable region and active maintenance. Make the last two by hand if they cannot be captured.

### Step 2: Fresh server alerts
- `robrun-openings`, `/robrun alerts`, `/robrun next`, the maintenance and "opening soon" alerts, and the cards.

**Done when:**
- Turning it on with 100 or more servers already running posts nothing.
- A real daily server posts within 10 minutes of opening.
- Two people with different types each get pinged only for their own.
- With Seasoned off for everyone, a Seasoned opening posts nothing and its list is not requested.
- With "every new server" and a 1 hour limit, five openings in that hour make one alert.
- A made-up third type in a fixture appears in the panel, switched off.

### Step 3: My server
- `robrun-server`, `/robrun server`, reminders, the wipe alert, and the buttons.

**Done when:**
- `US-0 6330`, `us-0 6330` and `6330` all find the same server.
- With a sped-up clock, a server followed 25 hours before its wipe sends the 24 hour reminder, the 1 hour reminder and the wipe alert, once each.
- Restarting the bot between reminders neither repeats nor loses one.
- A region going unavailable never causes a "wiped" alert.
- After a wipe, the follow is marked finished and is no longer checked.

### Step 4: Finish
- Update `.env.example`, `docs/SETUP.md` (the optional MetaForge key) and the source table in `PLAN.md`.

**Done when:** it has run for 8 days, long enough to see one full cycle, with no missed or repeated alerts in Activity.
