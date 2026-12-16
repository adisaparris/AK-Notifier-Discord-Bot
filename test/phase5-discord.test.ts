import type {
  ButtonInteraction,
  ContainerBuilder,
  ModalBuilder,
  ModalSubmitInteraction,
} from 'discord.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Config } from '../src/core/config.js';
import { findCandidates } from '../src/core/find.js';
import { silentLogger } from '../src/core/logger.js';
import { dmDestination } from '../src/core/message.js';
import type { BotDeps } from '../src/discord/deps.js';
import { editView } from '../src/discord/views.js';
import { PageWatches } from '../src/discord/watches.js';
import { SHOP_URL } from '../src/providers/sites/fixtures.js';
import { IGNORE_DATES } from '../src/providers/sites/page.js';
import {
  createPhase5,
  FRIEND,
  GAMES,
  OWNER,
  type Phase5,
  SITES,
} from './phase5-helpers.js';

// The Discord side of Phase 5: the page-watch form and its preview, the
// owner's approval of a friend's watch, and the new /edit menus.

type Json = Record<string, unknown>;

function walk(node: unknown, found: Json[] = []): Json[] {
  if (Array.isArray(node)) for (const child of node) walk(child, found);
  else if (node && typeof node === 'object') {
    const object = node as Json;
    if (typeof object.type === 'number') found.push(object);
    for (const key of ['components', 'component', 'accessory'])
      if (key in object) walk(object[key], found);
  }
  return found;
}

const ids = (all: Json[]) =>
  all.map((component) => component.custom_id).filter(Boolean) as string[];

const textOf = (all: Json[]) =>
  all
    .map((component) =>
      typeof component.content === 'string' ? component.content : '',
    )
    .join('\n');

function inLimits(view: ContainerBuilder): Json[] {
  const all = walk([view.toJSON()]);
  expect(all.length).toBeLessThanOrEqual(40);
  expect(textOf(all).length).toBeLessThanOrEqual(4000);
  return all;
}

/** A click or form as discord.js hands it over, with only what the bot uses. */
class FakeInteraction {
  deferred = false;
  replied = false;
  readonly answers: { how: string; payload: unknown }[] = [];
  modal: ModalBuilder | undefined;
  readonly user: { id: string };
  readonly customId: string;
  readonly message: {
    content: string;
    flags: { has: () => boolean };
  };
  readonly fields: {
    getTextInputValue: (key: string) => string;
    getStringSelectValues: (key: string) => readonly string[];
  };
  private readonly kind: 'button' | 'modal' | 'command';

  constructor(
    kind: 'button' | 'modal' | 'command',
    userId: string,
    customId = '',
    options: {
      v2?: boolean;
      content?: string;
      values?: Record<string, string | string[]>;
    } = {},
  ) {
    this.kind = kind;
    this.user = { id: userId };
    this.customId = customId;
    this.message = {
      content: options.content ?? '',
      flags: { has: () => options.v2 ?? true },
    };
    const values = options.values ?? {};
    this.fields = {
      getTextInputValue: (key) => String(values[key] ?? ''),
      getStringSelectValues: (key) => {
        const value = values[key];
        return Array.isArray(value) ? value : [];
      },
    };
  }

  isMessageComponent() {
    return this.kind === 'button';
  }
  isModalSubmit() {
    return this.kind === 'modal';
  }
  isFromMessage() {
    return this.kind === 'modal';
  }
  isButton() {
    return this.kind === 'button';
  }
  showModal(modal: ModalBuilder) {
    this.modal = modal;
    this.replied = true;
    return Promise.resolve();
  }
  deferUpdate() {
    this.deferred = true;
    return Promise.resolve();
  }
  deferReply() {
    this.deferred = true;
    return Promise.resolve();
  }
  private answer(how: string, payload: unknown) {
    this.answers.push({ how, payload });
    this.replied = true;
    return Promise.resolve();
  }
  update(payload: unknown) {
    return this.answer('update', payload);
  }
  reply(payload: unknown) {
    return this.answer('reply', payload);
  }
  editReply(payload: unknown) {
    return this.answer('editReply', payload);
  }

  /** Every component in the last answer. */
  last(): Json[] {
    const payload = this.answers.at(-1)?.payload as
      { components?: unknown[] } | undefined;
    return walk(
      (payload?.components ?? []).map((component) =>
        component &&
        typeof component === 'object' &&
        'toJSON' in component &&
        typeof component.toJSON === 'function'
          ? (component.toJSON as () => unknown)()
          : component,
      ),
    );
  }

  get asButton(): ButtonInteraction {
    return this as unknown as ButtonInteraction;
  }
  get asModal(): ModalSubmitInteraction {
    return this as unknown as ModalSubmitInteraction;
  }
}

let p: Phase5;
let watches: PageWatches;
let followed: { userId: string; channelId: string; title: string }[];

beforeEach(() => {
  p = createPhase5();
  followed = [];
  const deps = {
    config: { ownerId: OWNER } as Config,
    store: p.store,
    providers: p.sources.providers,
    clock: p.clock,
    log: silentLogger,
    startedAt: 0,
    version: 'test',
    pages: p.sources.pages,
    checkNow: (sourceId: number) => p.engine.scheduler.checkNow(sourceId),
  } satisfies BotDeps;
  watches = new PageWatches(
    deps,
    (interaction, _provider, candidate, channelId) => {
      followed.push({
        userId: interaction.user.id,
        channelId,
        title: candidate.title,
      });
      return Promise.resolve();
    },
  );
});
afterEach(() => p.cleanup());

/** /follow with a page link: the offer to watch it. */
async function offer(userId: string): Promise<{ token: string; view: Json[] }> {
  const [candidate] = await p.provider('feed').resolve(SHOP_URL);
  if (!candidate) throw new Error('No offer');
  const command = new FakeInteraction('command', userId);
  await watches.offer(command.asButton, candidate, SITES);
  const view = command.last();
  const go = ids(view).find((id) => id.startsWith('pw:go:'));
  return { token: go?.slice('pw:go:'.length) ?? '', view };
}

describe('Phase 5: watching a page from Discord', { timeout: 30_000 }, () => {
  it('shows the text a selector matches before anything is followed', async () => {
    const { token, view } = await offer(OWNER);
    const first = textOf(view);
    expect(first).toContain('No feed here');
    expect(first).toContain('Watching the whole page');
    expect(first).toContain('> Page generated at');
    expect(ids(view)).toEqual([`pw:go:${token}`, `pw:form:${token}`]);

    const click = new FakeInteraction('button', OWNER, `pw:form:${token}`);
    await watches.button(click.asButton);
    const form = walk([click.modal?.toJSON()]);
    expect(ids(form)).toEqual(['selector', 'ignore', 'patterns']);

    const sent = new FakeInteraction('modal', OWNER, `pw:save:${token}`, {
      values: { selector: '#product', ignore: [IGNORE_DATES], patterns: '' },
    });
    await watches.modal(sent.asModal);
    const narrowed = textOf(sent.last());
    expect(narrowed).toContain('#product');
    expect(narrowed).toContain('Ignoring dates and times');
    expect(narrowed).toContain('> $24.00');
    expect(narrowed).not.toContain('Visitors');
    expect(followed).toEqual([]);

    const go = new FakeInteraction('button', OWNER, `pw:go:${token}`);
    await watches.button(go.asButton);
    expect(followed).toEqual([
      {
        userId: OWNER,
        channelId: SITES,
        title: 'Lantern Harbour Plush · Tiny Workshop Shop',
      },
    ]);
  });

  it('says what is wrong with a selector that matches nothing', async () => {
    const { token } = await offer(OWNER);
    const sent = new FakeInteraction('modal', OWNER, `pw:save:${token}`, {
      values: { selector: '.no-such-thing', patterns: '' },
    });
    await watches.modal(sent.asModal);
    expect(textOf(sent.last())).toContain(
      'Nothing on the page matches “.no-such-thing”.',
    );
    const go = sent
      .last()
      .find((component) => component.custom_id === `pw:go:${token}`);
    expect(go?.disabled).toBe(true);
  });

  it('a friend’s watch waits for the owner, who approves it', async () => {
    const { token, view } = await offer(FRIEND);
    expect(textOf(view)).toContain('waits for the owner');
    const go = new FakeInteraction('button', FRIEND, `pw:go:${token}`);
    await watches.button(go.asButton);
    expect(textOf(go.last())).toContain('Sent to the owner');
    expect(followed).toEqual([]);
    expect(p.store.pendingWatchRequests()).toHaveLength(1);

    // The owner's DM, with Approve and Decline.
    await p.engine.worker.runOnce();
    const [dm, ...rest] = p.fresh();
    expect(rest).toEqual([]);
    expect(dm?.destination).toBe(dmDestination(OWNER));
    expect(dm?.allowedUserIds).toEqual([]);
    expect(dm?.content).toContain(`<@${FRIEND}> wants to watch a web page`);
    expect(dm?.actions).toEqual([
      { id: 'wr:approve:1', label: 'Approve' },
      { id: 'wr:decline:1', label: 'Decline' },
    ]);

    // Only the owner can approve.
    const sneaky = new FakeInteraction('button', FRIEND, 'wr:approve:1', {
      v2: false,
      content: dm?.content ?? '',
    });
    await watches.button(sneaky.asButton);
    expect(textOf(sneaky.last())).toContain('Only the owner');
    expect(p.store.pendingWatchRequests()).toHaveLength(1);

    const approve = new FakeInteraction('button', OWNER, 'wr:approve:1', {
      v2: false,
      content: dm?.content ?? '',
    });
    await watches.button(approve.asButton);
    expect(approve.answers.at(-1)).toMatchObject({
      how: 'update',
      payload: { components: [] },
    });
    expect(p.store.pendingWatchRequests()).toEqual([]);
    const follows = p.store.listFollows();
    expect(follows).toHaveLength(1);
    expect(follows[0]).toMatchObject({ channelId: SITES, provider: 'page' });
    expect(p.store.subscribers(follows[0]?.followId ?? 0)[0]?.userId).toBe(
      FRIEND,
    );

    await p.engine.worker.runOnce();
    expect(
      p.fresh().map((message) => [message.destination, message.content]),
    ).toEqual([
      [
        dmDestination(FRIEND),
        `The owner approved your page watch of **Lantern Harbour Plush · Tiny Workshop Shop**. Changes post in <#${SITES}>.`,
      ],
    ]);

    // A second click finds it already decided.
    const again = new FakeInteraction('button', OWNER, 'wr:decline:1', {
      v2: false,
      content: dm?.content ?? '',
    });
    await watches.button(again.asButton);
    expect(JSON.stringify(again.answers.at(-1))).toContain('Already approved');
  });

  it('a declined watch tells the friend and follows nothing', async () => {
    const { token } = await offer(FRIEND);
    await watches.button(
      new FakeInteraction('button', FRIEND, `pw:go:${token}`).asButton,
    );
    await watches.button(
      new FakeInteraction('button', OWNER, 'wr:decline:1', { v2: false })
        .asButton,
    );
    expect(p.store.listFollows()).toEqual([]);
    await p.engine.worker.runOnce();
    expect(p.fresh().at(-1)?.content).toBe(
      'The owner declined your page watch of **Lantern Harbour Plush · Tiny Workshop Shop**.',
    );
  });
});

describe('Phase 5: /follow and /edit', { timeout: 30_000 }, () => {
  it('a Reddit link gets a plain answer', async () => {
    const found = await findCandidates(
      p.provider('feed'),
      'https://www.reddit.com/r/selfhosted/',
    );
    expect(found.kind).toBe('problem');
    expect(found.kind === 'problem' ? found.text : '').toMatch(
      /^Reddit isn’t supported\. Reddit switched off its RSS feeds on 13 November 2026/,
    );
  });

  it('deals, free games and pages fit /edit, with their own settings', async () => {
    const deals = await p.follow('deals', 'Lantern Harbour', GAMES);
    const games = await p.follow('freegames', 'free games', GAMES);
    const page = await p.follow('page', SHOP_URL, SITES);
    const view = (followId: number, extra = {}) => {
      const follow = p.store.getFollow(followId);
      const source = follow && p.store.getSource(follow.sourceId);
      const provider = source && p.provider(source.provider);
      if (!follow || !source || !provider) throw new Error('missing');
      return inLimits(
        editView({
          follow,
          source,
          provider,
          filters: provider.filters.parse(follow.filters) as Record<
            string,
            unknown
          >,
          inheritedTheme: 'cinematic',
          serverDropTime: 480,
          subscribers: 1,
          now: p.clock.now(),
          ...extra,
        }),
      );
    };
    const dealIds = ids(view(deals.followId));
    expect(dealIds).toContain(`ed:choice-alertWhen:${deals.followId}`);
    expect(dealIds).toContain(`ed:form-target:${deals.followId}`);
    const gameIds = ids(view(games.followId));
    expect(gameIds).toContain(`ed:toggles:${games.followId}`);
    expect(gameIds).toContain(`ed:set-stores:${games.followId}`);
    const pageView = view(page.followId, {
      watch: { url: SHOP_URL, selector: '#product', ignore: ['dates'] },
    });
    expect(textOf(pageView)).toContain(
      'Watching the part of the page matching `#product`',
    );
  });
});
