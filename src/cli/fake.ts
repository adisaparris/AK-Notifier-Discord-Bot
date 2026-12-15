import { parseArgs } from 'node:util';
import { loadConfig } from '../core/config.js';
import { addFollow } from '../core/rules.js';
import { FAILURES_BEFORE_UNHEALTHY } from '../core/scheduler.js';
import { openDatabase } from '../db/database.js';
import { Store } from '../db/store.js';
import {
  DEFAULT_FIXTURES_DIR,
  listFixtures,
  publishFakeItem,
  setFakeFailures,
} from '../providers/fake/index.js';

// The test source, driven by hand. On the server: scripts/fake.sh <command>.
// It talks to the running bot only through the database and the fake source's
// state file, so it never needs a key.

const USAGE = `Usage: scripts/fake.sh <command>

  follow <channel-id> [--ping-me]   Follow the test show in a channel
  publish [--title "text"]          Release the next episode
          [--crash-after-send]      ...and stop the bot right after Discord accepts it
  fail [count]                      Make the next checks fail (default 5)
  unfollow <channel-id>             Stop following in that channel
  show                              Follows, and the last 10 deliveries

Get a channel ID in Discord with Developer Mode on: right-click the channel, Copy Channel ID.`;

export function runFakeCli(
  argv: string[],
  env: Record<string, string | undefined>,
  write: (line: string) => void,
  now = Date.now(),
): number {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      title: { type: 'string' },
      'crash-after-send': { type: 'boolean', default: false },
      'ping-me': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  const [command, argument] = positionals;
  if (!command || values.help) {
    write(USAGE);
    return command || values.help ? 0 : 2;
  }

  // Discord keys are not needed here, only the data folder and the owner's ID.
  const config = loadConfig({ ...env, DISCORD_MODE: 'offline' });
  const show = listFixtures(DEFAULT_FIXTURES_DIR)[0];
  if (!show) throw new Error('No test show found in fixtures/fake/.');

  if (command === 'publish') {
    const item = publishFakeItem(
      {
        dataDir: config.dataDir,
        externalId: show.externalId,
        ...(values.title === undefined ? {} : { title: values.title }),
        crashAfterSend: values['crash-after-send'],
      },
      now,
    );
    write(
      `Released ${show.title} S${item.season} E${item.episode}: ${item.title}`,
    );
    write('The bot picks it up within about 10 seconds.');
    if (item.crashAfterSend) {
      write(
        'It will stop right after Discord accepts the alert, before saving that. ' +
          'Docker restarts it, and the channel should still get exactly one message.',
      );
    }
    return 0;
  }

  if (command === 'fail') {
    const count = argument === undefined ? 5 : Number(argument);
    if (!Number.isInteger(count) || count < 0) {
      write('The count must be a whole number, such as 5.');
      return 2;
    }
    setFakeFailures(config.dataDir, show.externalId, count);
    write(
      `The next ${count} checks of ${show.title} will fail. After ${FAILURES_BEFORE_UNHEALTHY} in a row, the owner gets one DM, and another when it works again.`,
    );
    return 0;
  }

  const store = new Store(openDatabase(config.databasePath));
  try {
    if (command === 'follow' || command === 'unfollow') {
      if (!argument || !/^\d{17,20}$/.test(argument)) {
        write(
          'Give the channel ID: 17 to 20 digits. In Discord, right-click the channel and Copy Channel ID.',
        );
        return 2;
      }
      const source = store.upsertSource(
        {
          provider: 'fake',
          externalId: show.externalId,
          title: show.title,
          link: show.link,
        },
        now,
      );
      if (command === 'unfollow') {
        const removed = store.deleteFollow(source.id, argument);
        write(
          removed
            ? `Stopped following ${show.title} in channel ${argument}.`
            : `${show.title} was not followed in channel ${argument}.`,
        );
        return 0;
      }
      const { followId, created } = addFollow(
        store,
        { sourceId: source.id, channelId: argument, createdBy: config.ownerId },
        now,
      );
      if (values['ping-me']) {
        store.upsertSubscriber(followId, config.ownerId, 'ping', now);
      }
      write(
        created
          ? `Following ${show.title} in channel ${argument}.`
          : `${show.title} was already followed in channel ${argument}.`,
      );
      write(
        `It already has ${show.items.length} episodes. The next check records them as already out and posts nothing.`,
      );
      if (values['ping-me']) write('Alerts will ping you.');
      return 0;
    }

    if (command === 'show') {
      const follows = store.listFollows();
      write(follows.length === 0 ? 'No follows.' : 'Follows:');
      for (const follow of follows) {
        const pings = store
          .subscribers(follow.followId)
          .filter((subscriber) => subscriber.mode === 'ping').length;
        write(
          `  #${follow.followId} ${follow.sourceTitle} in channel ${follow.channelId}, ${pings} to ping`,
        );
      }
      const deliveries = store.recentDeliveries(10);
      write(
        deliveries.length === 0 ? 'No deliveries yet.' : 'Last deliveries:',
      );
      for (const delivery of deliveries) {
        const when = new Date(delivery.sentAt ?? delivery.createdAt)
          .toISOString()
          .replace('T', ' ')
          .slice(0, 19);
        const error = delivery.lastError ? ` (${delivery.lastError})` : '';
        write(
          `  ${when} UTC  ${delivery.kind} to ${delivery.destination}: ${delivery.status}, ${delivery.attempts} attempt(s)${error}`,
        );
      }
      return 0;
    }
  } finally {
    store.db.close();
  }

  write(`Unknown command: ${command}\n\n${USAGE}`);
  return 2;
}

if (import.meta.main) {
  try {
    process.exitCode = runFakeCli(process.argv.slice(2), process.env, (line) =>
      process.stdout.write(`${line}\n`),
    );
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
