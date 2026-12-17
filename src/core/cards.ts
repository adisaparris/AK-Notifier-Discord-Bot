import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { Store } from '../db/store.js';
import type { CardData, Category } from '../providers/types.js';
import { altText } from '../render/alt.js';
import type { Card } from '../render/card.js';
import type { IconName } from '../render/icons.js';
import type { Renderer } from '../render/pool.js';
import type { Layout, ThemeId } from '../render/themes.js';
import sharp from 'sharp';
import { findTheme, themeOfChoice, type ThemeChoice } from './custom-themes.js';
import type { ArtLoader } from './art-loader.js';
import { HOUR } from './clock.js';
import { errorMessage, type Logger } from './logger.js';
import type { AttachedCard } from './message.js';

// Turns what an alert shows (CardData) into a card picture, saved in
// <data>/cards/ so a retry attaches exactly the same file. A card that cannot
// be drawn never stops the alert: it goes out as text alone.

/** Each category's layout (PLAN.md section 6, "Layouts"). */
export const LAYOUT_FOR: Record<Category, Layout> = {
  shows: 'backdrop',
  anime: 'backdrop',
  movies: 'backdrop',
  games: 'backdrop',
  youtube: 'screen',
  twitch: 'screen',
  podcasts: 'cover',
  manga: 'cover',
  sites: 'plain',
};

export const DEFAULT_THEME: ThemeId = 'cinematic';
/** Server-wide settings, in the settings table. */
export const SETTINGS = {
  defaultTheme: 'default_theme',
  categoryTheme: (category: Category) => `theme.${category}`,
  /** "off" turns off the Manga sound effects. */
  soundEffects: 'manga_sound_effects',
} as const;

/**
 * The follow's own theme, then the category's, then the server default
 * (PLAN.md section 6, "Which theme wins"). A theme that was deleted is
 * skipped.
 */
export function resolveTheme(
  store: Store,
  followTheme: string | null,
  category: Category,
): ThemeChoice {
  return resolveThemeLayer(store, followTheme, category).value;
}

/** resolveTheme, and which setting it came from. */
export function resolveThemeLayer(
  store: Store,
  followTheme: string | null,
  category: Category,
): { value: ThemeChoice; from: 'follow' | 'category' | 'server' | 'default' } {
  const layers = [
    ['follow', followTheme],
    ['category', store.getSetting(SETTINGS.categoryTheme(category))],
    ['server', store.getSetting(SETTINGS.defaultTheme)],
  ] as const;
  for (const [from, id] of layers) {
    const theme = findTheme(store, id);
    if (theme) return { value: theme, from };
  }
  return { value: DEFAULT_THEME, from: 'default' };
}

/** The server's default theme, ignoring follow and category. */
export function serverTheme(store: Store): ThemeChoice {
  return (
    findTheme(store, store.getSetting(SETTINGS.defaultTheme)) ?? DEFAULT_THEME
  );
}

export function soundEffectsOn(store: Store): boolean {
  return store.getSetting(SETTINGS.soundEffects) !== 'off';
}

/**
 * Rows a List card shows: render/card.ts's LIST_ROWS, repeated here so the
 * main thread doesn't load the renderer (test/cards.test.ts keeps them equal).
 */
export const LIST_ROWS = 6;

/** What a List card shows. */
export interface ListCard {
  label: string;
  heading: string;
  facts?: string[];
  /** For the alt text: every row, not only those that fit. */
  what: string;
  items: {
    title: string;
    detail?: string;
    category: Category;
    /** The icon, if not the category's (Rob Run's safe). */
    icon?: IconName;
    /** A link, or "fixture:<file>". */
    art?: string;
  }[];
  /** More than the items given. */
  more?: number;
}

export interface CardChoices {
  category: Category;
  theme: ThemeChoice;
  soundEffects: boolean;
  /** 'small' draws the same card at 40% (PLAN.md section 7, card size). */
  size?: 'full' | 'small';
}

/** A small card's size: the full card at 40%. */
export const SMALL_CARD = { width: 480, height: 252 } as const;

/** The layout a category's alerts use in a theme. */
export function layoutFor(theme: ThemeChoice, category: Category): Layout {
  return themeOfChoice(theme).layouts?.[category] ?? LAYOUT_FOR[category];
}

/** The card for an alert. Backdrop shows the show's name big and the episode under it. */
export function cardFor(
  data: CardData,
  choices: CardChoices,
  art?: Buffer,
): Card {
  // Spotify's covers are never cropped: podcasts always use Cover.
  const layout = data.plain
    ? 'plain'
    : data.spotify
      ? 'cover'
      : layoutFor(choices.theme, choices.category);
  const words =
    layout === 'backdrop'
      ? { heading: data.name, subtitle: data.title }
      : {
          heading: data.title,
          name: data.name,
          ...(data.subtitle ? { subtitle: data.subtitle } : {}),
        };
  return {
    layout,
    theme: choices.theme,
    category: choices.category,
    ...(data.icon ? { icon: data.icon } : {}),
    label: data.label,
    ...words,
    facts: data.facts.slice(0, 3),
    ...(art && !data.plain ? { art: { data: art } } : {}),
    ...(data.spotify ? { spotify: true } : {}),
    // ドーン for episodes, movies and games; キター for a stream going live.
    soundEffect: choices.soundEffects
      ? choices.category === 'twitch'
        ? 'kita'
        : 'boom'
      : false,
  };
}

/**
 * Several releases in one alert, such as a season out at once: the List
 * card, as in the approved "Season 2 is out" design.
 */
export function listCardFor(data: CardData, choices: CardChoices): ListCard {
  const rows = data.list ?? [];
  return {
    label: data.label,
    heading: data.name,
    facts: data.facts.slice(0, 3),
    what: `${data.label}: ${data.name}, ${data.title}. ${rows
      .map((row) => row.title)
      .join('; ')}`,
    items: rows.map((row) => ({ ...row, category: choices.category })),
  };
}

/** Alt text has room for this many characters on Discord. */
const ALT_LIMIT = 1024;
/**
 * Cards (the artwork the bot drew) are kept this long, so Activity can show
 * them and Resend can post them again (PLAN.md section 10, Phase 7).
 */
export const CARD_KEEP_MS = 30 * 24 * HOUR;

export class CardMaker {
  readonly dir: string;
  private readonly renderer: Renderer;
  private readonly loadArt: ArtLoader;
  private readonly log: Logger;
  private readonly now: () => number;
  private readonly making = new Map<
    string,
    Promise<AttachedCard | undefined>
  >();
  private lastPrune = 0;

  constructor(options: {
    dataDir: string;
    renderer: Renderer;
    loadArt: ArtLoader;
    log: Logger;
    now?: () => number;
  }) {
    this.dir = join(options.dataDir, 'cards');
    this.renderer = options.renderer;
    this.loadArt = options.loadArt;
    this.log = options.log;
    this.now = options.now ?? (() => Date.now());
  }

  /** Where a card's file is. */
  path(file: string): string {
    return join(this.dir, file);
  }

  /**
   * Draws the card for an alert, or finds it already drawn: every delivery of
   * one alert in one theme shares a file. Undefined if it cannot be drawn.
   */
  make(
    data: CardData,
    choices: CardChoices,
  ): Promise<AttachedCard | undefined> {
    if (data.list) return this.makeList(listCardFor(data, choices), choices);
    return this.cached(
      { version: 1, data, choices },
      async () =>
        cardFor(
          data,
          choices,
          await this.art(data.plain ? undefined : data.art),
        ),
      choices.size,
    );
  }

  /** Draws a List card, such as a "While I was offline" digest. */
  makeList(
    list: ListCard,
    choices: CardChoices,
  ): Promise<AttachedCard | undefined> {
    return this.cached(
      { version: 1, list, choices },
      async () => ({
        layout: 'list',
        theme: choices.theme,
        category: choices.category,
        label: list.label,
        heading: list.heading,
        facts: list.facts ?? [],
        what: list.what,
        items: await Promise.all(
          list.items.slice(0, LIST_ROWS).map(async (item) => {
            const art = await this.art(item.art);
            return {
              title: item.title,
              category: item.category,
              ...(item.icon ? { icon: item.icon } : {}),
              ...(item.detail ? { detail: item.detail } : {}),
              ...(art ? { art } : {}),
            };
          }),
        ),
        more: Math.max(0, list.items.length - LIST_ROWS) + (list.more ?? 0),
      }),
      choices.size,
    );
  }

  private cached(
    what: unknown,
    build: () => Promise<Card>,
    size: CardChoices['size'],
  ): Promise<AttachedCard | undefined> {
    const key = createHash('sha256')
      .update(JSON.stringify(what))
      .digest('hex')
      .slice(0, 32);
    const pending = this.making.get(key);
    if (pending) return pending;
    const made = this.draw(key, build, size).finally(() =>
      this.making.delete(key),
    );
    this.making.set(key, made);
    return made;
  }

  private async art(url: string | undefined): Promise<Buffer | undefined> {
    if (!url) return undefined;
    try {
      return await this.loadArt(url);
    } catch (error) {
      this.log.warn(
        'Could not fetch the artwork; drawing the card without it',
        {
          error: errorMessage(error),
        },
      );
      return undefined;
    }
  }

  /** Deletes cards older than CARD_KEEP_MS. Runs at most once an hour. */
  prune(): void {
    const now = this.now();
    if (now - this.lastPrune < HOUR) return;
    this.lastPrune = now;
    if (!existsSync(this.dir)) return;
    for (const file of readdirSync(this.dir)) {
      const path = join(this.dir, file);
      try {
        if (now - statSync(path).mtimeMs > CARD_KEEP_MS) unlinkSync(path);
      } catch {
        // Gone already.
      }
    }
  }

  private async draw(
    key: string,
    build: () => Promise<Card>,
    size: CardChoices['size'],
  ): Promise<AttachedCard | undefined> {
    this.prune();
    const file = `${key}.png`;
    const card = await build();
    const alt = altText(card).slice(0, ALT_LIMIT);
    if (existsSync(this.path(file))) {
      // Used again: it starts its 30 days again.
      try {
        const at = new Date(this.now());
        utimesSync(this.path(file), at, at);
      } catch {
        // Deleted meanwhile: drawn again next time.
      }
      return { file, alt };
    }
    try {
      const started = this.now();
      let { png } = await this.renderer.render(card);
      if (size === 'small')
        png = await sharp(png)
          .resize(SMALL_CARD.width, SMALL_CARD.height, { kernel: 'lanczos3' })
          .png({ compressionLevel: 6 })
          .toBuffer();
      mkdirSync(this.dir, { recursive: true });
      writeFileSync(`${this.path(file)}.tmp`, png);
      renameSync(`${this.path(file)}.tmp`, this.path(file));
      this.log.debug('Drew a card', {
        theme: typeof card.theme === 'string' ? card.theme : card.theme.id,
        layout: card.layout,
        ms: this.now() - started,
      });
      return { file, alt };
    } catch (error) {
      this.log.warn('Could not draw the card; the alert goes out as text', {
        error: errorMessage(error),
      });
      return undefined;
    }
  }
}
