import type { CardData, Category } from '../providers/types.js';

// The sample alerts /setup and /theme show: the approved designs' content
// (design/cards/), with art from fixtures/art/ so no network is needed. The
// kinds of alert added later use the sample shows in fixtures/.

export type SampleCategory =
  | 'youtube'
  | 'twitch'
  | 'podcasts'
  | 'shows'
  | 'anime'
  | 'movies'
  | 'manga'
  | 'games'
  | 'sites';

export const SAMPLE_ALERTS: Record<SampleCategory, CardData> = {
  youtube: {
    label: 'New video',
    name: 'Tiny Workshop',
    title: 'I built a synth inside a suitcase',
    facts: ['18:42'],
    art: 'fixture:thumb.jpg',
    linkLabel: 'Watch',
  },
  twitch: {
    label: 'Live now',
    name: 'Lantern Fields',
    title: 'Night shift at the lighthouse',
    facts: ['Just Chatting'],
    art: 'fixture:scene.jpg',
    linkLabel: 'Watch',
  },
  podcasts: {
    label: 'New podcast episode',
    name: 'Night Signal',
    title: 'The station that went quiet',
    facts: ['Episode 112', '54 min'],
    art: 'fixture:cover.jpg',
    linkLabel: 'Listen on Spotify',
    spotify: true,
  },
  shows: {
    label: 'New episode',
    name: 'Saltwater Kings',
    title: 'S2 E7: The Drowned Bell',
    facts: [],
    art: 'fixture:scene.jpg',
    linkLabel: 'Official site',
  },
  anime: {
    label: 'New episode',
    name: 'Starfall Courier',
    title: 'Episode 11',
    facts: ['11 of 12', 'Streamline'],
    art: 'fixture:anime-banner.jpg',
    linkLabel: 'Watch on Streamline',
  },
  movies: {
    label: 'In theaters',
    name: 'The Lighthouse Keepers',
    title: 'In US theaters today',
    facts: ['PG-13', '2 h 4 min'],
    art: 'fixture:movie.jpg',
    linkLabel: 'Official site',
  },
  manga: {
    label: 'New chapter',
    name: 'Iron Lantern',
    title: 'A Lantern for the Drowned',
    facts: ['Chapter 112', 'Vol. 12', 'Lamplight Scans'],
    art: 'fixture:manga-cover.jpg',
    linkLabel: 'Read on MangaDex',
  },
  games: {
    label: 'All-time low',
    name: 'Lantern Harbour',
    title: '$9.99 at Steam',
    facts: ['-60%', 'Was $24.99', 'Ends Jan 2'],
    art: 'fixture:scene.jpg',
    linkLabel: 'View deal',
  },
  sites: {
    label: 'New post',
    name: 'The Example Blog',
    title: 'Why we rebuilt our search from scratch',
    facts: ['8 min read'],
    linkLabel: 'Read',
    plain: true,
  },
};

const isSample = (category: Category | undefined): category is SampleCategory =>
  category !== undefined && category in SAMPLE_ALERTS;

/** The sample for a category, or the video sample for the server default. */
export function sampleFor(category: Category | undefined): {
  category: SampleCategory;
  data: CardData;
} {
  const which: SampleCategory = isSample(category) ? category : 'youtube';
  return { category: which, data: SAMPLE_ALERTS[which] };
}
