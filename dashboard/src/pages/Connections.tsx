import type {
  Connections as ConnectionsData,
  ServiceStatus,
} from '../../../src/web/api-types.js';
import { api } from '../api.js';
import {
  Badge,
  ErrorNote,
  Loading,
  Page,
  Section,
  useLoad,
  useTime,
} from '../components/ui.js';
import { useSession } from '../session.js';

// Each service's state, today's requests against any daily allowance, and
// how long the Spotify login has left (PLAN.md section 8).

const TONES: Record<ServiceStatus['state'], 'ok' | 'warn' | 'bad' | 'quiet'> = {
  ok: 'ok',
  failing: 'warn',
  down: 'bad',
  off: 'quiet',
};
const STATE_LABELS: Record<ServiceStatus['state'], string> = {
  ok: 'Working',
  failing: 'Failing',
  down: 'Down',
  off: 'Off',
};
const DAY = 24 * 60 * 60 * 1000;

export function Connections() {
  const { data, error, reload } = useLoad(
    () => api.get<ConnectionsData>('/api/connections'),
    [],
  );
  const time = useTime();
  const { session } = useSession();
  if (error) return <ErrorNote error={error} retry={() => void reload()} />;
  if (!data) return <Loading />;
  const sent = data.deliveriesToday;

  return (
    <Page
      title="Connections"
      intro="How each service is answering, and what today has used."
      actions={
        <button type="button" onClick={() => void reload()}>
          Refresh
        </button>
      }
    >
      <div className="home-grid">
        <Section title="Services">
          <ul className="services">
            {data.services.map((service) => (
              <li key={service.id}>
                <div className="service-head">
                  <strong>{service.label}</strong>
                  <Badge tone={TONES[service.state]}>
                    {STATE_LABELS[service.state]}
                  </Badge>
                </div>
                <p className="muted">
                  {service.detail}
                  {service.sources > 0 &&
                    ` · ${service.sources} ${service.sources === 1 ? 'source' : 'sources'}`}
                </p>
              </li>
            ))}
          </ul>
        </Section>

        <Section title="Spotify login">
          <Spotify spotify={data.spotify} now={session.now} when={time.when} />
        </Section>

        <Section title="Used today">
          {data.usage.length === 0 ? (
            <p className="empty">No requests yet today (UTC).</p>
          ) : (
            <ul className="usage">
              {data.usage.map((use) => (
                <li key={use.service}>
                  <div className="service-head">
                    <span>{use.service}</span>
                    <span>
                      {use.used.toLocaleString('en-US')}
                      {use.limit !== null &&
                        ` of ${use.limit.toLocaleString('en-US')}`}{' '}
                      {use.unit}
                    </span>
                  </div>
                  {use.limit !== null && (
                    <meter
                      min={0}
                      max={use.limit}
                      low={use.limit * 0.7}
                      high={use.limit * 0.9}
                      optimum={0}
                      value={Math.min(use.used, use.limit)}
                      aria-label={`${use.service}: ${use.used} of ${use.limit} ${use.unit}`}
                    />
                  )}
                </li>
              ))}
            </ul>
          )}
          <p className="hint">
            Counted from midnight UTC, as the services count.
          </p>
        </Section>

        <Section title="Alerts today">
          <dl className="stats">
            <div>
              <dt>Sent</dt>
              <dd>{sent.sent ?? 0}</dd>
            </div>
            <div>
              <dt>Waiting</dt>
              <dd>{(sent.pending ?? 0) + (sent.sending ?? 0)}</dd>
            </div>
            <div>
              <dt>Not sent</dt>
              <dd>{sent.skipped ?? 0}</dd>
            </div>
            <div>
              <dt>Failed</dt>
              <dd>{sent.failed ?? 0}</dd>
            </div>
          </dl>
          <p className="hint">Running since {time.when(data.startedAt)}.</p>
        </Section>

        {data.metaforge && (
          <Section title="MetaForge">
            <MetaForge metaforge={data.metaforge} when={time.when} />
          </Section>
        )}
      </div>
    </Page>
  );
}

function Spotify({
  spotify,
  now,
  when,
}: {
  spotify: ConnectionsData['spotify'];
  now: number;
  when: (time: number) => string;
}) {
  if (!spotify.configured)
    return (
      <p className="empty">
        Not set up. Podcasts need SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET in
        .env (docs/SETUP.md).
      </p>
    );
  if (!spotify.connected || spotify.reconnectBy === null)
    return (
      <>
        <p>
          <Badge tone="bad">Not connected</Badge> Podcasts are paused until you
          log in.
        </p>
        <a className="button primary" href={spotify.connectUrl}>
          Connect Spotify
        </a>
      </>
    );
  const days = Math.max(0, Math.ceil((spotify.reconnectBy - now) / DAY));
  return (
    <>
      <p>
        <Badge tone={days <= 7 ? 'warn' : 'ok'}>Connected</Badge>{' '}
        {spotify.account}
      </p>
      <p>
        Reconnect within{' '}
        <strong>
          {days} {days === 1 ? 'day' : 'days'}
        </strong>{' '}
        (by {when(spotify.reconnectBy)}). The bot reminds you a week before.
      </p>
      <a className="button" href={spotify.connectUrl}>
        Reconnect now
      </a>
    </>
  );
}

function MetaForge({
  metaforge,
  when,
}: {
  metaforge: NonNullable<ConnectionsData['metaforge']>;
  when: (time: number) => string;
}) {
  return (
    <>
      <p>
        Rob Run’s server lists.{' '}
        <a href={metaforge.link} target="_blank" rel="noreferrer">
          Data: {metaforge.name}
        </a>
      </p>
      <dl className="facts">
        <div>
          <dt>Last answer</dt>
          <dd>
            {metaforge.lastSuccessAt
              ? when(metaforge.lastSuccessAt)
              : 'None yet'}
          </dd>
        </div>
        <div>
          <dt>Requests today</dt>
          <dd>{metaforge.requestsToday.toLocaleString('en-US')}</dd>
        </div>
        <div>
          <dt>Limit</dt>
          <dd>At most {metaforge.perMinute} a minute</dd>
        </div>
        <div>
          <dt>Key</dt>
          <dd>{metaforge.keySet ? 'Set' : 'Not set (optional)'}</dd>
        </div>
      </dl>
      {metaforge.waitingUntil && (
        <p>
          <Badge tone="warn">Slowed down</Badge> MetaForge asked us to wait
          until {when(metaforge.waitingUntil)}.
        </p>
      )}
    </>
  );
}
