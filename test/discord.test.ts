import {
  type ChatInputCommandInteraction,
  type Client,
  DiscordAPIError,
  DiscordjsErrorCodes,
  type InteractionReplyOptions,
  MessageFlags,
  RateLimitError,
} from 'discord.js';
import { describe, expect, it } from 'vitest';
import { ManualClock } from '../src/core/clock.js';
import { loadConfig } from '../src/core/config.js';
import { silentLogger } from '../src/core/logger.js';
import type { OutgoingMessage } from '../src/core/message.js';
import { addFollow } from '../src/core/rules.js';
import { buildStatusReport } from '../src/core/status.js';
import { openDatabase } from '../src/db/database.js';
import { Store } from '../src/db/store.js';
import {
  type BotDeps,
  handleStatus,
  handleTest,
  loginProblem,
} from '../src/discord/bot.js';
import {
  DiscordSender,
  toDiscordMessage,
  toSendError,
} from '../src/discord/sender.js';
import { statusView } from '../src/discord/status-view.js';
import { createFakeProvider } from '../src/providers/fake/index.js';

const OWNER = '200000000000000001';
const FRIEND = '200000000000000002';
const NOW = Date.parse('2026-12-15T12:00:00Z');

const alert: OutgoingMessage = {
  content: 'Saltwater Kings S2 E8 is out now: @​everyone <@200000000000000001>',
  allowedUserIds: [OWNER],
  linkButton: { label: 'Watch', url: 'https://example.com/s2e8' },
};

describe('Discord message options', () => {
  it('allows pings for exactly the listed users and nothing else', () => {
    const options = toDiscordMessage(alert, 'ak123');
    expect(options.allowedMentions).toEqual({
      parse: [],
      users: [OWNER],
      roles: [],
      repliedUser: false,
    });
  });

  it('sends the nonce and asks Discord to enforce it', () => {
    const options = toDiscordMessage(alert, 'ak123');
    expect(options.nonce).toBe('ak123');
    expect(options.enforceNonce).toBe(true);
  });

  it('is a normal message with a text line, not Components V2', () => {
    const options = toDiscordMessage(alert, 'ak123');
    expect(options.content).toBe(alert.content);
    expect(Number(options.flags) & MessageFlags.IsComponentsV2).toBe(0);
    expect(Number(options.flags) & MessageFlags.SuppressEmbeds).toBe(
      MessageFlags.SuppressEmbeds,
    );
    const rows = (options.components ?? []).map((row) =>
      'toJSON' in row ? row.toJSON() : row,
    );
    expect(rows).toEqual([
      {
        type: 1,
        components: [
          {
            type: 2,
            style: 5,
            label: 'Watch',
            url: 'https://example.com/s2e8',
          },
        ],
      },
    ]);
  });
});

describe('Discord errors', () => {
  const apiError = (code: number, status: number) =>
    new DiscordAPIError(
      { code, message: 'Missing Permissions' },
      code,
      status,
      'POST',
      '/x',
      {},
    );

  it('gives up on missing permissions, with a hint', () => {
    const error = toSendError(apiError(50013, 403));
    expect(error.retryable).toBe(false);
    expect(error.message).toContain('missing a permission');
  });

  it('retries server errors, network errors and rate limits', () => {
    expect(toSendError(apiError(0, 502)).retryable).toBe(true);
    expect(toSendError(new Error('socket hang up')).retryable).toBe(true);
    const limited = toSendError(
      new RateLimitError({
        timeToReset: 2000,
        limit: 5,
        method: 'POST',
        hash: 'h',
        url: '/x',
        route: '/x',
        majorParameter: 'm',
        global: false,
        retryAfter: 2000,
        sublimitTimeout: 0,
        scope: 'user',
      }),
    );
    expect(limited.retryable).toBe(true);
    expect(limited.retryAfterMs).toBe(2000);
  });
});

describe('login problems', () => {
  it('tells a rejected token apart from a network problem', () => {
    expect(
      loginProblem(
        Object.assign(new Error('An invalid token was provided.'), {
          code: DiscordjsErrorCodes.TokenInvalid,
        }),
      ),
    ).toContain('Discord rejected DISCORD_TOKEN');
    expect(
      loginProblem(new Error('getaddrinfo ENOTFOUND discord.com')),
    ).toContain('Could not connect to Discord (getaddrinfo ENOTFOUND');
  });
});

describe('finding a message after a crash', () => {
  function fakeClient(
    messages: {
      id: string;
      author: string;
      createdTimestamp: number;
      content: string;
    }[],
  ) {
    const channel = {
      isSendable: () => true,
      messages: {
        fetch: () =>
          Promise.resolve(
            messages.map((m) => ({ ...m, author: { id: m.author } })),
          ),
      },
    };
    return {
      user: { id: 'bot' },
      channels: { fetch: () => Promise.resolve(channel) },
    } as unknown as Client;
  }

  it('matches only the bot’s own message with the same text, sent after the attempt began', async () => {
    const sender = new DiscordSender(
      fakeClient([
        {
          id: 'old',
          author: 'bot',
          createdTimestamp: NOW - 60_000,
          content: alert.content,
        },
        {
          id: 'someone-else',
          author: 'user',
          createdTimestamp: NOW + 1000,
          content: alert.content,
        },
        {
          id: 'other-text',
          author: 'bot',
          createdTimestamp: NOW + 1000,
          content: 'different',
        },
        {
          id: 'the-one',
          author: 'bot',
          createdTimestamp: NOW + 1000,
          content: alert.content,
        },
      ]),
    );
    await expect(
      sender.findSent('channel:300000000000000001', alert, NOW),
    ).resolves.toBe('the-one');
    await expect(
      sender.findSent(
        'channel:300000000000000001',
        { ...alert, content: 'nope' },
        NOW,
      ),
    ).resolves.toBeUndefined();
  });
});

describe('commands', () => {
  function deps(): BotDeps {
    const store = new Store(openDatabase(':memory:'));
    return {
      config: loadConfig({
        DISCORD_TOKEN: 'x',
        DISCORD_GUILD_ID: '100000000000000010',
        DISCORD_OWNER_ID: OWNER,
      }),
      store,
      providers: [createFakeProvider()],
      clock: new ManualClock(NOW),
      log: silentLogger,
      startedAt: NOW - 3_600_000,
      version: '0.1.0',
    };
  }

  function interaction(user: string, follow?: string) {
    const replies: InteractionReplyOptions[] = [];
    const fake = {
      user: { id: user },
      options: { getString: () => follow ?? '' },
      reply: (options: InteractionReplyOptions) => {
        replies.push(options);
        return Promise.resolve();
      },
    } as unknown as ChatInputCommandInteraction;
    return { fake, replies };
  }

  it('/status answers only the owner, privately', async () => {
    const d = deps();
    const friend = interaction(FRIEND);
    await handleStatus(friend.fake, d);
    expect(friend.replies[0]?.content).toBe('Only the owner can use /status.');

    const owner = interaction(OWNER);
    await handleStatus(owner.fake, d);
    const flags = Number(owner.replies[0]?.flags);
    expect(flags & MessageFlags.Ephemeral).toBe(MessageFlags.Ephemeral);
    expect(flags & MessageFlags.IsComponentsV2).toBe(
      MessageFlags.IsComponentsV2,
    );
  });

  it('/test shows the alert privately and pings nobody', async () => {
    const d = deps();
    const source = d.store.upsertSource(
      {
        provider: 'fake',
        externalId: 'saltwater-kings',
        title: 'Saltwater Kings',
      },
      NOW,
    );
    const { followId } = addFollow(
      d.store,
      {
        sourceId: source.id,
        channelId: '300000000000000001',
        createdBy: OWNER,
      },
      NOW,
    );
    d.store.upsertSubscriber(followId, FRIEND, 'ping', NOW);
    d.store.insertEvent(
      {
        sourceId: source.id,
        kind: 'episode',
        externalId: 's2e7',
        title: 'The Drowned Bell',
        publishedAt: NOW,
        details: { season: 2, episode: 7 },
        baseline: true,
      },
      NOW,
    );

    const { fake, replies } = interaction(FRIEND, String(followId));
    await handleTest(fake, d);
    expect(replies[0]?.content).toBe(
      `Saltwater Kings S2 E7 is out now: The Drowned Bell <@${FRIEND}>`,
    );
    expect(replies[0]?.allowedMentions).toEqual({ parse: [] });
    expect(Number(replies[0]?.flags) & MessageFlags.Ephemeral).toBe(
      MessageFlags.Ephemeral,
    );
  });

  it('/status lists failing sources first and stays within Discord’s limits', () => {
    const d = deps();
    for (let i = 0; i < 30; i++) {
      const source = d.store.upsertSource(
        { provider: 'fake', externalId: `s${i}`, title: `Show ${i}` },
        NOW,
      );
      addFollow(
        d.store,
        {
          sourceId: source.id,
          channelId: '300000000000000001',
          createdBy: OWNER,
        },
        NOW,
      );
      if (i === 29) {
        d.store.recordCheckFailure(source.id, {
          now: NOW,
          nextCheckAt: NOW,
          error: 'Timed out',
        });
      }
    }
    const report = buildStatusReport(
      d.store,
      d.providers,
      NOW,
      NOW - 1000,
      '0.1.0',
    );
    const json = JSON.stringify(
      statusView(report, new Map([['fake', 'Test source']])).toJSON(),
    );
    expect(json).toContain('Show 29');
    expect(json.indexOf('Show 29')).toBeLessThan(json.indexOf('Show 0'));
    expect(json).toContain('and 15 more');
    expect(json.length).toBeLessThan(4000);
  });
});
