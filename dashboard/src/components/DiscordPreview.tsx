import type { ReactNode } from 'react';
import type { MessagePreview } from '../../../src/web/api-types.js';
import { useSession } from '../session.js';

// The alert as Discord shows it: the text line, the card under it, and the
// buttons. The card is the file the bot attaches, drawn by the same code.

const MENTION = /(<@\d+>|<#\d+>|<t:\d+:\w>)/g;

export function DiscordPreview({
  preview,
  names = new Map(),
  busy,
}: {
  preview: MessagePreview;
  names?: ReadonlyMap<string, string>;
  busy?: boolean;
}) {
  const { session } = useSession();
  const channels = new Map(
    session.channels.map((channel) => [channel.id, channel.name]),
  );
  const parts: ReactNode[] = preview.content
    .split(MENTION)
    .map((part, index) => {
      const user = /^<@(\d+)>$/.exec(part);
      if (user?.[1])
        return (
          <span key={index} className="mention">
            @{names.get(user[1]) ?? 'someone'}
          </span>
        );
      const channel = /^<#(\d+)>$/.exec(part);
      if (channel?.[1])
        return (
          <span key={index} className="mention">
            #{channels.get(channel[1]) ?? 'channel'}
          </span>
        );
      const time = /^<t:(\d+):\w>$/.exec(part);
      if (time?.[1])
        return (
          <span key={index} className="timestamp">
            {new Intl.DateTimeFormat('en-US', { timeStyle: 'short' }).format(
              Number(time[1]) * 1000,
            )}
          </span>
        );
      return part;
    });
  return (
    <figure className="discord" aria-busy={busy}>
      <img
        className="discord-avatar"
        src="/favicon.svg"
        alt=""
        width="40"
        height="40"
      />
      <div className="discord-body">
        <p className="discord-author">
          AK Notifier <span className="discord-app">APP</span>
        </p>
        <p className="discord-content">{parts}</p>
        {preview.card && (
          <img
            className="discord-card"
            src={preview.card.url}
            alt={preview.card.alt}
            width={preview.card.width}
            height={preview.card.height}
            style={{
              maxWidth: preview.card.width === 480 ? '240px' : undefined,
            }}
          />
        )}
        {(preview.linkButton || preview.actions.length > 0) && (
          <div className="discord-buttons" aria-label="Buttons under the alert">
            {preview.linkButton && (
              <span className="discord-button link">
                {preview.linkButton.label} <span aria-hidden="true">↗</span>
              </span>
            )}
            {preview.actions.map((label) => (
              <span key={label} className="discord-button">
                {label}
              </span>
            ))}
          </div>
        )}
      </div>
      <figcaption className="sr-only">
        How the alert looks in Discord
      </figcaption>
    </figure>
  );
}
