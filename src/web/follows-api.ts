import type { FastifyInstance } from 'fastify';
import { findTheme } from '../core/custom-themes.js';
import { followItem, moveFollow, PAUSE_MS } from '../core/follows.js';
import { channelDestination, dmDestination } from '../core/message.js';
import { errorMessage } from '../core/logger.js';
import type { FollowRow } from '../db/store.js';
import type { BulkChange, FollowDraft, SavedPodcast } from './api-types.js';
import { type Dashboard, problem } from './dashboard.js';

// Follows, the follow editor, its live preview and Send test, bulk edits and
// the podcast import (PLAN.md section 8).

const CHANNEL_ID = /^\d{15,25}$/;

export function registerFollowsApi(
  app: FastifyInstance,
  dash: Dashboard,
): void {
  const { store, deps } = dash;

  const load = (id: string): FollowRow | undefined => {
    const followId = Number(id);
    return Number.isInteger(followId) ? store.getFollow(followId) : undefined;
  };

  app.get<{ Params: { id: string } }>(
    '/api/follows/:id',
    async (request, reply) => {
      const follow = load(request.params.id);
      const detail = follow && (await dash.followDetail(follow));
      if (!detail) return problem(reply, 404, 'That follow was removed.');
      return detail;
    },
  );

  app.patch<{ Params: { id: string }; Body: FollowDraft }>(
    '/api/follows/:id',
    async (request, reply) => {
      const follow = load(request.params.id);
      if (!follow) return problem(reply, 404, 'That follow was removed.');
      const draft = dash.draftFollow(follow, request.body);
      if (!draft.ok) return reply.code(400).send({ problems: draft.problems });
      const { channelId, ...rest } = draft.patch;
      if (channelId !== undefined && channelId !== follow.channelId) {
        const moved = moveFollow(store, follow.id, channelId);
        if (!moved.ok)
          return problem(
            reply,
            409,
            dash.readable(moved.reason, dash.channels(), new Map()),
            'channelId',
          );
      }
      if (Object.keys(rest).length > 0) store.updateFollow(follow.id, rest);
      deps.log.info('Follow changed from the dashboard', {
        follow: follow.id,
        changed: Object.keys(draft.patch).join(', '),
      });
      const saved = store.getFollow(follow.id);
      return saved && (await dash.followDetail(saved));
    },
  );

  // The live preview: the editor's unsaved settings, drawn by the bot's own renderer.
  app.post<{ Params: { id: string }; Body: FollowDraft }>(
    '/api/follows/:id/preview',
    async (request, reply) => {
      const follow = load(request.params.id);
      if (!follow) return problem(reply, 404, 'That follow was removed.');
      const draft = dash.draftFollow(follow, request.body);
      if (!draft.ok) return reply.code(400).send({ problems: draft.problems });
      const made = await dash.render(
        draft.follow,
        channelDestination(draft.follow.channelId),
      );
      if (!made.ok) return problem(reply, 409, made.problem);
      return made.preview;
    },
  );

  // Send test: exactly the preview, to the owner's DMs.
  app.post<{ Params: { id: string }; Body: FollowDraft }>(
    '/api/follows/:id/test',
    async (request, reply) => {
      const follow = load(request.params.id);
      if (!follow) return problem(reply, 404, 'That follow was removed.');
      if (!deps.send)
        return problem(reply, 503, 'The bot isn’t connected to Discord.');
      const draft = dash.draftFollow(follow, request.body);
      if (!draft.ok) return reply.code(400).send({ problems: draft.problems });
      const made = await dash.render(
        draft.follow,
        channelDestination(draft.follow.channelId),
      );
      if (!made.ok) return problem(reply, 409, made.problem);
      try {
        await deps.send(dmDestination(deps.ownerId), {
          ...made.message,
          // A test pings nobody.
          allowedUserIds: [],
        });
      } catch (error) {
        return problem(
          reply,
          502,
          `Discord didn’t take it: ${errorMessage(error)}`,
        );
      }
      deps.log.info('Sent a test alert from the dashboard', {
        follow: follow.id,
      });
      return { sent: true, preview: made.preview };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/follows/:id/check',
    async (request, reply) => {
      const follow = load(request.params.id);
      if (!follow) return problem(reply, 404, 'That follow was removed.');
      if (!deps.checkNow)
        return problem(reply, 503, 'Checks can’t run from here.');
      try {
        await deps.checkNow(follow.sourceId);
      } catch (error) {
        return problem(reply, 502, errorMessage(error));
      }
      const saved = store.getFollow(follow.id);
      return saved && (await dash.followDetail(saved));
    },
  );

  app.post<{ Body: BulkChange }>(
    '/api/follows/bulk',
    async (request, reply) => {
      const body = request.body as Partial<BulkChange> | undefined;
      const ids = Array.isArray(body?.ids)
        ? body.ids.filter((id) => Number.isInteger(id)).slice(0, 500)
        : [];
      const action = body?.action;
      const value = body?.value ?? null;
      if (ids.length === 0)
        return problem(reply, 400, 'Pick some follows first.');
      if (
        action === 'channel' &&
        (typeof value !== 'string' || !CHANNEL_ID.test(value))
      )
        return problem(reply, 400, 'Pick a channel.', 'value');
      if (action === 'theme' && value !== null && !findTheme(store, value))
        return problem(reply, 400, 'That theme was deleted.', 'value');
      if (
        action === 'delivery' &&
        !['instant', 'daily', 'weekly'].includes(value ?? '')
      )
        return problem(reply, 400, 'Pick how they arrive.', 'value');
      const now = deps.now();
      const problems: string[] = [];
      let changed = 0;
      for (const id of ids) {
        const follow = store.getFollow(id);
        if (!follow) continue;
        switch (action) {
          case 'channel': {
            const moved = moveFollow(store, id, value ?? '');
            if (!moved.ok) {
              const title =
                store.getSource(follow.sourceId)?.title ?? `Follow ${id}`;
              problems.push(
                `${title}: ${dash.readable(moved.reason, dash.channels(), new Map())}`,
              );
              continue;
            }
            break;
          }
          case 'theme':
            store.updateFollow(id, { theme: value });
            break;
          case 'delivery':
            store.updateFollow(id, {
              deliveryMode: value as FollowRow['deliveryMode'],
            });
            break;
          case 'pause':
            store.updateFollow(id, { pausedUntil: now + PAUSE_MS });
            break;
          case 'resume':
            store.updateFollow(id, { pausedUntil: null });
            break;
          case 'remove':
            store.deleteFollowById(id);
            break;
          default:
            return problem(reply, 400, 'Unknown change.', 'action');
        }
        changed++;
      }
      deps.log.info('Bulk edit from the dashboard', { action, changed });
      return { changed, problems, follows: await dash.followItems() };
    },
  );

  // Import my podcasts: the owner's saved shows on Spotify.
  app.get('/api/podcasts', async (_request, reply) => {
    const spotify = deps.spotify;
    if (!spotify?.auth.status().connected)
      return problem(
        reply,
        409,
        'Connect Spotify first, on the Connections page.',
      );
    let shows;
    try {
      shows = await spotify.savedShows();
    } catch (error) {
      return problem(
        reply,
        502,
        `Spotify didn’t answer: ${errorMessage(error)}`,
      );
    }
    const followed = new Set(
      store
        .listFollows()
        .filter((follow) => follow.provider === 'spotify')
        .map((follow) => store.getSource(follow.sourceId)?.externalId),
    );
    return shows.map((show): SavedPodcast => ({
      id: show.externalId,
      title: show.title,
      subtitle: show.subtitle ?? null,
      art: show.art ?? null,
      followed: followed.has(show.externalId),
    }));
  });

  app.post<{ Body: { ids?: unknown; channelId?: unknown } }>(
    '/api/podcasts/import',
    async (request, reply) => {
      const spotify = deps.spotify;
      const provider = dash.provider('spotify');
      const { ids, channelId } = request.body ?? {};
      if (!spotify || !provider)
        return problem(reply, 503, 'Spotify isn’t set up.');
      if (typeof channelId !== 'string' || !CHANNEL_ID.test(channelId))
        return problem(reply, 400, 'Pick a channel.', 'channelId');
      if (!Array.isArray(ids) || ids.length === 0)
        return problem(reply, 400, 'Pick some podcasts.', 'ids');
      let shows;
      try {
        shows = await spotify.savedShows();
      } catch (error) {
        return problem(
          reply,
          502,
          `Spotify didn’t answer: ${errorMessage(error)}`,
        );
      }
      const wanted = new Set(ids.filter((id) => typeof id === 'string'));
      let added = 0;
      const now = deps.now();
      for (const show of shows) {
        if (!wanted.has(show.externalId)) continue;
        const result = followItem(
          store,
          {
            provider,
            candidate: show,
            channelId,
            userId: deps.ownerId,
            ownerId: deps.ownerId,
          },
          now,
        );
        if (result.ok) {
          added++;
          void deps.checkNow?.(result.sourceId).catch(() => undefined);
        }
      }
      deps.log.info('Imported podcasts from the dashboard', { added });
      return { added, follows: await dash.followItems() };
    },
  );
}
