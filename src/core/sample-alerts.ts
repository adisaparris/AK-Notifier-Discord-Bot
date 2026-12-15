import type { CardData, Category } from '../providers/types.js';

// The sample alerts /setup and /theme show: the approved designs' content
// (design/cards/), with art from fixtures/art/ so no network is needed.

export type SampleCategory = 'youtube' | 'twitch' | 'podcasts';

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
};

/** The sample for a category, or the video sample for the server default. */
export function sampleFor(category: Category | undefined): {
  category: SampleCategory;
  data: CardData;
} {
  const which: SampleCategory =
    category === 'twitch' || category === 'podcasts' ? category : 'youtube';
  return { category: which, data: SAMPLE_ALERTS[which] };
}
