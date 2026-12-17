import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { categoryChannel } from '../core/follows.js';
import {
  parseServerExternalId,
  robrunChannel,
  saveProfile,
  setRobRunChannel,
  unfollowServer,
} from '../core/robrun.js';
import {
  METAFORGE_LINK,
  METAFORGE_NAME,
  REGIONS,
  serverLabel,
} from '../providers/robrun/api.js';
import {
  DEFAULT_CYCLE_HOURS,
  getLatest,
  getProfile,
  knownTypes,
  LIMITS,
  profileOwners,
  regionName,
  regionTypeLabel,
  REMINDERS,
  reminderLabel,
  type SavedMaintenance,
  SERVER_ID,
  SETTINGS,
  timeLeft,
  typeName,
  wipeAt,
} from '../providers/robrun/model.js';
import type { RobRunPage, RobRunServer } from './api-types.js';
import { type Dashboard, problem } from './dashboard.js';

// The dashboard's Rob Run page (PLAN-ROBRUN.md section 6): the owner's own
// alerts, where Rob Run posts, the servers people follow with the time they
// have left, and the newest openings. It reads what the checks saved and
// never calls MetaForge.

const CHANNEL_ID = /^\d{15,25}$/;
const NEWEST = 5;

export function registerRobRunApi(app: FastifyInstance, dash: Dashboard): void {
  const { deps } = dash;
  const { store } = deps;
  const cycleHours = deps.robrunCycleHours ?? DEFAULT_CYCLE_HOURS;

  const page = async (): Promise<RobRunPage> => {
    const now = deps.now();
    const channels = dash.channels();
    const channelId = robrunChannel(store);
    const types = knownTypes(store);
    const servers = store.followedSources(SERVER_ID).flatMap((source) =>
      store
        .followsOf(source.id)
        .filter((follow) => follow.endedAt === null)
        .map((follow) => ({ source, follow })),
    );
    const ids = new Set<string>();
    const subscribers = new Map<number, string[]>();
    for (const { follow } of servers) {
      const people = store.subscribers(follow.id).map((entry) => entry.userId);
      subscribers.set(follow.id, people);
      for (const id of people) ids.add(id);
    }
    const names = await dash.people([...ids]);
    const listed: RobRunServer[] = [];
    for (const { source, follow } of servers) {
      const key = parseServerExternalId(source.externalId);
      if (!key) continue;
      const at = wipeAt(key.startTs, cycleHours);
      const known = types.find((type) => type.id === key.type);
      const people = subscribers.get(follow.id) ?? [];
      listed.push({
        followId: follow.id,
        title: source.title,
        type: typeName(key.type, known?.apiName),
        startTs: key.startTs,
        wipeAt: at,
        left: timeLeft(at - now),
        people: people.map((id) => names.get(id) ?? id),
        mine: people.includes(deps.ownerId),
      });
    }
    listed.sort((a, b) => a.wipeAt - b.wipeAt);

    const openings: RobRunPage['openings'] = [];
    for (const region of REGIONS)
      for (const type of types) {
        const latest = getLatest(store, region, type.id);
        if (!latest) continue;
        openings.push({
          label: regionTypeLabel(store, region, type.id),
          at: latest.at,
          nextScheduledAt: latest.nextScheduledTs,
          unavailable: latest.unavailable,
          newest: latest.newest.slice(0, NEWEST).map((server) => ({
            label: serverLabel(region, server.id),
            name: server.name,
            startTs: server.startTs,
            daily: server.scheduled,
          })),
        });
      }

    const maintenance = store.getSettingJson<SavedMaintenance>(
      SETTINGS.maintenance,
    );
    const profile = getProfile(store, deps.ownerId);
    return {
      profile,
      channel: channelId ? dash.channel(channelId, channels) : null,
      channelIsGames: store.getSetting(SETTINGS.channel) === undefined,
      types: types.map((type) => ({
        id: type.id,
        name: typeName(type.id, type.apiName),
      })),
      regions: REGIONS.map((id) => ({ id, name: regionName(id) })),
      reminders: REMINDERS.map((minutes) => ({
        minutes,
        label: reminderLabel(minutes),
      })),
      limits: LIMITS.map((minutes) => ({
        minutes,
        label: `At most one every ${reminderLabel(minutes)}`,
      })),
      peopleOn: profileOwners(store).filter((id) => getProfile(store, id).on)
        .length,
      maintenance: maintenance
        ? { active: maintenance.active, since: maintenance.since }
        : null,
      servers: listed,
      openings,
      metaforge: { name: METAFORGE_NAME, link: METAFORGE_LINK },
    };
  };

  app.get('/api/robrun', page);

  app.put<{ Body: unknown }>('/api/robrun/profile', async (request, reply) => {
    const typeIds = knownTypes(store).map((type) => type.id);
    const choice = <T extends string | number>(
      allowed: readonly T[],
      message: string,
    ) =>
      z
        .array(
          z.custom<T>((value) => allowed.includes(value as T), { message }),
        )
        .refine((list) => new Set(list).size === list.length, {
          message: 'Each one once.',
        });
    const schema = z.object({
      on: z.boolean(),
      open: z.boolean(),
      soon: z.boolean(),
      reminders: choice(REMINDERS, 'Pick reminders from the list.'),
      wiped: z.boolean(),
      maintenance: z.boolean(),
      types: choice(typeIds, 'That server type isn’t listed.').min(1, {
        message: 'Pick at least one server type.',
      }),
      regions: choice(REGIONS, 'Pick US or Europe.').min(1, {
        message: 'Pick at least one region.',
      }),
      every: z.boolean(),
      limitMinutes: z.custom<number>(
        (value) => LIMITS.includes(value as (typeof LIMITS)[number]),
        { message: 'Pick a limit from the list.' },
      ),
      dm: z.boolean(),
    });
    const parsed = schema.safeParse(request.body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return problem(
        reply,
        400,
        issue?.message ?? 'Those settings can’t be saved.',
        issue?.path[0]?.toString(),
      );
    }
    const saved = saveProfile(store, deps.ownerId, parsed.data, deps.now());
    if (!saved.ok) return problem(reply, 409, saved.reason, 'on');
    return page();
  });

  app.put<{ Body: { channelId?: unknown } }>(
    '/api/robrun/channel',
    async (request, reply) => {
      const chosen = request.body?.channelId ?? null;
      if (
        chosen !== null &&
        (typeof chosen !== 'string' || !CHANNEL_ID.test(chosen))
      )
        return problem(reply, 400, 'Pick a channel.', 'channelId');
      if (chosen === null && !categoryChannel(store, 'games'))
        return problem(
          reply,
          409,
          'There is no Games channel to go back to: pick one in Settings first.',
          'channelId',
        );
      setRobRunChannel(store, chosen);
      return page();
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/robrun/servers/:id',
    async (request, reply) => {
      const followId = Number(request.params.id);
      const follow = Number.isInteger(followId)
        ? store.getFollow(followId)
        : undefined;
      const source = follow ? store.getSource(follow.sourceId) : undefined;
      if (!follow || source?.provider !== SERVER_ID)
        return problem(reply, 404, 'That server isn’t followed.');
      if (!unfollowServer(store, follow.id, deps.ownerId))
        return problem(reply, 404, 'You don’t follow that server.');
      return page();
    },
  );
}
