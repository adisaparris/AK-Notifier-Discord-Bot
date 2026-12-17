import type { ContainerBuilder } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { DAY } from '../src/core/clock.js';
import { openDatabase } from '../src/db/database.js';
import type { FollowSummary } from '../src/db/store.js';
import { Store } from '../src/db/store.js';
import { commands } from '../src/discord/commands.js';
import { importView, setupView, themeView } from '../src/discord/setup-view.js';
import {
  BUILT_IN_THEME_OPTIONS,
  editView,
  FOLLOWING_PAGE,
  followedView,
  followingView,
  moreView,
  pickView,
  typeAskView,
  warningsFor,
} from '../src/discord/views.js';
import { createYouTubeProvider } from '../src/providers/youtube/index.js';

// The private menus are Components V2. Discord refuses a message over its
// limits, so every view is checked against them here.

const NOW = Date.parse('2026-12-15T18:00:00Z');
const OWNER = '200000000000000001';
const CHANNEL = '300000000000000001';
const youtube = createYouTubeProvider({ apiKey: 'unused' });

type Json = Record<string, unknown>;

/** Every component, nested ones included. */
function walk(node: unknown, found: Json[] = []): Json[] {
  if (Array.isArray(node)) for (const child of node) walk(child, found);
  else if (node && typeof node === 'object') {
    const object = node as Json;
    if (typeof object.type === 'number') found.push(object);
    for (const key of ['components', 'accessory'])
      if (key in object) walk(object[key], found);
  }
  return found;
}

function checkLimits(view: ContainerBuilder): Json[] {
  const json = view.toJSON();
  const all = walk([json]);
  expect(all.length).toBeLessThanOrEqual(40);
  const text = all
    .map((component) =>
      typeof component.content === 'string' ? component.content : '',
    )
    .join('');
  expect(text.length).toBeLessThanOrEqual(4000);
  for (const component of all) {
    if (typeof component.custom_id === 'string')
      expect(component.custom_id.length).toBeLessThanOrEqual(100);
    if (Array.isArray(component.options)) {
      expect(component.options.length).toBeLessThanOrEqual(25);
      for (const option of component.options as Json[]) {
        expect(String(option.label).length).toBeLessThanOrEqual(100);
      }
    }
  }
  const ids = all
    .map((component) => component.custom_id)
    .filter((id) => typeof id === 'string');
  expect(new Set(ids).size).toBe(ids.length);
  return all;
}

const ids = (all: Json[]) =>
  all.map((component) => component.custom_id).filter(Boolean);

function rows() {
  const store = new Store(openDatabase(':memory:'));
  const source = store.upsertSource(
    { provider: 'youtube', externalId: 'UC1', title: 'Tiny Workshop' },
    NOW,
  );
  const follow = store.upsertFollow(
    { sourceId: source.id, channelId: CHANNEL, createdBy: OWNER },
    NOW,
  );
  return { store, source, follow };
}

describe('menus stay inside Discord’s limits', () => {
  it('/follow: the type question, the matches and the reply', () => {
    checkLimits(
      typeAskView('abc', 'tiny workshop', [
        { id: 'youtube', name: 'YouTube channel' },
        { id: 'twitch', name: 'Twitch channel', problem: 'Not set up yet' },
      ]),
    );
    const matches = Array.from({ length: 5 }, (_, n) => ({
      externalId: `UC${n}`,
      title: `A very long channel name ${'x'.repeat(120)} ${n}`,
      subtitle: 'y'.repeat(300),
      art: `https://yt3.ggpht.com/${n}.jpg`,
    }));
    const picked = checkLimits(
      pickView('abc', youtube, 'name', matches, CHANNEL),
    );
    expect(ids(picked)).toContain('fw:pick:abc');

    const { source, follow } = rows();
    const reply = checkLimits(
      followedView({
        provider: youtube,
        source,
        follow,
        created: true,
        subscribed: true,
        subscribers: 1,
        latest: undefined,
        checking: false,
        canEdit: true,
      }),
    );
    expect(ids(reply)).toEqual([
      `ak:edit:${follow.id}`,
      `ak:unfollow:${follow.id}`,
    ]);
  });

  it('/edit shows every setting, and More its three actions', () => {
    const { source, follow } = rows();
    const edit = checkLimits(
      editView({
        follow,
        source,
        provider: youtube,
        filters: youtube.filters.parse({}) as Record<string, unknown>,
        inheritedTheme: 'Cinematic',
        themes: BUILT_IN_THEME_OPTIONS,
        serverDropTime: 480,
        subscribers: 2,
        now: NOW,
      }),
    );
    expect(ids(edit)).toEqual([
      `ed:channel:${follow.id}`,
      `ed:theme:${follow.id}`,
      `ed:toggles:${follow.id}`,
      `ed:minlen:${follow.id}`,
      `ed:delay:${follow.id}`,
      `ed:words:${follow.id}`,
      `ed:look:${follow.id}`,
      `ed:pause:${follow.id}`,
      `ed:remove:${follow.id}`,
    ]);
    const delay = edit.find((c) => c.custom_id === `ed:delay:${follow.id}`);
    expect((delay?.options as Json[]).map((o) => o.value)).toEqual([
      '0',
      '5',
      '15',
      '30',
      '60',
      '120',
      '360',
      'daily',
      'weekly',
    ]);
    const toggles = edit.find((c) => c.custom_id === `ed:toggles:${follow.id}`);
    expect(
      (toggles?.options as Json[]).filter((o) => o.default).map((o) => o.value),
    ).toEqual(['videos', 'live', 'premieres']);

    const more = checkLimits(
      moreView({
        follow,
        source,
        provider: youtube,
        attached: true,
        pinged: true,
        canManage: false,
        now: NOW,
      }),
    );
    expect(
      more
        .filter((c) => c.custom_id)
        .map((c) => [c.label, c.disabled ?? false]),
    ).toEqual([
      ['Pause a week', true],
      ['Edit', true],
      ['Unfollow', false],
    ]);
  });

  it('/following pages through many follows and shows warnings', () => {
    const entry = (n: number): FollowSummary => ({
      followId: n,
      channelId: CHANNEL,
      sourceId: n,
      sourceTitle: `Channel ${n} ${'z'.repeat(150)}`,
      provider: 'youtube',
      createdBy: OWNER,
      pausedUntil: NOW + DAY,
      healthy: false,
      lastError: 'e'.repeat(500),
      missingSince: n % 2 ? NOW - DAY : null,
      renamedFrom: 'Old name',
      renamedAt: NOW - DAY,
      subscribers: 3,
    });
    const entries = Array.from({ length: 30 }, (_, n) => entry(n + 1));
    const view = checkLimits(
      followingView({
        entries,
        show: 'all',
        page: 1,
        labels: new Map([['youtube', 'YouTube']]),
        mine: new Set([2]),
        now: NOW,
      }),
    );
    expect(ids(view)).toEqual(['fl:all:0', 'fl:page:1', 'fl:all:2']);
    expect(FOLLOWING_PAGE).toBeLessThanOrEqual(10);
    const notes = warningsFor(entries[0] as FollowSummary, NOW);
    expect(notes.map((note) => note.slice(0, 2))).toEqual(['⚠️', '✏️', '⏸️']);
    expect(warningsFor({ ...entry(2), healthy: false }, NOW)[1]).toMatch(
      /^🔴 Checks are failing/,
    );
  });

  it('/setup, /theme and the podcast import', () => {
    const setup = checkLimits(
      setupView({
        channels: { youtube: CHANNEL },
        defaultTheme: { id: 'neon', name: 'Neon' },
        themes: BUILT_IN_THEME_OPTIONS,
        dropTime: 8 * 60,
        timeZone: 'America/Chicago',
        spotify: {
          state: 'connected',
          account: 'Owner',
          expiresAt: NOW + 100 * DAY,
          connectUrl: 'https://ak.example.ts.net:8443/auth/spotify/start',
        },
      }),
    );
    // Room left for later settings.
    expect(setup.length).toBeLessThanOrEqual(38);
    expect(ids(setup)).toEqual([
      'su:channel:youtube',
      'su:channel:twitch',
      'su:channel:podcasts',
      'su:channel:shows',
      'su:channel:anime',
      'su:channel:movies',
      'su:channel:manga',
      'su:channel:games',
      'su:channel:sites',
      'su:create',
      'su:droptime',
      'su:theme',
      'su:sample',
      'su:import',
    ]);
    const theme = checkLimits(
      themeView({
        category: 'podcasts',
        current: null,
        serverDefault: { id: 'cinematic', name: 'Cinematic' },
        themes: BUILT_IN_THEME_OPTIONS,
        soundEffects: true,
        files: { cinematic: 'theme-cinematic.png', neon: 'theme-neon.png' },
      }),
    );
    expect(
      theme.filter((c) => c.type === 12).map((c) => JSON.stringify(c)),
    ).toHaveLength(2);
    const shows = Array.from({ length: 60 }, (_, n) => ({
      title: `Show ${n}`,
    }));
    checkLimits(importView('tok', shows, 3, CHANNEL));
  });

  it('every command is valid for Discord', () => {
    const json = commands.map((command) => command.toJSON());
    expect(json.map((command) => command.name)).toEqual([
      'setup',
      'follow',
      'unfollow',
      'following',
      'edit',
      'theme',
      'upcoming',
      'me',
      'robrun',
      'test',
      'status',
    ]);
    for (const command of json) {
      expect(command.description.length).toBeLessThanOrEqual(100);
    }
  });
});
