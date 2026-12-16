import { z } from 'zod';
import { MINUTE } from '../../core/clock.js';
import { type Fetch, HttpError, request } from '../http.js';
import type {
  Candidate,
  CardData,
  CheckResult,
  Ctx,
  Event,
  FoundItem,
  Provider,
  Source,
  SourceResult,
} from '../types.js';

// Minecraft and Paper (PLAN.md section 5), every 15 minutes, no key.
//
// - Mojang's version manifest lists every Java Edition release and snapshot,
//   newest first, and answers If-None-Match with 304.
// - Paper's builds come from Fill v3 (fill.papermc.io/v3; the v2 API is shut
//   down). Every request must send a User-Agent naming the software with a
//   contact URL, which ours does. Builds are ALPHA, BETA or STABLE; stable
//   only by default (docs.papermc.io/misc/downloads-service, checked
//   December 2026).

export const MINECRAFT_ID = 'minecraft';
export const PAPER_ID = 'paper';
export const MOJANG_MANIFEST =
  'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
export const FILL = 'https://fill.papermc.io/v3';
export const MINECRAFT_INTERVAL_MS = 15 * MINUTE;
/** Versions of the manifest a check reports, newest first. */
const MANIFEST_ITEMS = 20;
/** Builds a check reports per version, newest first. */
const BUILD_ITEMS = 10;

// ---- Minecraft --------------------------------------------------------------

export const minecraftFilters = z.object({
  releases: z.boolean().default(true).catch(true),
  snapshots: z.boolean().default(false).catch(false),
});
type MinecraftFilters = z.infer<typeof minecraftFilters>;

export interface ManifestVersion {
  id: string;
  type: string;
  releaseTime: string;
  time?: string;
}

interface ManifestState {
  etag?: string;
}

export function createMinecraftProvider(
  options: {
    fetch?: Fetch;
    countApiCall?: (service: string, count?: number) => void;
  } = {},
): Provider {
  const doFetch = options.fetch ?? fetch;
  const java: Candidate = {
    externalId: 'java',
    title: 'Minecraft: Java Edition',
    link: 'https://www.minecraft.net/',
    subtitle: 'Releases, and snapshots if you turn them on',
  };

  return {
    id: MINECRAFT_ID,
    label: 'Minecraft',
    category: 'games',
    mode: 'poll',
    filters: minecraftFilters,
    filterToggles: [
      { key: 'releases', label: 'Releases' },
      {
        key: 'snapshots',
        label: 'Snapshots, pre-releases and release candidates',
      },
    ],

    resolve: () => Promise.resolve([java]),

    async check(sources: Source[], ctx: Ctx): Promise<CheckResult> {
      const results: SourceResult[] = [];
      for (const source of sources) {
        const state = (source.checkState ?? {}) as ManifestState;
        try {
          ctx.countApiCall(MINECRAFT_ID);
          const reply = await request(doFetch, 'Mojang', MOJANG_MANIFEST, {
            headers: {
              Accept: 'application/json',
              ...(state.etag ? { 'If-None-Match': state.etag } : {}),
            },
          });
          if (reply.status === 304) {
            results.push({
              sourceId: source.id,
              ok: true,
              items: [],
              checkState: state,
            });
            continue;
          }
          if (reply.status !== 200)
            throw new HttpError(`Mojang answered ${reply.status}`, {
              status: reply.status,
            });
          const manifest = JSON.parse(reply.text) as {
            versions?: ManifestVersion[];
          };
          const etag = reply.headers.get('etag');
          results.push({
            sourceId: source.id,
            ok: true,
            items: (manifest.versions ?? [])
              .filter(
                (version) =>
                  version.type === 'release' || version.type === 'snapshot',
              )
              .slice(0, MANIFEST_ITEMS)
              .map(versionItem)
              .filter((item) => item !== undefined),
            checkState: etag ? { etag } : {},
            title: java.title,
            link: 'https://www.minecraft.net/',
          });
        } catch (error) {
          results.push({
            sourceId: source.id,
            ok: false,
            error: `Mojang's version list can't be read: ${error instanceof Error ? error.message : String(error)}`,
            scope: 'service',
          });
        }
      }
      return { results };
    },

    intervalMs: () => MINECRAFT_INTERVAL_MS,

    accepts(event: Event, saved: unknown): string | undefined {
      const filters = saved as MinecraftFilters;
      if (event.kind === 'release' && !filters.releases)
        return 'Releases are turned off';
      if (event.kind === 'snapshot' && !filters.snapshots)
        return 'Snapshots are turned off';
      return undefined;
    },

    card(event: Event, source): CardData {
      const label =
        event.kind === 'release'
          ? 'New release'
          : snapshotLabel(event.externalId);
      const title = `Minecraft ${event.externalId}`;
      return {
        plain: true,
        label,
        name: source.title,
        title,
        facts: [],
        ...(event.url ? { link: event.url } : {}),
        linkLabel: 'Changelog',
        text: `${title} is out (${label.toLowerCase()})`,
        row: { title, detail: label },
      };
    },
  };
}

export function versionItem(version: ManifestVersion): FoundItem | undefined {
  const at = Date.parse(version.releaseTime);
  if (!version.id || Number.isNaN(at)) return undefined;
  return {
    kind: version.type === 'release' ? 'release' : 'snapshot',
    externalId: version.id,
    title: `Minecraft ${version.id}`,
    url: `https://minecraft.wiki/w/Java_Edition_${encodeURIComponent(version.id)}`,
    publishedAt: at,
  };
}

/** "Pre-release", "Release candidate" or "New snapshot", from the version's name. */
export function snapshotLabel(id: string): string {
  if (/-pre|pre-release/i.test(id)) return 'Pre-release';
  if (/-rc/i.test(id)) return 'Release candidate';
  return 'New snapshot';
}

// ---- Paper --------------------------------------------------------------------

/** Fill's projects people follow. */
export const PAPER_PROJECTS = [
  { id: 'paper', name: 'Paper', what: 'The Minecraft server' },
  { id: 'folia', name: 'Folia', what: 'Paper with regions on many threads' },
  { id: 'velocity', name: 'Velocity', what: 'The proxy' },
] as const;

const CHANNEL_RANK: Record<string, number> = { ALPHA: 1, BETA: 2, STABLE: 3 };

export const paperFilters = z.object({
  /** Least stable channel wanted; left out: stable only. */
  channel: z.enum(['beta', 'alpha']).optional().catch(undefined),
});
type PaperFilters = z.infer<typeof paperFilters>;

export interface FillBuild {
  id: number;
  time: string;
  channel: string;
  commits?: { sha?: string; time?: string; message?: string }[];
}

interface PaperState {
  etag?: string;
  versions?: string[];
}

export function createPaperProvider(
  options: {
    fetch?: Fetch;
    countApiCall?: (service: string, count?: number) => void;
  } = {},
): Provider {
  const doFetch = options.fetch ?? fetch;

  const fill = async (
    path: string,
    ctx: Ctx,
    etag?: string,
  ): Promise<{ status: number; body: unknown; etag: string | null }> => {
    ctx.countApiCall(PAPER_ID);
    const reply = await request(doFetch, 'PaperMC', `${FILL}${path}`, {
      headers: {
        Accept: 'application/json',
        ...(etag ? { 'If-None-Match': etag } : {}),
      },
    });
    if (reply.status === 304)
      return { status: 304, body: undefined, etag: etag ?? null };
    let body: unknown;
    try {
      body = JSON.parse(reply.text);
    } catch {
      body = undefined;
    }
    if (reply.status !== 200)
      throw new HttpError(`PaperMC answered ${reply.status}`, {
        status: reply.status,
        body,
      });
    return { status: 200, body, etag: reply.headers.get('etag') };
  };

  const checkOne = async (source: Source, ctx: Ctx): Promise<SourceResult> => {
    const project = PAPER_PROJECTS.find(
      (each) => each.id === source.externalId,
    );
    if (!project)
      return {
        sourceId: source.id,
        ok: false,
        notFound: true,
        error: 'PaperMC has no project with this name.',
      };
    const state = (source.checkState ?? {}) as PaperState;
    const listed = await fill(`/projects/${project.id}`, ctx, state.etag);
    const versions =
      listed.status === 304 && state.versions
        ? state.versions
        : watchedVersions(listed.body);
    const items: FoundItem[] = [];
    for (const version of versions) {
      const builds = await fill(
        `/projects/${project.id}/versions/${encodeURIComponent(version)}/builds`,
        ctx,
      );
      if (!Array.isArray(builds.body)) continue;
      for (const build of (builds.body as FillBuild[]).slice(0, BUILD_ITEMS)) {
        const item = buildItem(project, version, build);
        if (item) items.push(item);
      }
    }
    return {
      sourceId: source.id,
      ok: true,
      items,
      checkState: {
        ...(listed.etag ? { etag: listed.etag } : {}),
        versions,
      },
      title: project.name,
      link: `https://papermc.io/downloads/${project.id}`,
    };
  };

  return {
    id: PAPER_ID,
    label: 'Paper builds',
    category: 'games',
    mode: 'poll',
    filters: paperFilters,
    filterChoices: [
      {
        key: 'channel',
        label: 'Builds',
        options: [
          { value: 'default', label: 'Stable only' },
          { value: 'beta', label: 'Beta and stable' },
          { value: 'alpha', label: 'Every build, alpha too' },
        ],
      },
    ],

    isLink: (input) =>
      /^(?:https?:\/\/)?(?:www\.)?papermc\.io\/(?:downloads|software)\/(paper|folia|velocity)/i.test(
        input.trim(),
      ),

    resolve(input: string): Promise<Candidate[]> {
      const text = input.trim().toLowerCase();
      const named = PAPER_PROJECTS.filter((project) =>
        text.includes(project.id),
      );
      return Promise.resolve(
        (named.length > 0 ? named : PAPER_PROJECTS).map((project) => ({
          externalId: project.id,
          title: project.name,
          subtitle: project.what,
          link: `https://papermc.io/downloads/${project.id}`,
        })),
      );
    },

    async check(sources: Source[], ctx: Ctx): Promise<CheckResult> {
      const results: SourceResult[] = [];
      for (const source of sources) {
        try {
          results.push(await checkOne(source, ctx));
        } catch (error) {
          const service =
            !(error instanceof HttpError) ||
            error.serviceDown ||
            error.status === 429;
          results.push({
            sourceId: source.id,
            ok: false,
            error: `PaperMC can't be checked: ${error instanceof Error ? error.message : String(error)}`,
            ...(service ? { scope: 'service' as const } : {}),
          });
        }
      }
      return { results };
    },

    intervalMs: () => MINECRAFT_INTERVAL_MS,

    accepts(event: Event, saved: unknown): string | undefined {
      const filters = saved as PaperFilters;
      const channel =
        typeof event.details.channel === 'string'
          ? event.details.channel
          : 'ALPHA';
      const rank = CHANNEL_RANK[channel] ?? 1;
      const wanted =
        filters.channel === 'alpha' ? 1 : filters.channel === 'beta' ? 2 : 3;
      if (rank >= wanted) return undefined;
      return `It's a${channel === 'ALPHA' ? 'n alpha' : ' beta'} build, and this follow wants ${wanted === 3 ? 'stable builds only' : 'beta or stable builds'}`;
    },

    card(event: Event, source): CardData {
      const details = event.details;
      const version =
        typeof details.version === 'string' ? details.version : '';
      const channel = channelName(
        typeof details.channel === 'string' ? details.channel : '',
      );
      const change =
        typeof details.change === 'string' ? details.change : undefined;
      const changes = typeof details.changes === 'number' ? details.changes : 0;
      return {
        plain: true,
        label: `${source.title} build`,
        name: source.title,
        title: event.title,
        ...(change ? { subtitle: change } : {}),
        facts: [
          channel,
          ...(changes > 1 ? [`${changes} changes`] : []),
          ...(version ? [`Minecraft ${version}`] : []),
        ].slice(0, 3),
        ...(event.url ? { link: event.url } : {}),
        linkLabel: 'Downloads',
        text: `${event.title} (${channel.toLowerCase()})${change ? `: ${change}` : ''}`,
        row: { title: event.title, detail: channel },
      };
    },
  };
}

/**
 * The versions to read builds for: the newest, and the two newest full
 * releases, since a new version can have only alpha builds for weeks while
 * the one before still gets stable builds.
 */
export function watchedVersions(body: unknown): string[] {
  const groups =
    body && typeof body === 'object' && 'versions' in body
      ? body.versions
      : undefined;
  if (!groups || typeof groups !== 'object') return [];
  const all: string[] = [];
  for (const group of Object.values(groups)) {
    if (!Array.isArray(group)) continue;
    for (const version of group as unknown[])
      if (typeof version === 'string') all.push(version);
  }
  const releases = all.filter((version) => !version.includes('-'));
  return [...new Set([all[0], ...releases.slice(0, 2)])].filter(
    (version): version is string => version !== undefined,
  );
}

export function buildItem(
  project: { id: string; name: string },
  version: string,
  build: FillBuild,
): FoundItem | undefined {
  const at = Date.parse(build.time);
  if (!Number.isInteger(build.id) || Number.isNaN(at)) return undefined;
  const first = build.commits?.[0]?.message?.split('\n')[0]?.trim();
  return {
    kind: 'build',
    externalId: `${version}#${build.id}`,
    title: `${project.name} ${version} #${build.id}`,
    url: `https://papermc.io/downloads/${project.id}`,
    publishedAt: at,
    details: {
      version,
      build: build.id,
      channel: build.channel,
      ...(first ? { change: first.replace(/\s*\(#\d+\)$/, '') } : {}),
      changes: build.commits?.length ?? 0,
    },
  };
}

function channelName(channel: string): string {
  if (channel === 'STABLE') return 'Stable';
  if (channel === 'BETA') return 'Beta';
  return 'Alpha';
}
