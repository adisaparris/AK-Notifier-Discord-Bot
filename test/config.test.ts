import { describe, expect, it } from 'vitest';
import {
  ConfigError,
  loadConfig,
  OFFLINE_OWNER_ID,
} from '../src/core/config.js';

const TOKEN = 'not-a-real-token.but-shaped-like-one';

describe('settings', () => {
  it('needs the Discord settings to run live, and names what is missing', () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
    expect(() => loadConfig({})).toThrow(
      /DISCORD_TOKEN, DISCORD_GUILD_ID, DISCORD_OWNER_ID/,
    );
  });

  it('treats an empty value as missing', () => {
    expect(() =>
      loadConfig({
        DISCORD_TOKEN: '  ',
        DISCORD_GUILD_ID: '100000000000000010',
        DISCORD_OWNER_ID: '100000000000000011',
      }),
    ).toThrow(/DISCORD_TOKEN/);
  });

  it('never repeats a value in an error message', () => {
    let message = '';
    try {
      loadConfig({
        DISCORD_TOKEN: TOKEN,
        DISCORD_GUILD_ID: TOKEN,
        DISCORD_OWNER_ID: TOKEN,
      });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('DISCORD_GUILD_ID');
    expect(message).not.toContain(TOKEN);
  });

  it('runs offline with no keys at all', () => {
    const config = loadConfig({ DISCORD_MODE: 'offline', DATA_DIR: '/tmp/x' });
    expect(config.discordMode).toBe('offline');
    expect(config.ownerId).toBe(OFFLINE_OWNER_ID);
    expect(config.databasePath).toBe('/tmp/x/ak-notifier.db');
    expect(config.defaultTimeZone).toBe('America/Chicago');
  });

  it('rejects a time zone that does not exist', () => {
    expect(() =>
      loadConfig({
        DISCORD_MODE: 'offline',
        DEFAULT_TIME_ZONE: 'Mars/Olympus',
      }),
    ).toThrow(/DEFAULT_TIME_ZONE/);
  });
});
