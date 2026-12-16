import { z } from 'zod';
import { DAY } from '../../core/clock.js';
import { HttpError } from '../http.js';
import {
  type TmdbClient,
  TmdbKeyRejected,
  TMDB_NOT_SET_UP,
  tmdbImage,
} from '../tmdb.js';
import { DROP_TIME_CHOICE, dropTimeFilter, imdbId } from '../tv/index.js';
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

// Movies (PLAN.md section 5): TMDB's US release dates, checked daily, with
// theatrical and digital releases as separate switches. A release date has
// no time, so it goes out at the drop time; the movie is checked again then,
// in case the date moved.
//
// TMDB's release types (developer.themoviedb.org, checked December 2026):
// 1 premiere, 2 theatrical (limited), 3 theatrical, 4 digital, 5 physical,
// 6 TV. A digital release's note often names the service.

export const MOVIE_ID = 'movie';
const COUNTRY = 'US';

export const movieFilters = z.object({
  theatrical: z.boolean().default(true).catch(true),
  digital: z.boolean().default(true).catch(true),
  dropTime: dropTimeFilter,
});

export interface ReleaseDate {
  certification?: string;
  note?: string;
  release_date: string;
  type: number;
}

export interface TmdbMovie {
  id: number;
  title: string;
  release_date?: string;
  backdrop_path?: string | null;
  poster_path?: string | null;
  runtime?: number | null;
  homepage?: string | null;
  release_dates?: {
    results?: { iso_3166_1: string; release_dates: ReleaseDate[] }[];
  };
}

export interface MovieOptions {
  tmdb: TmdbClient;
  now?: () => number;
}

export function createMovieProvider(options: MovieOptions): Provider {
  const { tmdb } = options;
  const now = options.now ?? (() => Date.now());

  const toCandidate = (movie: TmdbMovie): Candidate => {
    const date = movie.release_date ?? '';
    const ahead =
      date !== '' && Date.parse(`${date}T00:00:00Z`) > now()
        ? `Out ${shortDate(date)}`
        : date.slice(0, 4);
    const poster = tmdbImage(movie.poster_path, 'w185');
    return {
      externalId: String(movie.id),
      title: movie.title,
      link: movieLink(movie.id),
      ...(poster ? { art: poster } : {}),
      ...(ahead ? { subtitle: ahead } : {}),
    };
  };

  const checkMovie = async (
    source: Source,
    ctx: Ctx,
  ): Promise<SourceResult> => {
    let movie: TmdbMovie;
    try {
      movie = await tmdb.get<TmdbMovie>(
        `/movie/${encodeURIComponent(source.externalId)}`,
        { append_to_response: 'release_dates' },
        ctx.countApiCall,
      );
    } catch (error) {
      if (error instanceof HttpError && error.status === 404)
        return {
          sourceId: source.id,
          ok: false,
          notFound: true,
          error: 'TMDB has no movie with this ID any more.',
        };
      throw error;
    }
    const poster = tmdbImage(movie.poster_path, 'w185');
    return {
      sourceId: source.id,
      ok: true,
      items: releaseItems(movie),
      title: movie.title,
      link: movieLink(movie.id),
      ...(poster ? { art: poster } : {}),
    };
  };

  return {
    id: MOVIE_ID,
    label: 'Movies',
    category: 'movies',
    mode: 'schedule',
    filters: movieFilters,
    filterChoices: [DROP_TIME_CHOICE],
    filterToggles: [
      { key: 'theatrical', label: 'In theaters' },
      { key: 'digital', label: 'Digital release' },
    ],
    batchSize: 40,

    isLink: (input) => tmdbMovieId(input) !== undefined,

    unavailable: () => (tmdb.configured ? undefined : TMDB_NOT_SET_UP),

    accepts(event: Event, saved: unknown): string | undefined {
      const filters = movieFilters.parse(saved ?? {});
      if (event.kind === 'theatrical' && !filters.theatrical)
        return 'Theatrical releases are turned off';
      if (event.kind === 'digital' && !filters.digital)
        return 'Digital releases are turned off';
      return undefined;
    },

    async resolve(input: string): Promise<Candidate[]> {
      const text = input.trim();
      const id = tmdbMovieId(text);
      if (id) {
        try {
          return [toCandidate(await tmdb.get<TmdbMovie>(`/movie/${id}`))];
        } catch (error) {
          if (error instanceof HttpError && error.status === 404) return [];
          throw error;
        }
      }
      const imdb = imdbId(text);
      if (imdb) {
        const found = await tmdb.get<{ movie_results?: TmdbMovie[] }>(
          `/find/${imdb}`,
          { external_source: 'imdb_id' },
        );
        return (found.movie_results ?? []).slice(0, 1).map(toCandidate);
      }
      const found = await tmdb.get<{ results?: TmdbMovie[] }>('/search/movie', {
        query: text.slice(0, 100),
        include_adult: 'false',
      });
      return (found.results ?? []).slice(0, 5).map(toCandidate);
    },

    async check(sources: Source[], ctx: Ctx): Promise<CheckResult> {
      const results: SourceResult[] = [];
      let failure: Extract<SourceResult, { ok: false }> | undefined;
      let rejected: string | undefined;
      for (const source of sources) {
        if (failure) {
          results.push({ ...failure, sourceId: source.id });
          continue;
        }
        try {
          results.push(await checkMovie(source, ctx));
        } catch (error) {
          const service =
            error instanceof TmdbKeyRejected ||
            (error instanceof HttpError &&
              (error.serviceDown || error.status === 429));
          if (error instanceof TmdbKeyRejected) rejected = error.message;
          const entry: Extract<SourceResult, { ok: false }> = {
            sourceId: source.id,
            ok: false,
            error:
              error instanceof TmdbKeyRejected
                ? error.message
                : `TMDB can't be checked: ${error instanceof Error ? error.message : String(error)}`,
            ...(service ? { scope: 'service' as const } : {}),
            ...(error instanceof HttpError && error.retryAfterMs !== undefined
              ? { retryAfterMs: error.retryAfterMs }
              : {}),
          };
          results.push(entry);
          if (service) failure = entry;
        }
      }
      return {
        results,
        ...(rejected && tmdb.configured
          ? { warning: { key: 'key', text: `⚠️ ${rejected}` } }
          : {}),
      };
    },

    intervalMs: () => DAY,

    upcomingLine(event) {
      const note =
        typeof event.details.note === 'string' ? event.details.note.trim() : '';
      if (event.kind === 'digital')
        return { text: note ? `On digital (${note})` : 'On digital' };
      return {
        text:
          event.details.limited === true
            ? 'In select US theaters'
            : 'In US theaters',
      };
    },

    card(event: Event, source): CardData {
      const details = event.details;
      const backdrop =
        typeof details.backdrop === 'string' ? details.backdrop : undefined;
      const homepage =
        typeof details.homepage === 'string' && details.homepage !== ''
          ? details.homepage
          : undefined;
      const note = typeof details.note === 'string' ? details.note.trim() : '';
      const runtime = Number(details.runtime);
      const certification =
        typeof details.certification === 'string'
          ? details.certification.trim()
          : '';
      const facts = [
        ...(certification ? [certification] : []),
        ...(runtime > 0 ? [hoursAndMinutes(runtime)] : []),
      ];
      const digital = event.kind === 'digital';
      const title = digital
        ? note
          ? `On digital today: ${note}`
          : 'On digital today'
        : details.limited === true
          ? 'In select US theaters today'
          : 'In US theaters today';
      return {
        label: digital ? 'Out on digital' : 'In theaters',
        name: source.title,
        title,
        facts,
        ...(backdrop ? { art: backdrop } : {}),
        ...((homepage ?? event.url)
          ? { link: homepage ?? event.url ?? '' }
          : {}),
        linkLabel: homepage ? 'Official site' : 'TMDB',
        ...(runtime > 0
          ? { vars: { duration: hoursAndMinutes(runtime) } }
          : {}),
        text: digital
          ? `${source.title} is out on digital today${note ? ` (${note})` : ''}`
          : `${source.title} is in theaters today`,
        row: {
          title: source.title,
          detail: digital ? 'On digital' : 'In theaters',
        },
      };
    },
  };
}

/** The US theatrical and digital releases, each known only by its date. */
export function releaseItems(movie: TmdbMovie): FoundItem[] {
  const dates =
    movie.release_dates?.results?.find((entry) => entry.iso_3166_1 === COUNTRY)
      ?.release_dates ?? [];
  const earliest = (types: number[]) =>
    dates
      .filter(
        (entry) =>
          types.includes(entry.type) &&
          /^\d{4}-\d{2}-\d{2}/.test(entry.release_date),
      )
      .sort((a, b) => a.release_date.localeCompare(b.release_date))[0];
  // A wide release, else a limited one.
  const theatrical = earliest([3]) ?? earliest([2]);
  const digital = earliest([4]);
  const backdrop = tmdbImage(movie.backdrop_path);
  const common = {
    ...(backdrop ? { backdrop } : {}),
    ...(movie.runtime ? { runtime: movie.runtime } : {}),
    ...(movie.homepage ? { homepage: movie.homepage } : {}),
  };
  const items: FoundItem[] = [];
  for (const [kind, release] of [
    ['theatrical', theatrical],
    ['digital', digital],
  ] as const) {
    if (!release) continue;
    const date = release.release_date.slice(0, 10);
    items.push({
      kind,
      externalId: COUNTRY,
      title: movie.title,
      url: movieLink(movie.id),
      publishedAt: Date.parse(`${date}T12:00:00Z`),
      releaseDate: date,
      details: {
        ...common,
        ...(release.certification
          ? { certification: release.certification }
          : {}),
        ...(release.note ? { note: release.note } : {}),
        ...(release.type === 2 ? { limited: true } : {}),
      },
    });
  }
  return items;
}

function movieLink(id: number): string {
  return `https://www.themoviedb.org/movie/${id}`;
}

function hoursAndMinutes(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
}

/** "19 Dec 2026" */
function shortDate(date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** 123 from themoviedb.org/movie/123-the-lighthouse-keepers. */
export function tmdbMovieId(input: string): string | undefined {
  return /^(?:https?:\/\/)?(?:www\.)?themoviedb\.org\/movie\/(\d+)/i.exec(
    input.trim(),
  )?.[1];
}
