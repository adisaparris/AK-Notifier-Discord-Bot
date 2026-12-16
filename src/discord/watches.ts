import type {
  ButtonInteraction,
  ModalSubmitInteraction,
  RepliableInteraction,
} from 'discord.js';
import { plainText, truncate } from '../core/alert.js';
import { followItem } from '../core/follows.js';
import { errorMessage } from '../core/logger.js';
import { Notices } from '../core/notices.js';
import { pageWatchPolicy } from '../core/settings.js';
import { PAGE_ID, type PagePreview } from '../providers/sites/index.js';
import {
  type PageWatch,
  parseIgnore,
  parseWatchId,
  selectorProblem,
  watchId,
} from '../providers/sites/page.js';
import type { Candidate, Provider } from '../providers/types.js';
import type { BotDeps } from './deps.js';
import { Pending } from './pending.js';
import { hold, respond, say } from './respond.js';
import { watchLines } from './views.js';
import { watchModal, watchView } from './watch-view.js';

// Watching a page (PLAN.md section 5): the form, the preview of the text it
// matched, and the owner's approval of watches from friends. The owner's
// own watches start at once. Who may add one is a server setting (section
// 7): friends with the owner's approval (the default), everyone, or only
// the owner.

interface Draft {
  watch: PageWatch;
  title: string;
  intro?: string;
  channelId: string;
}

/** Follows something for the person who clicked: Interactions' usual follow. */
export type FollowFn = (
  interaction: RepliableInteraction,
  provider: Provider,
  candidate: Candidate,
  channelId: string,
) => Promise<void>;

const EXPIRED = 'This menu has expired. Run /follow again.';
const ONLY_OWNER = 'Only the owner can approve page watches.';
const ONLY_OWNER_WATCHES =
  'In this server only the owner can watch web pages. Ask them, or follow the site’s feed instead.';

export class PageWatches {
  private readonly deps: BotDeps;
  private readonly follow: FollowFn;
  private readonly drafts: Pending<Draft>;
  private readonly notices: Notices;

  constructor(deps: BotDeps, follow: FollowFn) {
    this.deps = deps;
    this.follow = follow;
    this.drafts = new Pending(() => deps.clock.now());
    this.notices = new Notices(deps.store, deps.config.ownerId, deps.clock);
  }

  /** True for a match that is a page to watch, not something to follow at once. */
  static isWatch(provider: Provider, candidate: Candidate): boolean {
    return provider.id === PAGE_ID || candidate.provider === PAGE_ID;
  }

  /** Whether a friend's watch waits for the owner (the dashboard's Settings). */
  private needsApproval(userId: string): boolean {
    return (
      userId !== this.deps.config.ownerId &&
      pageWatchPolicy(this.deps.store) === 'approval'
    );
  }

  private refused(userId: string): boolean {
    return (
      userId !== this.deps.config.ownerId &&
      pageWatchPolicy(this.deps.store) === 'owner'
    );
  }

  /** Shows the page's text as the watch would see it, with the form's button. */
  async offer(
    interaction: RepliableInteraction,
    candidate: Candidate,
    channelId: string,
  ): Promise<void> {
    if (this.refused(interaction.user.id))
      return say(interaction, ONLY_OWNER_WATCHES, 'problem');
    const draft: Draft = {
      watch: parseWatchId(candidate.externalId),
      title: candidate.title,
      channelId,
      ...(candidate.provider === PAGE_ID && candidate.subtitle
        ? { intro: candidate.subtitle }
        : {}),
    };
    const token = this.drafts.put(interaction.user.id, draft);
    await hold(interaction, 'update');
    await this.show(interaction, token, draft, await this.preview(draft.watch));
  }

  async button(interaction: ButtonInteraction): Promise<void> {
    const [area, what, arg] = interaction.customId.split(':');
    if (area === 'wr') return this.decide(interaction, what, Number(arg));
    const token = arg ?? '';
    const draft = this.drafts.get(token, interaction.user.id);
    if (!draft) return say(interaction, EXPIRED, 'problem');
    if (what === 'form')
      return interaction.showModal(watchModal(token, draft.watch));
    if (what === 'go') return this.start(interaction, token, draft);
  }

  /** The form was sent: check the selector, then show what it matches. */
  async modal(interaction: ModalSubmitInteraction): Promise<void> {
    const token = interaction.customId.split(':')[2] ?? '';
    const draft = this.drafts.get(token, interaction.user.id);
    if (!draft) return say(interaction, EXPIRED, 'problem');
    const selector = interaction.fields.getTextInputValue('selector').trim();
    const kinds = interaction.fields.getStringSelectValues('ignore');
    const patterns = interaction.fields.getTextInputValue('patterns');
    draft.watch = {
      url: draft.watch.url,
      ...(selector ? { selector } : {}),
      ignore: parseIgnore([...kinds], patterns),
    };
    const problem = selector ? selectorProblem(selector) : undefined;
    await hold(interaction, 'update');
    await this.show(
      interaction,
      token,
      draft,
      problem ? { ok: false, problem } : await this.preview(draft.watch),
    );
  }

  private async preview(watch: PageWatch): Promise<PagePreview> {
    if (!this.deps.pages)
      return { ok: false, problem: 'Page watching isn’t available here.' };
    try {
      return await this.deps.pages.preview(watch);
    } catch (error) {
      return { ok: false, problem: errorMessage(error) };
    }
  }

  private show(
    interaction: RepliableInteraction,
    token: string,
    draft: Draft,
    preview: PagePreview,
  ): Promise<void> {
    if (preview.ok) draft.title = draft.title || preview.title;
    return respond(
      interaction,
      watchView({
        token,
        watch: draft.watch,
        title: draft.title,
        ...(draft.intro ? { intro: draft.intro } : {}),
        preview,
        needsApproval: this.needsApproval(interaction.user.id),
      }),
    );
  }

  /** "Watch this": the owner's starts now; a friend's goes to the owner. */
  private async start(
    interaction: ButtonInteraction,
    token: string,
    draft: Draft,
  ): Promise<void> {
    const { store, clock } = this.deps;
    const page = this.deps.providers.find((each) => each.id === PAGE_ID);
    if (!page) return say(interaction, EXPIRED, 'problem');
    this.drafts.delete(token);
    const candidate: Candidate = {
      externalId: watchId(draft.watch),
      title: draft.title,
      link: draft.watch.url,
    };
    if (this.refused(interaction.user.id))
      return say(interaction, ONLY_OWNER_WATCHES, 'problem');
    if (!this.needsApproval(interaction.user.id)) {
      await hold(interaction, 'update');
      return this.follow(interaction, page, candidate, draft.channelId);
    }
    const id = store.insertWatchRequest(
      {
        userId: interaction.user.id,
        channelId: draft.channelId,
        watchId: candidate.externalId,
        title: draft.title,
        link: draft.watch.url,
      },
      clock.now(),
    );
    this.notices.notifyOwner(
      `watch-request:${id}`,
      truncate(
        [
          `<@${interaction.user.id}> wants to watch a web page in <#${draft.channelId}>: **${plainText(truncate(draft.title, 100))}**`,
          draft.watch.url,
          ...watchLines(draft.watch),
        ].join('\n'),
        1900,
      ),
      [
        { id: `wr:approve:${id}`, label: 'Approve' },
        { id: `wr:decline:${id}`, label: 'Decline' },
      ],
    );
    this.deps.log.info('Page watch waiting for the owner', { request: id });
    await say(
      interaction,
      `Sent to the owner. Once they approve it, changes to **${plainText(truncate(draft.title, 100))}** post in <#${draft.channelId}>, and you’ll get a DM either way.`,
    );
  }

  /** The owner's Approve or Decline, under the DM about a friend's watch. */
  private async decide(
    interaction: ButtonInteraction,
    what: string | undefined,
    id: number,
  ): Promise<void> {
    const { store, config, clock } = this.deps;
    if (interaction.user.id !== config.ownerId)
      return say(interaction, ONLY_OWNER, 'problem');
    const request = store.getWatchRequest(id);
    if (!request) return say(interaction, 'That request is gone.', 'problem');
    const title = plainText(truncate(request.title, 100));
    const close = (line: string) =>
      interaction.update({
        content: truncate(`${interaction.message.content}\n${line}`, 2000),
        components: [],
        allowedMentions: { parse: [] },
      });
    if (request.status !== 'pending')
      return void (await close(
        request.status === 'approved'
          ? '✅ Already approved.'
          : '✖️ Already declined.',
      ));

    if (what === 'decline') {
      store.decideWatchRequest(id, 'declined', clock.now());
      this.notices.notify(
        request.userId,
        `watch-declined:${id}`,
        `The owner declined your page watch of **${title}**.`,
      );
      return void (await close('✖️ Declined.'));
    }
    if (what !== 'approve') return;
    const page = this.deps.providers.find((each) => each.id === PAGE_ID);
    if (!page)
      return say(interaction, 'Page watching isn’t available.', 'problem');
    const result = followItem(
      store,
      {
        provider: page,
        candidate: {
          externalId: request.watchId,
          title: request.title,
          link: request.link,
        },
        channelId: request.channelId,
        userId: request.userId,
        ownerId: config.ownerId,
      },
      clock.now(),
    );
    if (!result.ok)
      return say(interaction, `Not approved: ${result.reason}`, 'problem');
    store.decideWatchRequest(id, 'approved', clock.now());
    this.notices.notify(
      request.userId,
      `watch-approved:${id}`,
      `The owner approved your page watch of **${title}**. Changes post in <#${request.channelId}>.`,
    );
    this.deps.log.info('Page watch approved', { request: id });
    await close(`✅ Approved. Changes post in <#${request.channelId}>.`);
    // The first look records the page; later checks compare with it.
    await this.deps.checkNow?.(result.sourceId).catch((error: unknown) => {
      this.deps.log.warn('First check failed', { error: errorMessage(error) });
    });
  }
}
