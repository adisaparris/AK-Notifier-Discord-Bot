import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { DEFAULT_THEME, SETTINGS, soundEffectsOn } from '../core/cards.js';
import { utcDay } from '../core/clock.js';
import {
  findTheme,
  newThemeId,
  themeData,
  themeDataSchema,
  themeFromData,
  themeIdOf,
  themeNameOf,
  themeOfChoice,
} from '../core/custom-themes.js';
import { followLimit, SETTING } from '../core/follows.js';
import {
  BACKUP_KEEP,
  backupDir,
  backupPath,
  backupStatus,
  backupTimeLabel,
  listBackups,
  makeBackup,
} from '../core/housekeeping.js';
import { newNonce } from '../core/notices.js';
import { quietLabel } from '../core/people.js';
import { REPORT_DAYS, type ReportEntry, runReport } from '../core/report.js';
import {
  DROP_TIME_SETTING,
  formatClock,
  parseClock,
  rescheduleDrops,
  serverDropTime,
  timeLabel,
} from '../core/release.js';
import { sampleFor } from '../core/sample-alerts.js';
import {
  BUTTON_KINDS,
  buttonsFor,
  digestTimes,
  isButtonKind,
  isCardSize,
  nextDigestAt,
  PAGE_WATCH_POLICIES,
  pageWatchPolicy,
  saveDigestTimes,
  SETTING_KEYS,
} from '../core/settings.js';
import { templateProblem } from '../core/templates.js';
import { backupTo, stageRestore } from '../db/backup.js';
import type { DeliveryStatus } from '../db/store.js';
import {
  METAFORGE_LINK,
  METAFORGE_NAME,
  METAFORGE_PER_MINUTE,
} from '../providers/robrun/api.js';
import { SETTINGS as ROBRUN_SETTINGS } from '../providers/robrun/model.js';
import type { Category } from '../providers/types.js';
import { THEME_IDS } from '../render/themes.js';
import type {
  ActivityPage,
  ActivityState,
  Backups,
  Connections,
  ReportLine,
  RunReport,
  ServerSettings,
  ServiceStatus,
  SettingsChange,
  ThemeSummary,
} from './api-types.js';
import { CATEGORY_NAMES, type Dashboard, problem } from './dashboard.js';

// Activity and Resend, Connections, Themes, saved text lines, Settings,
// people, and backup and restore (PLAN.md section 8).

const CHANNEL_ID = /^\d{15,25}$/;
const PAGE = 50;
/** The biggest backup a restore takes. */
export const RESTORE_LIMIT = 200 * 1024 * 1024;
/** The services requests are counted under, by name. */
const SERVICE_NAMES: Record<string, string> = {
  twitch: 'Twitch',
  spotify: 'Spotify',
  tvmaze: 'TVmaze',
  tmdb: 'TMDB',
  anime: 'AniList',
  manga: 'MangaDex',
  itad: 'IsThereAnyDeal',
  freegames: 'GamerPower',
  steam: 'Steam',
  minecraft: 'Mojang',
  paper: 'PaperMC',
  metaforge: 'MetaForge',
};
/** YouTube's daily allowance, in units: a search costs 100, anything else 1. */
const YOUTUBE_UNITS = 10_000;

const STATUSES: Record<ActivityState, DeliveryStatus[]> = {
  sent: ['sent'],
  digest: ['skipped'],
  filtered: ['skipped'],
  held: ['pending'],
  sending: ['pending', 'sending'],
  failed: ['failed'],
};

export function registerSettingsApi(
  app: FastifyInstance,
  dash: Dashboard,
): void {
  const { store, deps } = dash;
  const categories = Object.keys(CATEGORY_NAMES) as Category[];

  // ---- Activity ------------------------------------------------------------

  app.get<{
    Querystring: {
      before?: string;
      state?: string;
      q?: string;
      follow?: string;
    };
  }>('/api/activity', async (request): Promise<ActivityPage> => {
    const { before, state, q, follow } = request.query;
    const wanted =
      state && state in STATUSES ? (state as ActivityState) : undefined;
    const rows = store.activity({
      limit: PAGE,
      ...(before && Number.isInteger(Number(before))
        ? { before: Number(before) }
        : {}),
      ...(wanted ? { status: STATUSES[wanted] } : {}),
      ...(q?.trim() ? { query: q.trim().slice(0, 100) } : {}),
      ...(follow && Number.isInteger(Number(follow))
        ? { followId: Number(follow) }
        : {}),
    });
    const items = (await dash.activityItems(rows)).filter(
      (item) => !wanted || item.state === wanted,
    );
    return {
      items,
      next: rows.length === PAGE ? (rows.at(-1)?.id ?? null) : null,
    };
  });

  app.post<{ Params: { id: string } }>(
    '/api/activity/:id/resend',
    async (request, reply) => {
      const id = Number(request.params.id);
      if (
        !Number.isInteger(id) ||
        !store.resendDelivery(id, newNonce(), deps.now())
      )
        return problem(
          reply,
          409,
          'That can’t be resent: it is being sent now, or it was an edit.',
        );
      deps.log.info('Resent from the dashboard', { delivery: id });
      const [item] = await dash.activityItems(
        store.activity({ limit: 1, before: id + 1 }),
      );
      return item;
    },
  );

  // The last days at a glance: anything missed or posted twice (Phase 7).
  app.get<{ Querystring: { days?: string } }>(
    '/api/report',
    async (request): Promise<RunReport> => {
      const asked = Number(request.query.days ?? REPORT_DAYS);
      const days = Number.isInteger(asked)
        ? Math.min(30, Math.max(1, asked))
        : REPORT_DAYS;
      const data = runReport(store, deps.now(), days, deps.timeZone);
      const channels = dash.channels();
      const lines = [...data.repeats, ...data.missed];
      const names = await dash.people(
        lines
          .map((line) => line.destination)
          .filter((each): each is string => each?.startsWith('dm:') ?? false)
          .map((each) => each.slice(3)),
      );
      const where = (destination: string | null) => {
        if (!destination) return null;
        const [type, id = ''] = destination.split(':');
        return type === 'channel'
          ? `#${dash.channel(id, channels).name}`
          : `DM to ${names.get(id) ?? id}`;
      };
      const pages = {
        repeat: null,
        failed: '/activity?state=failed',
        stuck: '/activity?state=held',
        overdue: null,
      } as const;
      const line = (entry: ReportEntry): ReportLine => ({
        title: entry.title,
        where: where(entry.destination),
        why: dash.readable(entry.why, channels, names),
        at: entry.at,
        href:
          pages[entry.kind] ??
          (entry.followId !== null ? `/follows/${entry.followId}` : null),
      });
      return {
        days,
        since: data.since,
        ok: data.repeats.length === 0 && data.missed.length === 0,
        counts: data.counts,
        repeats: data.repeats.map((entry) => ({
          ...line(entry),
          times: entry.times,
        })),
        missed: data.missed.map(line),
        starts: data.starts,
        longestGap: data.longestGap,
      };
    },
  );

  // ---- Connections -----------------------------------------------------------

  app.get('/api/connections', (): Connections => {
    const now = deps.now();
    const follows = store.listFollows();
    const services: ServiceStatus[] = deps.providers
      .filter((provider) => provider.id !== 'fake')
      .map((provider) => {
        const sources = new Set<number>();
        const unhealthy = new Set<number>();
        for (const follow of follows)
          if (follow.provider === provider.id) {
            sources.add(follow.sourceId);
            if (!follow.healthy) unhealthy.add(follow.sourceId);
          }
        const off = provider.unavailable?.();
        const state = store.getSettingJson<{
          failures: number;
          downSince?: number;
          lastError?: string;
        }>(`service:${provider.id}`);
        const status: ServiceStatus['state'] = off
          ? 'off'
          : state?.downSince
            ? 'down'
            : (state?.failures ?? 0) > 0 || unhealthy.size > 0
              ? 'failing'
              : 'ok';
        return {
          id: provider.id,
          label: provider.label,
          state: status,
          detail:
            off ??
            (state?.downSince
              ? `Down since ${timeLabel(state.downSince, deps.timeZone)}: ${state.lastError ?? 'no answer'}`
              : (state?.failures ?? 0) > 0
                ? `Failed the last ${state?.failures} ${state?.failures === 1 ? 'check' : 'checks'}: ${state?.lastError ?? 'no answer'}`
                : unhealthy.size > 0
                  ? `${unhealthy.size} of ${sources.size} failing`
                  : sources.size > 0
                    ? 'Working'
                    : 'Nothing followed'),
          sources: sources.size,
          unhealthy: unhealthy.size,
        };
      });
    const used = store.apiUsage(utcDay(now));
    const usage: Connections['usage'] = [];
    const youtube = (used.youtube ?? 0) + 100 * (used['youtube-search'] ?? 0);
    if (youtube > 0)
      usage.push({
        service: 'YouTube',
        used: youtube,
        limit: YOUTUBE_UNITS,
        unit: 'units',
      });
    for (const [service, count] of Object.entries(used))
      if (!service.startsWith('youtube') && service !== 'fake')
        usage.push({
          service: SERVICE_NAMES[service] ?? service,
          used: count,
          limit: null,
          unit: 'requests',
        });
    const spotify = deps.spotify?.auth.status();
    const metaforge = deps.metaforge;
    const waitMs = metaforge?.waitMs() ?? 0;
    return {
      services,
      metaforge: metaforge
        ? {
            name: METAFORGE_NAME,
            link: METAFORGE_LINK,
            keySet: metaforge.hasKey,
            lastSuccessAt:
              metaforge.lastSuccessAt ??
              store.getSettingJson<number>(ROBRUN_SETTINGS.lastSuccess) ??
              null,
            requestsToday: used.metaforge ?? 0,
            perMinute: METAFORGE_PER_MINUTE,
            waitingUntil: waitMs > 0 ? now + waitMs : null,
          }
        : null,
      spotify: {
        configured:
          deps.spotify !== undefined &&
          deps.spotify.auth.setupProblem() === undefined,
        connected: spotify?.connected === true,
        account: spotify?.connected ? spotify.account : null,
        reconnectBy: spotify?.connected ? spotify.expiresAt : null,
        connectUrl: '/auth/spotify/start',
      },
      usage,
      deliveriesToday: store.deliveryCounts(
        Date.parse(`${utcDay(now)}T00:00:00Z`),
      ),
      startedAt: deps.startedAt,
    };
  });

  // ---- Themes ----------------------------------------------------------------

  const usedBy = (id: string): number => {
    let count = store
      .listFollows()
      .filter(
        (follow) => store.getFollow(follow.followId)?.theme === id,
      ).length;
    if (store.getSetting(SETTINGS.defaultTheme) === id) count++;
    if (store.getSetting(SETTING_KEYS.dashboardTheme) === id) count++;
    for (const category of categories)
      if (store.getSetting(SETTINGS.categoryTheme(category)) === id) count++;
    count += store
      .people()
      .filter((person) => person.user?.dmTheme === id).length;
    return count;
  };

  const themes = (): ThemeSummary[] => [
    ...THEME_IDS.map((id) => ({
      id,
      name: themeNameOf(id),
      custom: false,
      data: themeData(themeOfChoice(id)),
      usedBy: usedBy(id),
    })),
    ...store.savedThemes().flatMap((row) => {
      const theme = findTheme(store, row.id);
      return theme
        ? [
            {
              id: row.id,
              name: row.name,
              custom: true,
              data: themeData(themeOfChoice(theme)),
              usedBy: usedBy(row.id),
            },
          ]
        : [];
    }),
  ];

  app.get('/api/themes', () => themes());

  /** Draws the sample alert for a category in a theme: the same renderer as alerts. */
  const sample = async (
    theme: Parameters<typeof themeOfChoice>[0],
    category: string | undefined,
  ) => {
    if (!deps.cards) return null;
    const { category: which, data } = sampleFor(
      categories.includes(category as Category)
        ? (category as Category)
        : undefined,
    );
    const card = await deps.cards.make(data, {
      category: which,
      theme,
      soundEffects: soundEffectsOn(store),
    });
    return dash.cardImage(card, 'full');
  };

  app.post<{ Body: { data?: unknown; category?: string } }>(
    '/api/themes/preview',
    async (request, reply) => {
      const parsed = themeDataSchema.safeParse(request.body?.data);
      if (!parsed.success)
        return problem(reply, 400, themeIssue(parsed.error.issues));
      return {
        card: await sample(
          themeFromData('preview', parsed.data),
          request.body?.category,
        ),
      };
    },
  );

  app.get<{ Params: { id: string }; Querystring: { category?: string } }>(
    '/api/themes/:id/sample',
    async (request, reply) => {
      const theme = findTheme(store, request.params.id);
      if (!theme) return problem(reply, 404, 'That theme was deleted.');
      return { card: await sample(theme, request.query.category) };
    },
  );

  app.post<{ Body: { id?: string | null; data?: unknown } }>(
    '/api/themes',
    async (request, reply) => {
      const parsed = themeDataSchema.safeParse(request.body?.data);
      if (!parsed.success)
        return problem(reply, 400, themeIssue(parsed.error.issues));
      const given = request.body?.id ?? null;
      if (given !== null && (THEME_IDS as string[]).includes(given))
        return problem(
          reply,
          400,
          'The built-in themes can’t be changed. Duplicate one instead.',
        );
      if (given !== null && !store.getSavedTheme(given))
        return problem(reply, 404, 'That theme was deleted.');
      const id = given ?? newThemeId(store, parsed.data.name);
      const saved = store.saveTheme(
        { id, name: parsed.data.name, data: parsed.data },
        deps.now(),
      );
      if (!saved)
        return problem(
          reply,
          409,
          `There is already a theme called ${parsed.data.name}.`,
          'name',
        );
      deps.log.info('Theme saved from the dashboard', { theme: id });
      return { id, themes: themes() };
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/themes/:id',
    async (request, reply) => {
      if (!store.deleteTheme(request.params.id))
        return problem(reply, 404, 'That theme was already deleted.');
      deps.log.info('Theme deleted from the dashboard', {
        theme: request.params.id,
      });
      return { themes: themes() };
    },
  );

  // ---- Saved text lines ------------------------------------------------------

  app.put<{ Params: { name: string }; Body: { text?: unknown } }>(
    '/api/templates/:name',
    async (request, reply) => {
      const name = request.params.name.trim();
      const text =
        typeof request.body?.text === 'string' ? request.body.text.trim() : '';
      if (name === '' || name.length > 40)
        return problem(reply, 400, 'A name is 1 to 40 characters.', 'name');
      const issue = templateProblem(text);
      if (issue) return problem(reply, 400, issue, 'text');
      store.saveTemplate(name, text, deps.now());
      return {
        templates: store
          .templates()
          .map(({ name: n, text: t }) => ({ name: n, text: t })),
      };
    },
  );

  app.delete<{ Params: { name: string } }>(
    '/api/templates/:name',
    (request) => {
      store.deleteTemplate(request.params.name);
      return {
        templates: store.templates().map(({ name, text }) => ({ name, text })),
      };
    },
  );

  // ---- Settings --------------------------------------------------------------

  const settings = async (): Promise<ServerSettings> => {
    const people = store.people();
    const names = await dash.people(people.map((person) => person.userId));
    const times = digestTimes(store);
    const categorySettings = {} as ServerSettings['categories'];
    for (const category of categories) {
      const theme = store.getSetting(SETTINGS.categoryTheme(category));
      const size = store.getSetting(SETTING_KEYS.categoryCardSize(category));
      categorySettings[category] = {
        channelId: store.getSetting(SETTING.channel(category)) ?? null,
        theme: theme && findTheme(store, theme) ? theme : null,
        template:
          store.getSetting(SETTING_KEYS.categoryTemplate(category)) ?? null,
        cardSize: isCardSize(size) ? size : null,
      };
    }
    const dashboardTheme = store.getSetting(SETTING_KEYS.dashboardTheme);
    return {
      defaultTheme: themeIdOf(
        findTheme(store, store.getSetting(SETTINGS.defaultTheme)) ??
          DEFAULT_THEME,
      ),
      dashboardTheme:
        dashboardTheme && findTheme(store, dashboardTheme)
          ? dashboardTheme
          : null,
      soundEffects: soundEffectsOn(store),
      template: store.getSetting(SETTING_KEYS.template) ?? null,
      cardSize: (() => {
        const size = store.getSetting(SETTING_KEYS.cardSize);
        return isCardSize(size) ? size : 'full';
      })(),
      buttons: buttonsFor(store, undefined).value,
      categories: categorySettings,
      digest: {
        daily: formatClock(times.daily),
        weeklyDay: times.weeklyDay,
        weekly: formatClock(times.weekly),
      },
      dropTime: formatClock(serverDropTime(store)),
      followLimit: followLimit(store),
      pageWatches: pageWatchPolicy(store),
      people: people.map((person) => {
        const dmTheme = findTheme(store, person.user?.dmTheme);
        return {
          id: person.userId,
          name: names.get(person.userId) ?? person.userId,
          follows: person.follows,
          timeZone: person.user?.timeZone ?? null,
          quietHours: quietLabel(person.user),
          dmTheme: dmTheme
            ? { id: themeIdOf(dmTheme), name: themeNameOf(dmTheme) }
            : null,
          followLimit: person.user?.followLimit ?? null,
        };
      }),
      templates: store.templates().map(({ name, text }) => ({ name, text })),
    };
  };

  app.get('/api/settings', settings);

  app.patch<{ Body: SettingsChange }>(
    '/api/settings',
    async (request, reply) => {
      const change: SettingsChange = request.body ?? {};
      const problems: { field: string; message: string }[] = [];
      const sets: (() => void)[] = [];
      const now = deps.now();
      const themeSetting = (
        field: string,
        key: string,
        value: string | null | undefined,
        clear = true,
      ) => {
        if (value === undefined) return;
        if (value === null) {
          if (clear) sets.push(() => store.deleteSetting(key));
          else problems.push({ field, message: 'Pick a theme.' });
        } else if (!findTheme(store, value))
          problems.push({ field, message: 'That theme was deleted.' });
        else sets.push(() => store.setSetting(key, value));
      };
      const templateSetting = (
        field: string,
        key: string,
        value: string | null | undefined,
      ) => {
        if (value === undefined) return;
        const text = value?.trim() || null;
        const issue = text === null ? undefined : templateProblem(text);
        if (issue) problems.push({ field, message: issue });
        else
          sets.push(() =>
            text === null
              ? store.deleteSetting(key)
              : store.setSetting(key, text),
          );
      };
      const sizeSetting = (field: string, key: string, value: unknown) => {
        if (value === undefined) return;
        if (value === null) sets.push(() => store.deleteSetting(key));
        else if (!isCardSize(value))
          problems.push({ field, message: 'Pick a card size.' });
        else sets.push(() => store.setSetting(key, value));
      };

      themeSetting(
        'defaultTheme',
        SETTINGS.defaultTheme,
        change.defaultTheme,
        false,
      );
      themeSetting(
        'dashboardTheme',
        SETTING_KEYS.dashboardTheme,
        change.dashboardTheme,
      );
      if (change.soundEffects !== undefined)
        sets.push(() =>
          change.soundEffects
            ? store.deleteSetting(SETTINGS.soundEffects)
            : store.setSetting(SETTINGS.soundEffects, 'off'),
        );
      templateSetting('template', SETTING_KEYS.template, change.template);
      sizeSetting('cardSize', SETTING_KEYS.cardSize, change.cardSize);
      if (change.buttons !== undefined) {
        if (
          !Array.isArray(change.buttons) ||
          !change.buttons.every(isButtonKind)
        )
          problems.push({ field: 'buttons', message: 'Unknown button.' });
        else {
          const buttons = BUTTON_KINDS.filter((kind) =>
            change.buttons?.includes(kind),
          );
          sets.push(() => store.setSettingJson(SETTING_KEYS.buttons, buttons));
        }
      }
      for (const [category, values] of Object.entries(
        change.categories ?? {},
      )) {
        if (!categories.includes(category as Category) || !values) {
          problems.push({
            field: `categories.${category}`,
            message: 'Unknown kind of alert.',
          });
          continue;
        }
        const cat = category as Category;
        if (values.channelId !== undefined) {
          const id = values.channelId;
          if (id !== null && !CHANNEL_ID.test(id))
            problems.push({
              field: `categories.${cat}.channelId`,
              message: 'Pick a channel.',
            });
          else
            sets.push(() =>
              id === null
                ? store.deleteSetting(SETTING.channel(cat))
                : store.setSetting(SETTING.channel(cat), id),
            );
        }
        themeSetting(
          `categories.${cat}.theme`,
          SETTINGS.categoryTheme(cat),
          values.theme,
        );
        templateSetting(
          `categories.${cat}.template`,
          SETTING_KEYS.categoryTemplate(cat),
          values.template,
        );
        sizeSetting(
          `categories.${cat}.cardSize`,
          SETTING_KEYS.categoryCardSize(cat),
          values.cardSize,
        );
      }
      let digestChanged = false;
      if (change.digest) {
        const times = digestTimes(store);
        const daily =
          change.digest.daily === undefined
            ? times.daily
            : parseClock(change.digest.daily);
        const weekly =
          change.digest.weekly === undefined
            ? times.weekly
            : parseClock(change.digest.weekly);
        const day = change.digest.weeklyDay ?? times.weeklyDay;
        if (daily === undefined)
          problems.push({
            field: 'digest.daily',
            message: 'Use a time such as 18:00.',
          });
        if (weekly === undefined)
          problems.push({
            field: 'digest.weekly',
            message: 'Use a time such as 18:00.',
          });
        if (!Number.isInteger(day) || day < 0 || day > 6)
          problems.push({ field: 'digest.weeklyDay', message: 'Pick a day.' });
        if (daily !== undefined && weekly !== undefined) {
          digestChanged = true;
          sets.push(() =>
            saveDigestTimes(store, { daily, weekly, weeklyDay: day }),
          );
        }
      }
      let dropChanged = false;
      if (change.dropTime !== undefined) {
        const minutes = parseClock(change.dropTime);
        if (minutes === undefined)
          problems.push({
            field: 'dropTime',
            message: 'Use a time such as 08:00.',
          });
        else {
          dropChanged = true;
          sets.push(() =>
            store.setSetting(DROP_TIME_SETTING, formatClock(minutes)),
          );
        }
      }
      if (change.followLimit !== undefined) {
        const limit = change.followLimit;
        if (!Number.isInteger(limit) || limit < 1 || limit > 1000)
          problems.push({
            field: 'followLimit',
            message: 'The limit is 1 to 1,000.',
          });
        else
          sets.push(() => store.setSetting(SETTING.followLimit, String(limit)));
      }
      if (change.pageWatches !== undefined) {
        if (!PAGE_WATCH_POLICIES.includes(change.pageWatches))
          problems.push({
            field: 'pageWatches',
            message: 'Pick who may watch pages.',
          });
        else {
          const policy = change.pageWatches;
          sets.push(() => store.setSetting(SETTING_KEYS.pageWatches, policy));
        }
      }

      if (problems.length > 0) return reply.code(400).send({ problems });
      store.transaction(() => {
        for (const set of sets) set();
      });
      if (digestChanged)
        for (const hold of ['daily', 'weekly'] as const) {
          const at = nextDigestAt(store, hold, now, deps.timeZone);
          store.rescheduleHolds(
            hold,
            at,
            `Held for the ${hold} digest, ${timeLabel(at, deps.timeZone)}`,
            now,
          );
        }
      if (dropChanged)
        rescheduleDrops(store, deps.providers, deps.timeZone, now);
      deps.log.info('Settings changed from the dashboard', {
        changed: Object.keys(change).join(', '),
      });
      return settings();
    },
  );

  app.patch<{ Params: { id: string }; Body: { followLimit?: number | null } }>(
    '/api/people/:id',
    async (request, reply) => {
      const id = request.params.id;
      if (!/^\d{15,25}$/.test(id))
        return problem(reply, 404, 'Unknown person.');
      const limit = request.body?.followLimit;
      if (
        limit !== undefined &&
        limit !== null &&
        (!Number.isInteger(limit) || limit < 1 || limit > 1000)
      )
        return problem(reply, 400, 'The limit is 1 to 1,000.', 'followLimit');
      if (limit !== undefined)
        store.updateUser(id, { followLimit: limit }, deps.now());
      return settings();
    },
  );

  // ---- Backup and restore ----------------------------------------------------

  // A restore is the backup file itself, not JSON.
  app.addContentTypeParser(
    'application/octet-stream',
    { parseAs: 'buffer', bodyLimit: RESTORE_LIMIT },
    (_request, body, done) => done(null, body),
  );

  app.get('/api/backup', async (_request, reply) => {
    const dir = backupDir(deps.dataDir);
    mkdirSync(dir, { recursive: true });
    const stamp = new Date(deps.now()).toISOString().slice(0, 10);
    // A dot-name, so it can never be (or delete) one of the nightly copies.
    const file = join(dir, `.download-${deps.now()}.sqlite`);
    let data: Buffer;
    try {
      backupTo(store.db, file, deps.now());
      data = readFileSync(file);
    } finally {
      rmSync(file, { force: true });
    }
    deps.log.info('Backup downloaded from the dashboard', {
      bytes: data.length,
    });
    return reply
      .type('application/vnd.sqlite3')
      .header(
        'Content-Disposition',
        `attachment; filename="ak-notifier-${stamp}.sqlite"`,
      )
      .send(data);
  });

  const restoreFrom = (reply: FastifyReply, data: Buffer, from: string) => {
    if (deps.databasePath === ':memory:')
      return problem(
        reply,
        409,
        'This copy has no database file to restore into.',
      );
    const staged = stageRestore(deps.databasePath, data);
    if (!staged.ok) return problem(reply, 400, staged.problem);
    deps.log.warn('A restore was staged; restarting to swap it in', { from });
    if (deps.restart) setTimeout(deps.restart, 500).unref();
    return {
      restored: true,
      message: deps.restart
        ? 'Restoring: the bot restarts in a moment with the backup.'
        : 'Saved. It is swapped in the next time the bot starts.',
    };
  };

  // The nightly backups kept on the server (Phase 7).
  const backups = (): Backups => {
    const last = backupStatus(store);
    return {
      time: backupTimeLabel(),
      timeZone: deps.timeZone,
      keep: BACKUP_KEEP,
      last: last
        ? {
            at: last.at,
            ok: last.ok,
            ...(last.name ? { name: last.name } : {}),
            ...(last.error ? { error: last.error } : {}),
          }
        : null,
      files: listBackups(deps.dataDir),
    };
  };

  app.get('/api/backups', (): Backups => backups());

  app.post('/api/backups', async (_request, reply) => {
    try {
      const made = makeBackup(store, deps.dataDir, deps.now(), deps.timeZone);
      deps.log.info('Backup made from the dashboard', { file: made.name });
    } catch (error) {
      return problem(
        reply,
        500,
        `The backup failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return backups();
  });

  app.get<{ Params: { name: string } }>(
    '/api/backups/:name',
    async (request, reply) => {
      const path = backupPath(deps.dataDir, request.params.name);
      const file = listBackups(deps.dataDir).find(
        (each) => each.name === request.params.name,
      );
      if (!path || !file) return problem(reply, 404, 'There’s no such backup.');
      return reply
        .type('application/vnd.sqlite3')
        .header('Content-Disposition', `attachment; filename="${file.name}"`)
        .send(readFileSync(path));
    },
  );

  app.post<{ Params: { name: string } }>(
    '/api/backups/:name/restore',
    async (request, reply) => {
      const path = backupPath(deps.dataDir, request.params.name);
      const file = listBackups(deps.dataDir).find(
        (each) => each.name === request.params.name,
      );
      if (!path || !file) return problem(reply, 404, 'There’s no such backup.');
      return restoreFrom(reply, readFileSync(path), file.name);
    },
  );

  app.post(
    '/api/restore',
    { bodyLimit: RESTORE_LIMIT },
    async (request, reply) => {
      if (!Buffer.isBuffer(request.body))
        return problem(reply, 415, 'Send the backup file itself.');
      return restoreFrom(reply, request.body, 'an upload');
    },
  );
}

function themeIssue(
  issues: readonly { path: PropertyKey[]; message: string }[],
): string {
  const first = issues[0];
  if (!first) return 'That theme can’t be saved.';
  const where = first.path.map(String).join(' ');
  return where ? `${where}: ${first.message}` : first.message;
}
