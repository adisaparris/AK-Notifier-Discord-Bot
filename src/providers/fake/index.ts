import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { CardData, CheckResult, Ctx, Event, Provider } from '../types.js';

// A source that needs no network and no keys, for tests, the demo and the
// Phase 1 checks on the real server.
//
// Its "website" is a fixture file (fixtures/fake/<id>.json) holding the items
// that already exist, plus a small state file in the data folder
// (<data>/fake/<id>.json) where `scripts/fake.sh publish` adds new items and
// `scripts/fake.sh fail` asks for failed checks.

export const DEFAULT_FIXTURES_DIR = fileURLToPath(
  new URL('../../../fixtures/fake/', import.meta.url),
);

const fakeItem = z.object({
  id: z.string(),
  season: z.number().int(),
  episode: z.number().int(),
  title: z.string(),
  publishedAt: z.string(),
  /** Phase 1 check: the bot stops dead right after Discord accepts this alert. */
  crashAfterSend: z.boolean().optional(),
});
export type FakeItem = z.infer<typeof fakeItem>;

const fixture = z.object({
  externalId: z.string(),
  title: z.string(),
  link: z.string(),
  /** Artwork for the cards: "fixture:<file>" in fixtures/art/. */
  art: z.string().optional(),
  items: z.array(fakeItem),
});
export type FakeFixture = z.infer<typeof fixture>;

const liveState = z.object({
  published: z.array(fakeItem).default([]),
  failNextChecks: z.number().int().min(0).default(0),
});
type LiveState = z.infer<typeof liveState>;

export function loadFixture(
  fixturesDir: string,
  externalId: string,
): FakeFixture {
  const path = join(fixturesDir, `${externalId}.json`);
  return fixture.parse(JSON.parse(readFileSync(path, 'utf8')));
}

export function listFixtures(fixturesDir: string): FakeFixture[] {
  return readdirSync(fixturesDir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => loadFixture(fixturesDir, name.slice(0, -'.json'.length)));
}

function statePath(dataDir: string, externalId: string): string {
  return join(dataDir, 'fake', `${externalId}.json`);
}

function readState(dataDir: string, externalId: string): LiveState {
  const path = statePath(dataDir, externalId);
  if (!existsSync(path)) return liveState.parse({});
  return liveState.parse(JSON.parse(readFileSync(path, 'utf8')));
}

function writeState(
  dataDir: string,
  externalId: string,
  state: LiveState,
): void {
  const path = statePath(dataDir, externalId);
  mkdirSync(join(dataDir, 'fake'), { recursive: true });
  // Write then rename, so the bot never reads a half-written file.
  writeFileSync(`${path}.tmp`, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(`${path}.tmp`, path);
}

/** Adds the next episode to the fake source, as if the show had just released it. */
export function publishFakeItem(
  options: {
    dataDir: string;
    fixturesDir?: string;
    externalId: string;
    title?: string;
    crashAfterSend?: boolean;
  },
  now: number,
): FakeItem {
  const show = loadFixture(
    options.fixturesDir ?? DEFAULT_FIXTURES_DIR,
    options.externalId,
  );
  const state = readState(options.dataDir, options.externalId);
  const last = [...show.items, ...state.published].at(-1);
  const season = last?.season ?? 1;
  const episode = (last?.episode ?? 0) + 1;
  const item: FakeItem = {
    id: `s${season}e${episode}-${now}`,
    season,
    episode,
    title: options.title ?? `Episode ${episode}`,
    publishedAt: new Date(now).toISOString(),
    ...(options.crashAfterSend ? { crashAfterSend: true } : {}),
  };
  state.published.push(item);
  writeState(options.dataDir, options.externalId, state);
  return item;
}

/** Makes the next checks of the fake source fail, to see the health warning. */
export function setFakeFailures(
  dataDir: string,
  externalId: string,
  count: number,
): void {
  const state = readState(dataDir, externalId);
  state.failNextChecks = count;
  writeState(dataDir, externalId, state);
}

export function createFakeProvider(
  options: { fixturesDir?: string; intervalMs?: number } = {},
): Provider {
  const fixturesDir = options.fixturesDir ?? DEFAULT_FIXTURES_DIR;
  const interval = options.intervalMs ?? 10_000;

  return {
    id: 'fake',
    label: 'Test source',
    category: 'shows',
    mode: 'poll',
    filters: z.object({}),

    resolve(input) {
      const wanted = input.trim().toLowerCase();
      return Promise.resolve(
        listFixtures(fixturesDir)
          .filter(
            (show) =>
              show.externalId === wanted ||
              show.title.toLowerCase().includes(wanted),
          )
          .map((show) => ({
            externalId: show.externalId,
            title: show.title,
            link: show.link,
          })),
      );
    },

    check(sources, ctx: Ctx): Promise<CheckResult> {
      ctx.countApiCall('fake');
      const results = sources.map((source): CheckResult['results'][number] => {
        try {
          const show = loadFixture(fixturesDir, source.externalId);
          const state = readState(ctx.dataDir, source.externalId);
          if (state.failNextChecks > 0) {
            state.failNextChecks -= 1;
            writeState(ctx.dataDir, source.externalId, state);
            return {
              sourceId: source.id,
              ok: false,
              error: 'Simulated failure (scripts/fake.sh fail)',
            };
          }
          return {
            sourceId: source.id,
            ok: true,
            title: show.title,
            link: show.link,
            items: [...show.items, ...state.published].map((item) => ({
              kind: 'episode',
              externalId: item.id,
              title: item.title,
              url: `${show.link}/${item.id}`,
              publishedAt: Date.parse(item.publishedAt),
              details: {
                season: item.season,
                episode: item.episode,
                ...(show.art ? { art: show.art } : {}),
                ...(item.crashAfterSend ? { crashAfterSend: true } : {}),
              },
            })),
          };
        } catch (error) {
          return {
            sourceId: source.id,
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      });
      return Promise.resolve({ results });
    },

    intervalMs: () => interval,

    card(event: Event, source): CardData {
      const season = Number(event.details.season);
      const episode = Number(event.details.episode);
      const code = `S${season} E${episode}`;
      return {
        label: 'New episode',
        name: source.title,
        title: `${code}: ${event.title}`,
        facts: [`Season ${season}`, `Episode ${episode}`],
        linkLabel: 'Watch',
        ...(event.url ? { link: event.url } : {}),
        ...(typeof event.details.art === 'string'
          ? { art: event.details.art }
          : {}),
        text: `${source.title} ${code} is out now: ${event.title}`,
        vars: { season: String(season), episode: String(episode) },
      };
    },
  };
}
