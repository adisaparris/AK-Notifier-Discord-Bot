// Docker health check: healthy if the bot wrote its heartbeat in the last minute.
import { DatabaseSync } from 'node:sqlite';
import { HEARTBEAT_KEY } from './heartbeat.js';

const path = `${process.env.DATA_DIR ?? './data'}/ak-notifier.db`;
try {
  const db = new DatabaseSync(path, { readOnly: true, timeout: 2000 });
  const row = db
    .prepare('SELECT value FROM settings WHERE key = ?')
    .get(HEARTBEAT_KEY);
  db.close();
  const age = Date.now() - Number(row?.value ?? 0);
  if (age > 60_000) {
    console.error(`No heartbeat for ${Math.round(age / 1000)} s`);
    process.exit(1);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
