import { ContainerBuilder, SeparatorSpacingSize } from 'discord.js';
import type { StatusReport } from '../core/status.js';
import { plainText } from '../core/alert.js';

// /status uses Components V2: it is a private menu-style view, so the lack of
// a push preview doesn't matter (PLAN.md section 3).

const AMBER = 0xffb65c; // the dot in the profile picture
const MAX_SOURCES_LISTED = 15;

const t = (time: number, style: 'R' | 'f' = 'R'): string =>
  `<t:${Math.floor(time / 1000)}:${style}>`;

export function statusView(
  report: StatusReport,
  labels: ReadonlyMap<string, string>,
): ContainerBuilder {
  const container = new ContainerBuilder().setAccentColor(AMBER);
  const text = (content: string) =>
    container.addTextDisplayComponents((display) =>
      display.setContent(content),
    );
  const separator = () =>
    container.addSeparatorComponents((line) =>
      line.setSpacing(SeparatorSpacingSize.Small),
    );

  text(
    `## AK Notifier\nRunning since ${t(report.startedAt)} · version ${report.version}`,
  );
  separator();
  if (report.services.length > 0) {
    text(
      `### Services\n${report.services
        .map((service) => {
          const name = labels.get(service.provider) ?? service.provider;
          const state =
            service.downSince === undefined
              ? `🟡 **${name}**: ${service.failures} failed checks in a row`
              : `🔴 **${name}**: down since ${t(service.downSince)}`;
          return service.lastError
            ? `${state}\n-# ${plainText(service.lastError)}`
            : state;
        })
        .join('\n')}`,
    );
    separator();
  }
  text(`### Sources\n${sourceLines(report, labels)}`);
  separator();

  const d = report.deliveriesToday;
  const waiting = d.pending + d.sending;
  text(
    `### Today\nSent ${d.sent} · Waiting ${waiting} · Failed ${d.failed}` +
      (d.skipped ? ` · Skipped ${d.skipped}` : ''),
  );

  const usage = Object.entries(report.apiUsageToday);
  text(
    `### Quota used today\n${
      usage.length
        ? usage
            .map(
              ([service, count]) =>
                `${labels.get(service) ?? service}: ${count} calls`,
            )
            .join('\n')
        : 'No calls to any service yet today.'
    }`,
  );

  text(
    `### Spotify\n${
      report.spotifyReconnectBy === null
        ? 'Not connected.'
        : `Reconnect by ${t(report.spotifyReconnectBy, 'f')} (${t(report.spotifyReconnectBy)}).`
    }`,
  );
  return container;
}

function sourceLines(
  report: StatusReport,
  labels: ReadonlyMap<string, string>,
): string {
  if (report.sources.length === 0) return 'Nothing is followed yet.';
  const failing = report.sources.filter(
    (source) => !source.healthy || source.failuresInARow > 0,
  );
  const lines = [
    ...failing,
    ...report.sources.filter((source) => !failing.includes(source)),
  ]
    .slice(0, MAX_SOURCES_LISTED)
    .map((source) => {
      const name = `**${plainText(source.title)}** (${labels.get(source.provider) ?? source.provider})`;
      if (!source.healthy || source.failuresInARow > 0) {
        const icon = source.healthy ? '🟡' : '🔴';
        const last = source.lastSuccessAt
          ? `, last worked ${t(source.lastSuccessAt)}`
          : '';
        return `${icon} ${name}: ${source.failuresInARow} failed checks in a row${last}\n-# ${plainText(source.lastError ?? '')}`;
      }
      const checked = source.lastSuccessAt
        ? `checked ${t(source.lastSuccessAt)}`
        : 'first check pending';
      return `🟢 ${name}: ${checked}`;
    });
  const more = report.sources.length - MAX_SOURCES_LISTED;
  if (more > 0) lines.push(`and ${more} more`);
  return lines.join('\n');
}
