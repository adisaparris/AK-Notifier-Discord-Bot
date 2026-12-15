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
