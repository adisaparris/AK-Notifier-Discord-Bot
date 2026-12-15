import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase, schemaVersion } from '../src/db/database.js';
import { MIGRATIONS } from '../src/db/migrations.js';
import { Store } from '../src/db/store.js';

const NOW = Date.parse('2026-12-15T12:00:00Z');
let dir = '';
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = '';
});

describe('database', () => {
  it('creates the schema once and reopens cleanly', () => {
    dir = mkdtempSync(join(tmpdir(), 'ak-db-'));
    const path = join(dir, 'ak-notifier.db');
    const first = openDatabase(path);
    expect(schemaVersion(first)).toBe(MIGRATIONS.length);
    new Store(first).upsertSource(
      { provider: 'fake', externalId: 'a', title: 'A' },
      NOW,
    );
    first.close();

    const second = openDatabase(path);
    expect(schemaVersion(second)).toBe(MIGRATIONS.length);
    expect(new Store(second).followedSources()).toEqual([]);
    second.close();
  });

  it('keeps one source per provider and ID, and one event per item', () => {
    const store = new Store(openDatabase(':memory:'));
    const a = store.upsertSource(
      { provider: 'fake', externalId: 'a', title: 'A' },
      NOW,
    );
    const again = store.upsertSource(
      { provider: 'fake', externalId: 'a', title: 'A, renamed' },
      NOW,
    );
    expect(again.id).toBe(a.id);
    expect(again.title).toBe('A, renamed');

    const event = {
      sourceId: a.id,
      kind: 'episode',
      externalId: 'e1',
      title: 'E1',
      publishedAt: NOW,
      baseline: false,
    };
    expect(store.insertEvent(event, NOW)).toBeDefined();
    expect(store.insertEvent(event, NOW)).toBeUndefined();
  });

  it('keeps one delivery per event and destination', () => {
    const store = new Store(openDatabase(':memory:'));
    const source = store.upsertSource(
      { provider: 'fake', externalId: 'a', title: 'A' },
      NOW,
    );
    const follow = store.upsertFollow(
      { sourceId: source.id, channelId: '300000000000000001', createdBy: 'x' },
      NOW,
    );
    const event = store.insertEvent(
      {
        sourceId: source.id,
        kind: 'episode',
        externalId: 'e1',
        title: 'E1',
        publishedAt: NOW,
        baseline: false,
      },
      NOW,
    );
    const delivery = {
      eventId: event?.id ?? 0,
      followId: follow.id,
      destination: 'channel:300000000000000001' as const,
      dueAt: NOW,
      nonce: 'n1',
    };
    expect(store.insertAlertDelivery(delivery, NOW)).toBe(true);
    expect(store.insertAlertDelivery({ ...delivery, nonce: 'n2' }, NOW)).toBe(
      false,
    );
  });

  it('sends each notice key once', () => {
    const store = new Store(openDatabase(':memory:'));
    const notice = {
      key: 'k',
      destination: 'dm:200000000000000001' as const,
      text: 'hi',
      nonce: 'n',
    };
    expect(store.insertNotice(notice, NOW)).toBe(true);
    expect(store.insertNotice(notice, NOW)).toBe(false);
  });
});
