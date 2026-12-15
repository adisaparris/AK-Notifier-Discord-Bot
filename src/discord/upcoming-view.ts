import { ContainerBuilder, TextDisplayBuilder } from 'discord.js';
import { plainText, truncate } from '../core/alert.js';
import { DAY } from '../core/clock.js';
import { localDate } from '../core/release.js';
import { UPCOMING_DAYS, type UpcomingLine } from '../core/upcoming.js';
import { AMBER, t } from './views.js';

// /upcoming: what posts in the next 7 days, a day at a time. Days follow the
// server's time zone; Discord shows each time in the reader's own.

/** Discord's limit on the text in one message's components, with room to spare. */
const TEXT_BUDGET = 3700;
const MAX_LINES = 60;

const text = (content: string) => new TextDisplayBuilder().setContent(content);

export function upcomingView(
  lines: readonly UpcomingLine[],
  now: number,
  timeZone: string,
): ContainerBuilder {
  const container = new ContainerBuilder().setAccentColor(AMBER);
  const header =
    `## Coming up\nThe next ${UPCOMING_DAYS} days of what this server follows.` +
    `\n-# Days are in ${plainText(timeZone)} time; times show in yours.`;
  if (lines.length === 0) {
    container.addTextDisplayComponents(
      text(
        `${header}\n\nNothing in the next ${UPCOMING_DAYS} days. TV shows, anime and movies list their releases here once they’re followed, and YouTube and Twitch their scheduled streams.`,
      ),
    );
    return container;
  }

  const today = localDate(now, timeZone);
  const tomorrow = localDate(now + DAY, timeZone);
  const dayName = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });

  container.addTextDisplayComponents(text(header));
  let used = header.length;
  let shown = 0;
  let day: { date: string; rows: string[] } | undefined;
  const flush = () => {
    if (day && day.rows.length > 0)
      container.addTextDisplayComponents(text(day.rows.join('\n')));
  };
  for (const line of lines) {
    const date = localDate(line.at, timeZone);
    const row = lineText(line);
    const heading =
      day?.date === date
        ? ''
        : `### ${date === today ? 'Today, ' : date === tomorrow ? 'Tomorrow, ' : ''}${dayName.format(line.at)}\n`;
    if (
      shown >= MAX_LINES ||
      used + heading.length + row.length + 1 > TEXT_BUDGET
    )
      break;
    if (heading) {
      flush();
      day = { date, rows: [heading.trimEnd()] };
    }
    day?.rows.push(row);
    used += heading.length + row.length + 1;
    shown++;
  }
  flush();
  const left = lines.length - shown;
  if (left > 0)
    container.addTextDisplayComponents(
      text(`-# And ${left} more that don’t fit here.`),
    );
  return container;
}

/** "8:00 PM · **Saltwater Kings** · S2 E15: The Kings' Crossing · #tv" */
function lineText(line: UpcomingLine): string {
  const channels = line.channelIds
    .slice(0, 3)
    .map((id) => `<#${id}>`)
    .join(' ');
  const more =
    line.channelIds.length > 3 ? ` +${line.channelIds.length - 3}` : '';
  return (
    `${t(line.at, 't')} · **${plainText(truncate(line.name, 80))}** · ` +
    `${plainText(truncate(line.text, 120))} · ${channels}${more}`
  );
}
