# MetaForge's Rob Run answers

Saved from `https://metaforge.app/api/rob-run/servers` on 17 December 2026 at
21:11 UTC, as served to an anonymous client. `FixtureWeb` serves them in tests
and `npm run demo` (`src/providers/robrun/fixtures.ts`).

| File                                 | Request                                       |
| ------------------------------------ | --------------------------------------------- |
| `servers-na-first-timers.json`       | `region=na&type=first-timers&sort=age&desc=0` |
| `servers-na-veterans.json`           | `region=na&type=veterans&sort=age&desc=0`     |
| `servers-eu-first-timers.json`       | `region=eu&type=first-timers&sort=age&desc=0` |
| `servers-eu-first-timers-page2.json` | the same, `page=2`                            |
| `servers-eu-veterans.json`           | `region=eu&type=veterans&sort=age&desc=0`     |
| `search-na-first-timers-2873.json`   | `region=na&type=first-timers&q=2873`          |
| `search-na-first-timers-silver.json` | `region=na&type=first-timers&q=Silver`        |

Made by hand, because they couldn't be captured on the day:

- `servers-eu-first-timers-unavailable.json`: Europe with `unavailable: true`,
  no servers and no `closed` list.
- `servers-na-first-timers-maintenance.json`: `maintenance.active` true, with a
  notice.

What the live answers showed (PLAN-ROBRUN.md section 3, "Confirm before
coding"):

- Every field the plan reads is there. The region also has `nextScheduledTs`
  and `trackedSince`, and each closed server has `name` and `peak`.
- The daily servers are `scheduled: true` and opened at exactly 01:00:00 UTC
  (US) and 17:00:00 UTC (Europe), for both types.
- The 50 closed servers of each list lived 167.6 to 168.0 hours from
  `startTs` to `lastSeen`.
- MetaForge first saw each new server 0 to 4 minutes after it opened.
- A wrong `X-API-Key` gets the same answer as no key.
