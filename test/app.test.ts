import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { type App, startApp } from '../src/app.js';
import { loadConfig } from '../src/core/config.js';
import { silentLogger } from '../src/core/logger.js';
import { addFollow } from '../src/core/rules.js';
import type { OfflineMessage } from '../src/discord/offline.js';
import { publishFakeItem } from '../src/providers/fake/index.js';

let dir = '';
let app: App | undefined;
afterEach(async () => {
  await app?.stop();
  app = undefined;
  rmSync(dir, { recursive: true, force: true });
});

async function waitFor<T>(
  read: () => T | undefined,
  timeoutMs = 5000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error('Timed out');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe('the app, without any keys', () => {
  it('starts offline, follows the fake show quietly, and posts one new episode', async () => {
    dir = mkdtempSync(join(tmpdir(), 'ak-app-'));
    const config = loadConfig({ DISCORD_MODE: 'offline', DATA_DIR: dir });
    app = await startApp(config, {
      log: silentLogger,
      tickMs: 20,
      fakeIntervalMs: 50,
    });
    const { store } = app.engine;
    const now = Date.now();
    const source = store.upsertSource(
      {
        provider: 'fake',
        externalId: 'saltwater-kings',
        title: 'Saltwater Kings',
      },
      now,
    );
    addFollow(
      store,
      {
        sourceId: source.id,
        channelId: '300000000000000001',
        createdBy: config.ownerId,
      },
      now,
    );
    await waitFor(() => store.getSource(source.id)?.seededAt ?? undefined);

    publishFakeItem(
      { dataDir: dir, externalId: 'saltwater-kings', title: 'Offline Tide' },
      Date.now(),
    );
    const file = join(dir, 'offline-discord.json');
    const messages = await waitFor(() =>
      existsSync(file)
        ? (JSON.parse(readFileSync(file, 'utf8')) as OfflineMessage[])
        : undefined,
    );
    expect(messages).toHaveLength(1);
    expect(messages[0]?.content).toBe(
      'Saltwater Kings S2 E8 is out now: Offline Tide',
    );
  });
});
