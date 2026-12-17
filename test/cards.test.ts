import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  ChatInputCommandInteraction,
  InteractionEditReplyOptions,
} from 'discord.js';
import { MessageFlags } from 'discord.js';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildAlertMessage, SPOTIFY_BUTTON } from '../src/core/alert.js';
import { createArtLoader } from '../src/core/art-loader.js';
import {
  CARD_KEEP_MS,
  CardMaker,
  cardFor,
  resolveTheme,
  SETTINGS,
  soundEffectsOn,
} from '../src/core/cards.js';
import { HOUR, ManualClock } from '../src/core/clock.js';
import { loadConfig } from '../src/core/config.js';
import { SendError } from '../src/core/deliveries.js';
import { silentLogger } from '../src/core/logger.js';
import type { OutgoingMessage } from '../src/core/message.js';
import { addFollow } from '../src/core/rules.js';
import { openDatabase } from '../src/db/database.js';
import { Store } from '../src/db/store.js';
import { handleTest } from '../src/discord/bot.js';
import { cardAttachment, toDiscordMessage } from '../src/discord/sender.js';
import { createFakeProvider } from '../src/providers/fake/index.js';
import type { CardData } from '../src/providers/types.js';
import type { Card } from '../src/render/card.js';
import type { Renderer } from '../src/render/pool.js';
import { RenderTimeoutError, WorkerRenderer } from '../src/render/pool.js';
import { CHANNEL, createHarness, OWNER } from './helpers.js';

const NOW = Date.parse('2026-12-15T12:00:00Z');

const episode: CardData = {
  label: 'New episode',
  name: 'Saltwater Kings',
  title: 'S2 E7: The Drowned Bell',
  facts: ['Season 2', 'Episode 7'],
  linkLabel: 'Watch',
  link: 'https://example.com/s2e7',
  art: 'fixture:scene.jpg',
};

/** Records what it was asked to draw; answers with a tiny "PNG". */
class StubRenderer implements Renderer {
  readonly drawn: Card[] = [];
  fail = false;

  render(card: Card) {
    this.drawn.push(card);
    if (this.fail) return Promise.reject(new Error('no fonts'));
    return Promise.resolve({ png: Buffer.from('png'), alt: card.heading });
  }

  close() {
    return Promise.resolve();
  }
}

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'ak-cards-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('which theme an alert uses', () => {
  it('takes the follow’s theme, then the category’s, then the server default', () => {
    const store = new Store(openDatabase(':memory:'));
    expect(resolveTheme(store, null, 'shows')).toBe('cinematic');
    store.setSetting(SETTINGS.defaultTheme, 'minimal');
    expect(resolveTheme(store, null, 'shows')).toBe('minimal');
    store.setSetting(SETTINGS.categoryTheme('shows'), 'manga');
    expect(resolveTheme(store, null, 'shows')).toBe('manga');
    expect(resolveTheme(store, null, 'youtube')).toBe('minimal');
    expect(resolveTheme(store, 'neon', 'shows')).toBe('neon');
    // A theme that no longer exists falls through to the next one.
    expect(resolveTheme(store, 'vaporwave', 'shows')).toBe('manga');
  });

  it('has the Manga sound effects on unless turned off', () => {
    const store = new Store(openDatabase(':memory:'));
    expect(soundEffectsOn(store)).toBe(true);
    store.setSetting(SETTINGS.soundEffects, 'off');
    expect(soundEffectsOn(store)).toBe(false);
  });
});

describe('the card for an alert', () => {
  const choices = { theme: 'cinematic', soundEffects: true } as const;

  it('puts the show’s name big on Backdrop, with the episode under it', () => {
    const card = cardFor(episode, { ...choices, category: 'shows' });
    expect(card).toMatchObject({
      layout: 'backdrop',
      heading: 'Saltwater Kings',
      subtitle: 'S2 E7: The Drowned Bell',
      soundEffect: 'boom',
    });
  });

  it('puts the title big on Screen and Cover, with the channel or show as the name', () => {
    const video = cardFor(
      { ...episode, name: 'Tiny Workshop', title: 'I built a synth' },
      { ...choices, category: 'youtube' },
    );
    expect(video).toMatchObject({
      layout: 'screen',
      heading: 'I built a synth',
      name: 'Tiny Workshop',
    });
    expect(cardFor(episode, { ...choices, category: 'podcasts' }).layout).toBe(
      'cover',
    );
    expect(cardFor(episode, { ...choices, category: 'sites' }).layout).toBe(
      'plain',
    );
  });

  it('uses キター for streams, and no sound effect when turned off', () => {
    expect(
      cardFor(episode, { ...choices, category: 'twitch' }).soundEffect,
    ).toBe('kita');
    expect(
      cardFor(episode, {
        ...choices,
        category: 'shows',
        soundEffects: false,
      }).soundEffect,
    ).toBe(false);
  });

  it('follows Spotify’s rules for Spotify podcasts, button included', () => {
    const spotify = { ...episode, spotify: true, linkLabel: 'Listen' };
    expect(cardFor(spotify, { ...choices, category: 'podcasts' }).spotify).toBe(
      true,
    );
    expect(buildAlertMessage(spotify, []).linkButton?.label).toBe(
      SPOTIFY_BUTTON,
    );
  });
});

describe('making cards', () => {
  const choices = {
    category: 'shows',
    theme: 'cinematic',
    soundEffects: true,
  } as const;

  function maker(renderer: Renderer, now = () => NOW) {
    const dataDir = mkdtempSync(join(dir, 'data-'));
    return new CardMaker({
      dataDir,
      renderer,
      loadArt: createArtLoader(),
      log: silentLogger,
      now,
    });
  }

  it('saves the card with alt text, and draws each alert once per theme', async () => {
    const renderer = new StubRenderer();
    const cards = maker(renderer);
    const first = await cards.make(episode, choices);
    expect(first?.file).toMatch(/^[0-9a-f]{32}\.png$/);
    expect(first?.alt).toBe(
      'New episode: Saltwater Kings. S2 E7: The Drowned Bell. Season 2, Episode 7.',
    );
    expect(existsSync(cards.path(first?.file ?? ''))).toBe(true);
    expect(renderer.drawn[0]?.art?.data.length).toBeGreaterThan(1000);

    const again = await cards.make(episode, choices);
    expect(again).toEqual(first);
    expect(renderer.drawn).toHaveLength(1);

    const neon = await cards.make(episode, { ...choices, theme: 'neon' });
    expect(neon?.file).not.toBe(first?.file);
    expect(renderer.drawn).toHaveLength(2);
  });

  it('draws the card without art when the art cannot be fetched', async () => {
    const renderer = new StubRenderer();
    const cards = maker(renderer);
    const card = await cards.make(
      { ...episode, art: 'fixture:missing.jpg' },
      choices,
    );
    expect(card).toBeDefined();
    expect(renderer.drawn[0]?.art).toBeUndefined();
  });

  it('gives no card, rather than no alert, when drawing fails', async () => {
    const renderer = new StubRenderer();
    renderer.fail = true;
    expect(await maker(renderer).make(episode, choices)).toBeUndefined();
  });

  it('deletes cards kept longer than 30 days', async () => {
    expect(CARD_KEEP_MS).toBe(30 * 24 * HOUR);
    const clock = new ManualClock(Date.now());
    const cards = maker(new StubRenderer(), () => clock.now());
    mkdirSync(cards.dir, { recursive: true });
    const old = cards.path('old.png');
    const recent = cards.path('recent.png');
    writeFileSync(old, 'png');
    writeFileSync(recent, 'png');
    const past = (clock.now() - CARD_KEEP_MS - HOUR) / 1000;
    utimesSync(old, past, past);
    const days29 = (clock.now() - CARD_KEEP_MS + 24 * HOUR) / 1000;
    utimesSync(recent, days29, days29);
    await cards.make(episode, choices);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(recent)).toBe(true);
  });

  it('starts a card’s 30 days again when it is used again', async () => {
    const clock = new ManualClock(Date.now());
    const renderer = new StubRenderer();
    const cards = maker(renderer, () => clock.now());
    const first = await cards.make(episode, choices);
    if (!first) throw new Error('No card');
    // 29 days on, the same card is wanted again: it is reused, not redrawn.
    clock.advance(CARD_KEEP_MS - 24 * HOUR);
    const again = await cards.make(episode, choices);
    expect(again?.file).toBe(first.file);
    expect(renderer.drawn).toHaveLength(1);
    // Another 29 days: it was touched, so the cleanup keeps it.
    clock.advance(CARD_KEEP_MS - 24 * HOUR);
    cards.prune();
    expect(existsSync(cards.path(first.file))).toBe(true);
  });
});

describe('alerts with cards', () => {
  it('attaches the card, and a retry sends the very same file', async () => {
    const renderer = new StubRenderer();
    let maker: CardMaker | undefined;
    const harness = createHarness({
      cards: (dataDir) => {
        maker = new CardMaker({
          dataDir,
          renderer,
          loadArt: createArtLoader(),
          log: silentLogger,
        });
        return maker;
      },
    });
    try {
      harness.follow(CHANNEL, [OWNER]);
      await harness.cycle();
      harness.publish({ title: 'The Lantern Fleet' });
      harness.discord.failNext(new SendError('503', { retryable: true }));
      await harness.cycle();
      expect(harness.discord.messages).toHaveLength(0);
      const [delivery] = harness.store.dueDeliveries(
        harness.clock.now() + HOUR,
        10,
      );
      const saved = delivery?.payload?.card;
      expect(saved?.file).toMatch(/\.png$/);

      harness.clock.advance(HOUR);
      await harness.engine.worker.runOnce();
      const [sent] = harness.discord.messages;
      expect(sent?.card).toEqual(saved);
      expect(existsSync(maker?.path(sent?.card?.file ?? '') ?? '')).toBe(true);
      expect(sent?.content).toMatch(/^Saltwater Kings S2 E\d+ is out now/);
      expect(renderer.drawn).toHaveLength(1);
      expect(renderer.drawn[0]).toMatchObject({
        layout: 'backdrop',
        theme: 'cinematic',
        heading: 'Saltwater Kings',
      });
    } finally {
      harness.cleanup();
    }
  });

  it('goes out as text when the card cannot be drawn', async () => {
    const renderer = new StubRenderer();
    renderer.fail = true;
    const harness = createHarness({
      cards: (dataDir) =>
        new CardMaker({
          dataDir,
          renderer,
          loadArt: createArtLoader(),
          log: silentLogger,
        }),
    });
    try {
      harness.follow(CHANNEL, [OWNER]);
      await harness.cycle();
      harness.publish({ title: 'Undertow' });
      await harness.cycle();
      expect(harness.discord.messages).toHaveLength(1);
      expect(harness.discord.messages[0]?.card).toBeUndefined();
    } finally {
      harness.cleanup();
    }
  });
});

describe('the card on Discord', () => {
  const message: OutgoingMessage = {
    content: 'Saltwater Kings S2 E7 is out now',
    allowedUserIds: [],
    card: {
      file: `${'a'.repeat(32)}.png`,
      alt: 'New episode: Saltwater Kings.',
    },
  };

  it('is attached with its alt text as the description', () => {
    const cardsDir = mkdtempSync(join(dir, 'cards-'));
    writeFileSync(join(cardsDir, message.card?.file ?? ''), 'png');
    const options = toDiscordMessage(message, 'nonce', cardsDir);
    expect(options.files).toEqual([
      {
        attachment: join(cardsDir, message.card?.file ?? ''),
        name: 'card.png',
        description: 'New episode: Saltwater Kings.',
      },
    ]);
    // Text first and normal content, so the lock screen shows it.
    expect(options.content).toBe('Saltwater Kings S2 E7 is out now');
  });

  it('is left off when its file is gone or its name is not one of ours', () => {
    const cardsDir = mkdtempSync(join(dir, 'cards-'));
    expect(toDiscordMessage(message, 'nonce', cardsDir).files).toBeUndefined();
    writeFileSync(join(dir, 'secret.png'), 'png');
    expect(
      cardAttachment({ file: '../secret.png', alt: '' }, cardsDir),
    ).toBeUndefined();
  });

  it('/test previews the alert with its card, privately', async () => {
    const store = new Store(openDatabase(':memory:'));
    const renderer = new StubRenderer();
    const cards = new CardMaker({
      dataDir: mkdtempSync(join(dir, 'data-')),
      renderer,
      loadArt: createArtLoader(),
      log: silentLogger,
    });
    const source = store.upsertSource(
      {
        provider: 'fake',
        externalId: 'saltwater-kings',
        title: 'Saltwater Kings',
      },
      NOW,
    );
    const { followId } = addFollow(
      store,
      { sourceId: source.id, channelId: CHANNEL, createdBy: OWNER },
      NOW,
    );
    store.insertEvent(
      {
        sourceId: source.id,
        kind: 'episode',
        externalId: 's2e7',
        title: 'The Drowned Bell',
        publishedAt: NOW,
        details: { season: 2, episode: 7, art: 'fixture:scene.jpg' },
        baseline: true,
      },
      NOW,
    );
    const deferred: unknown[] = [];
    const edits: InteractionEditReplyOptions[] = [];
    const interaction = {
      user: { id: OWNER },
      options: { getString: () => String(followId) },
      deferReply: (options: unknown) => {
        deferred.push(options);
        return Promise.resolve();
      },
      editReply: (options: InteractionEditReplyOptions) => {
        edits.push(options);
        return Promise.resolve();
      },
    } as unknown as ChatInputCommandInteraction;
    await handleTest(interaction, {
      config: loadConfig({ DISCORD_MODE: 'offline' }),
      store,
      providers: [createFakeProvider()],
      clock: new ManualClock(NOW),
      log: silentLogger,
      startedAt: NOW,
      version: '0.1.0',
      cards,
    });
    expect(deferred).toEqual([{ flags: MessageFlags.Ephemeral }]);
    expect(edits[0]?.content).toBe(
      'Saltwater Kings S2 E7 is out now: The Drowned Bell',
    );
    expect(edits[0]?.allowedMentions).toEqual({ parse: [] });
    expect(edits[0]?.files).toHaveLength(1);
    expect(renderer.drawn[0]?.art).toBeDefined();
  });
});

describe('the render worker', () => {
  const stub = new URL('./workers/stub-worker.js', import.meta.url);
  const card = (heading: string): Card => ({
    layout: 'plain',
    theme: 'cinematic',
    category: 'shows',
    label: 'New episode',
    heading,
    facts: [],
  });
  let renderer: WorkerRenderer;
  afterEach(() => renderer.close());

  it('draws one card at a time and hands back a Buffer', async () => {
    renderer = new WorkerRenderer({ url: stub });
    const results = await Promise.all(
      ['one', 'two', 'three'].map((heading) => renderer.render(card(heading))),
    );
    expect(results.map((result) => result.alt)).toEqual([
      'one (0 bytes of art)',
      'two (0 bytes of art)',
      'three (0 bytes of art)',
    ]);
    expect(Buffer.isBuffer(results[0]?.png)).toBe(true);
  });

  it('sends artwork across the thread', async () => {
    renderer = new WorkerRenderer({ url: stub });
    const result = await renderer.render({
      ...card('art'),
      art: { data: Buffer.alloc(1234) },
    });
    expect(result.alt).toBe('art (1234 bytes of art)');
  });

  it('fails only the card that failed, and recovers from a crash or a hang', async () => {
    renderer = new WorkerRenderer({ url: stub, timeoutMs: 300 });
    await expect(renderer.render(card('fail'))).rejects.toThrow(
      'drawing failed',
    );
    await expect(renderer.render(card('crash'))).rejects.toThrow(/exit code 3/);
    await expect(renderer.render(card('after crash'))).resolves.toMatchObject({
      alt: 'after crash (0 bytes of art)',
    });
    await expect(renderer.render(card('hang'))).rejects.toBeInstanceOf(
      RenderTimeoutError,
    );
    await expect(renderer.render(card('after hang'))).resolves.toMatchObject({
      alt: 'after hang (0 bytes of art)',
    });
  });
});

describe('fetching artwork', () => {
  let server: Server;
  let base: string;
  beforeAll(async () => {
    server = createServer((request, response) => {
      if (request.url === '/cover.jpg') {
        response.writeHead(200, { 'content-type': 'image/jpeg' });
        response.end(Buffer.alloc(2048, 1));
      } else if (request.url === '/page') {
        response.writeHead(200, { 'content-type': 'text/html' });
        response.end('<html></html>');
      } else if (request.url === '/huge.jpg') {
        response.writeHead(200, { 'content-type': 'image/jpeg' });
        response.end(Buffer.alloc(5000, 1));
      } else {
        response.writeHead(404);
        response.end();
      }
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const load = createArtLoader({ maxBytes: 4096 });

  it('reads the test source’s fixture art', async () => {
    expect((await load('fixture:scene.jpg')).length).toBeGreaterThan(1000);
    await expect(load('fixture:../../package.json')).rejects.toThrow();
  });

  it('fetches pictures, and refuses pages, missing files and huge files', async () => {
    expect((await load(`${base}/cover.jpg`)).length).toBe(2048);
    await expect(load(`${base}/page`)).rejects.toThrow('not a picture');
    await expect(load(`${base}/gone.jpg`)).rejects.toThrow('404');
    await expect(load(`${base}/huge.jpg`)).rejects.toThrow('too large');
    await expect(load('file:///etc/passwd')).rejects.toThrow(
      'not a web address',
    );
  });
});
