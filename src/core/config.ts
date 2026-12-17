import { z } from 'zod';

// Settings come from the environment (.env on the server). Error messages name
// the setting but never print its value, so a key can't leak into a log.

const discordId = z
  .string()
  .regex(/^\d{17,20}$/, 'must be a Discord ID: 17 to 20 digits');

const optionalText = z
  .string()
  .trim()
  .transform((value) => (value === '' ? undefined : value))
  .optional();

const schema = z.object({
  DISCORD_MODE: z.enum(['live', 'offline']).default('live'),
  DISCORD_TOKEN: optionalText,
  DISCORD_GUILD_ID: optionalText.pipe(discordId.optional()),
  DISCORD_OWNER_ID: optionalText.pipe(discordId.optional()),
  DATA_DIR: z.string().default('./data'),
  DEFAULT_TIME_ZONE: z
    .string()
    .default('America/Chicago')
    .refine(isTimeZone, 'must be a time zone name such as America/Chicago'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  // Phase 3: sources and the private web server. All optional: a source
  // without its keys says so in /follow and /setup instead of stopping the bot.
  YOUTUBE_API_KEY: optionalText,
  TWITCH_CLIENT_ID: optionalText,
  TWITCH_CLIENT_SECRET: optionalText,
  SPOTIFY_CLIENT_ID: optionalText,
  SPOTIFY_CLIENT_SECRET: optionalText,
  PUBLIC_URL: optionalText.pipe(
    z
      .string()
      .regex(
        /^https:\/\/[a-z0-9.-]+(?::\d{1,5})?\/?$/i,
        'must be the https:// address tailscale serve gives, such as https://myserver.example.ts.net:8443',
      )
      .transform((url) => url.replace(/\/+$/, ''))
      .optional(),
  ),
  OWNER_TAILSCALE_LOGIN: optionalText,
  APP_SECRET: optionalText.pipe(
    z
      .string()
      .min(32, 'must be at least 32 characters (scripts/deploy.sh makes one)')
      .optional(),
  ),
  // Phase 4: TV, anime, movies and manga. Only movies need a key.
  TMDB_API_KEY: optionalText,
  // Phase 5: games and websites. Only game deals need a key.
  ITAD_API_KEY: optionalText,
  // Rob Run (PLAN-ROBRUN.md): works without a key; a key gets its own limit.
  METAFORGE_API_KEY: optionalText,
  // How long a Rob Run server lasts before it wipes. The developer has said
  // the 7 days may change: the bot checks it daily and DMs the owner.
  ROBRUN_CYCLE_HOURS: z.preprocess(
    (value) =>
      typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.coerce
      .number()
      .int()
      .min(1)
      .max(24 * 60)
      .default(168),
  ),
  MANGA_LANGUAGES: z
    .string()
    .trim()
    .default('en')
    .transform((value) =>
      value
        .split(',')
        // MangaDex's codes are lower case: en, pt-br, es-la.
        .map((code) => code.trim().toLowerCase())
        .filter((code) => code !== ''),
    )
    .pipe(
      z
        .array(
          z
            .string()
            .regex(
              /^[a-z]{2}(?:-[a-z]{2})?$/i,
              'must be language codes such as en, or en,es-la',
            ),
        )
        .max(10)
        .transform((codes) => (codes.length ? codes : ['en'])),
    ),
  WEB_HOST: z.string().trim().default('127.0.0.1'),
  WEB_PORT: z.coerce.number().int().min(1).max(65535).default(8420),
});

// Stand-in IDs for offline mode, where no Discord server is involved.
export const OFFLINE_GUILD_ID = '100000000000000001';
export const OFFLINE_OWNER_ID = '100000000000000002';

export interface Config {
  discordMode: 'live' | 'offline';
  discordToken: string | undefined;
  guildId: string;
  ownerId: string;
  dataDir: string;
  databasePath: string;
  defaultTimeZone: string;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  youtubeApiKey: string | undefined;
  twitchClientId: string | undefined;
  twitchClientSecret: string | undefined;
  spotifyClientId: string | undefined;
  spotifyClientSecret: string | undefined;
  /** The private HTTPS address from `tailscale serve`, without a trailing slash. */
  publicUrl: string | undefined;
  ownerTailscaleLogin: string | undefined;
  appSecret: string | undefined;
  tmdbApiKey: string | undefined;
  /** IsThereAnyDeal, for game deals and patch-note search by name. */
  itadApiKey: string | undefined;
  /** Chapter languages MangaDex alerts are for, such as ["en"]. */
  mangaLanguages: string[];
  /** MetaForge, for Rob Run. Optional: without it the limit is shared. */
  metaforgeApiKey: string | undefined;
  /** How long a Rob Run server lasts, in hours (168, 7 days). */
  robrunCycleHours: number;
  webHost: string;
  webPort: number;
}

export class ConfigError extends Error {}

export function loadConfig(
  env: Record<string, string | undefined> = process.env,
): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map(
      (issue) => `${issue.path.join('.')}: ${issue.message}`,
    );
    throw new ConfigError(`Settings problem:\n  ${problems.join('\n  ')}`);
  }
  const values = parsed.data;
  const live = values.DISCORD_MODE === 'live';

  if (live) {
    const missing = (
      ['DISCORD_TOKEN', 'DISCORD_GUILD_ID', 'DISCORD_OWNER_ID'] as const
    ).filter((name) => values[name] === undefined);
    if (missing.length > 0) {
      throw new ConfigError(
        `Missing settings: ${missing.join(', ')}. Add them to .env (see docs/SETUP.md), ` +
          'or set DISCORD_MODE=offline to run without Discord.',
      );
    }
  }

  const dataDir = values.DATA_DIR;
  return {
    discordMode: values.DISCORD_MODE,
    discordToken: values.DISCORD_TOKEN,
    guildId: values.DISCORD_GUILD_ID ?? OFFLINE_GUILD_ID,
    ownerId: values.DISCORD_OWNER_ID ?? OFFLINE_OWNER_ID,
    dataDir,
    databasePath: `${dataDir}/ak-notifier.db`,
    defaultTimeZone: values.DEFAULT_TIME_ZONE,
    logLevel: values.LOG_LEVEL,
    youtubeApiKey: values.YOUTUBE_API_KEY,
    twitchClientId: values.TWITCH_CLIENT_ID,
    twitchClientSecret: values.TWITCH_CLIENT_SECRET,
    spotifyClientId: values.SPOTIFY_CLIENT_ID,
    spotifyClientSecret: values.SPOTIFY_CLIENT_SECRET,
    publicUrl: values.PUBLIC_URL,
    ownerTailscaleLogin: values.OWNER_TAILSCALE_LOGIN,
    appSecret: values.APP_SECRET,
    tmdbApiKey: values.TMDB_API_KEY,
    itadApiKey: values.ITAD_API_KEY,
    mangaLanguages: values.MANGA_LANGUAGES,
    metaforgeApiKey: values.METAFORGE_API_KEY,
    robrunCycleHours: values.ROBRUN_CYCLE_HOURS,
    webHost: values.WEB_HOST,
    webPort: values.WEB_PORT,
  };
}

function isTimeZone(name: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: name });
    return true;
  } catch {
    return false;
  }
}
