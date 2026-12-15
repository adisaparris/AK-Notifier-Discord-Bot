import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Card, ListItem } from './card.js';
import type { Layout } from './themes.js';

// Sample cards: the content of the approved files in design/cards/, the new
// designs, and the edge cases PLAN.md section 10 names. Used by the gallery
// and the tests. Art comes from fixtures/art/.

export type SampleCard = Omit<Card, 'theme'>;

export const DEFAULT_ART_DIR = fileURLToPath(
  new URL('../../fixtures/art/', import.meta.url),
);

export interface SampleArt {
  scene: Buffer;
  thumb: Buffer;
  cover: Buffer;
  light: Buffer;
  dark: Buffer;
}

export function loadSampleArt(dir = DEFAULT_ART_DIR): SampleArt {
  const read = (file: string) => readFileSync(join(dir, file));
  return {
    scene: read('scene.jpg'),
    thumb: read('thumb.jpg'),
    cover: read('cover.jpg'),
    light: read('light.jpg'),
    dark: read('dark.jpg'),
  };
}

/** The three alerts in the approved files, by the files' names. */
export function approvedSamples(
  art: SampleArt,
): Record<'episode' | 'video' | 'podcast', SampleCard> {
  return {
    episode: {
      layout: 'backdrop',
      category: 'shows',
      label: 'New episode',
      heading: 'Saltwater Kings',
      subtitle: 'S2 E7: The Drowned Bell',
      facts: [],
      art: {
        data: art.scene,
        alt: 'A leaning bell tower in front of a huge amber moon',
      },
      // The approved sample's bell toll; real alerts use ドーン or キター.
      soundEffect: 'bell',
      what: 'New episode of Saltwater Kings',
    },
    video: {
      layout: 'screen',
      category: 'youtube',
      label: 'New video',
      heading: 'I built a synth inside a suitcase',
      name: 'Tiny Workshop',
      facts: ['18:42'],
      art: {
        data: art.thumb,
        alt: 'Video thumbnail: a synthesizer built into an open suitcase',
      },
      what: 'New video from Tiny Workshop',
    },
    podcast: {
      layout: 'cover',
      category: 'podcasts',
      label: 'New podcast episode',
      heading: 'The station that went quiet',
      name: 'Night Signal',
      facts: ['Episode 112', '54 min'],
      art: { data: art.cover, alt: 'Night Signal podcast cover: a radio mast' },
      what: 'New episode of Night Signal',
    },
  };
}

/** The new designs the owner is asked to approve. */
export function designSamples(art: SampleArt): Record<string, SampleCard> {
  const approved = approvedSamples(art);
  return {
    'plain-site': {
      layout: 'plain',
      category: 'sites',
      label: 'New post',
      heading: 'Why we rebuilt our search from scratch',
      name: 'The Example Blog',
      facts: ['8 min read'],
    },
    'plain-patch': {
      layout: 'plain',
      category: 'games',
      label: 'Patch notes',
      heading: 'Harbour update 1.4',
      subtitle: 'New boats, fishing rebalance, 41 fixes',
      facts: [],
    },
    'list-digest': {
      layout: 'list',
      category: 'shows',
      label: 'While I was offline',
      heading: '9 new alerts',
      facts: [],
      items: digestItems(art),
      more: 3,
    },
    'list-season': {
      layout: 'list',
      category: 'shows',
      label: 'Season 2 is out',
      heading: 'Saltwater Kings',
      facts: ['8 episodes'],
      more: 2,
      items: [
        'The Long Tide',
        'Salt and Iron',
        'A Harbour of Bones',
        'The Lantern Keeper',
        'Low Water',
        'The Drowned Bell',
      ].map((title, index) => ({
        title: `E${index + 1}: ${title}`,
        detail: `${48 + index * 3} min`,
        category: 'shows' as const,
        art: art.scene,
      })),
    },
    'cover-spotify': { ...approved.podcast, spotify: true },
    'backdrop-boom': {
      ...approved.episode,
      soundEffect: 'boom',
    },
    'backdrop-kita': {
      ...approved.episode,
      category: 'twitch',
      label: 'Live now',
      heading: 'Lantern Fields',
      subtitle: 'Building a lighthouse, day 3',
      soundEffect: 'kita',
    },
  };
}

function digestItems(art: SampleArt): ListItem[] {
  return [
    {
      title: 'Saltwater Kings',
      detail: 'S2 E7',
      category: 'shows',
      art: art.scene,
    },
    {
      title: 'I built a synth inside a suitcase',
      detail: '18:42',
      category: 'youtube',
      art: art.thumb,
    },
    {
      title: 'The station that went quiet',
      detail: '54 min',
      category: 'podcasts',
      art: art.cover,
    },
    { title: 'Lantern Fields is live', detail: 'Live', category: 'twitch' },
    { title: 'Patch 1.4: Harbour update', detail: 'Notes', category: 'games' },
    {
      title: 'Why we rebuilt our search from scratch',
      detail: '8 min',
      category: 'sites',
    },
  ];
}

function withoutArt<T extends { art?: unknown }>(value: T): T {
  const copy = { ...value };
  delete copy.art;
  return copy;
}

/** 120 characters exactly. */
export const LONG_TITLE =
  'The Extraordinarily Long and Winding Story of How One Small Town Radio Station Kept On Broadcasting Right Through Winter';
export const JAPANESE_TITLE = '星降る港の魔法使いと沈んだ鐘の物語';
export const EMOJI_TITLE = '🎉 Big news: we’re going on tour 🚐🎸';

/** The edge cases of PLAN.md section 10, for one layout. */
export function edgeSamples(
  art: SampleArt,
  layout: Layout,
): Record<string, SampleCard> {
  const approved = approvedSamples(art);
  const base: SampleCard =
    layout === 'backdrop'
      ? approved.episode
      : layout === 'screen'
        ? approved.video
        : layout === 'cover'
          ? approved.podcast
          : layout === 'plain'
            ? { ...approved.episode, layout: 'plain' }
            : {
                layout: 'list',
                category: 'shows',
                label: 'While I was offline',
                heading: '9 new alerts',
                facts: [],
                items: digestItems(art),
                more: 3,
              };
  const card = (changes: Partial<SampleCard>): SampleCard => ({
    ...base,
    ...changes,
  });
  const cases: Record<string, SampleCard> = {
    long: card({ heading: LONG_TITLE }),
    japanese: card({
      heading: JAPANESE_TITLE,
      ...(base.subtitle ? { subtitle: '第2期 第7話「沈んだ鐘」' } : {}),
      ...(base.name ? { name: '夜の信号' } : {}),
    }),
    emoji: card({ heading: EMOJI_TITLE }),
  };
  if (layout === 'list') {
    cases.long = card({
      heading: LONG_TITLE,
      items: digestItems(art).map((item) => ({ ...item, title: LONG_TITLE })),
    });
    cases.japanese = card({
      label: 'オフライン中の通知',
      heading: JAPANESE_TITLE,
      items: digestItems(art).map((item, index) => ({
        ...item,
        title: index % 2 === 0 ? JAPANESE_TITLE : '夜の信号 第112回',
      })),
    });
    cases.emoji = card({
      heading: EMOJI_TITLE,
      items: digestItems(art).map((item) => ({
        ...item,
        title: `${item.title} 🎉`,
      })),
    });
    cases['no-art'] = card({
      items: digestItems(art).map((item) => withoutArt(item)),
    });
    return cases;
  }
  if (layout !== 'plain') {
    cases.light = card({ art: { data: art.light } });
    cases.dark = card({ art: { data: art.dark } });
    // Drawn as Plain: picture layouts need a picture.
    cases['no-art'] = withoutArt(base);
  }
  return cases;
}
