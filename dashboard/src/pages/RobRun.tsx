import { useState } from 'react';
import type { RobRunPage, RobRunProfile } from '../../../src/web/api-types.js';
import { api, messageOf } from '../api.js';
import {
  Badge,
  ErrorNote,
  Field,
  Loading,
  Page,
  Section,
  useLoad,
  useNotice,
  useTime,
} from '../components/ui.js';
import { useSession } from '../session.js';

// Rob Run (PLAN-ROBRUN.md section 6): the owner's own alerts, where Rob Run
// posts, the servers people follow with the time they have left, and the
// newest openings. Everyone else changes their own alerts with /robrun alerts.

type Toggle = 'open' | 'soon' | 'wiped' | 'maintenance' | 'dm';

const TOGGLES: { key: Toggle; label: string }[] = [
  { key: 'open', label: 'Fresh server open' },
  { key: 'soon', label: 'Opening soon (15 minutes before the daily server)' },
  { key: 'wiped', label: 'My server wiped' },
  { key: 'maintenance', label: 'Maintenance' },
  { key: 'dm', label: 'Send mine by DM instead of a ping' },
];

export function RobRun() {
  const { data, error, reload, set } = useLoad(
    () => api.get<RobRunPage>('/api/robrun'),
    [],
  );
  if (error) return <ErrorNote error={error} retry={() => void reload()} />;
  if (!data) return <Loading />;
  return (
    <Loaded key={JSON.stringify(data.profile)} data={data} onSaved={set} />
  );
}

function Loaded({
  data,
  onSaved,
}: {
  data: RobRunPage;
  onSaved: (page: RobRunPage) => void;
}) {
  const { session } = useSession();
  const time = useTime();
  const [draft, setDraft] = useState(data.profile);
  const [problem, setProblem] = useState<string>();
  const [notice, notify] = useNotice();
  const now = session.now;

  const save = async (profile: RobRunProfile) => {
    try {
      onSaved(await api.put<RobRunPage>('/api/robrun/profile', profile));
      setProblem(undefined);
      notify('Your Rob Run alerts are saved.');
    } catch (failure) {
      setProblem(messageOf(failure));
      notify(`Not saved. ${messageOf(failure)}`, 'bad');
    }
  };
  const moveTo = async (channelId: string | null) => {
    try {
      onSaved(await api.put<RobRunPage>('/api/robrun/channel', { channelId }));
      notify('Rob Run alerts post there from now on.');
    } catch (failure) {
      notify(messageOf(failure), 'bad');
    }
  };
  const stop = async (followId: number, title: string) => {
    try {
      onSaved(await api.delete<RobRunPage>(`/api/robrun/servers/${followId}`));
      notify(`You no longer follow ${title}.`);
    } catch (failure) {
      notify(messageOf(failure), 'bad');
    }
  };
  const toggle = <K extends 'types' | 'regions'>(key: K, id: string) =>
    setDraft({
      ...draft,
      [key]: draft[key].includes(id)
        ? draft[key].filter((each) => each !== id)
        : [...draft[key], id],
    });
  const toggleReminder = (minutes: number) =>
    setDraft({
      ...draft,
      reminders: draft.reminders.includes(minutes)
        ? draft.reminders.filter((each) => each !== minutes)
        : [...draft.reminders, minutes].sort((a, b) => b - a),
    });
  const credit = (
    <a href={data.metaforge.link} target="_blank" rel="noreferrer">
      Data: {data.metaforge.name}
    </a>
  );

  return (
    <Page
      title="Rob Run"
      intro={
        <>
          New servers, reminders before your server wipes, and maintenance.
          Others choose their own alerts with /robrun alerts. {credit}
        </>
      }
    >
      <div className="sticky-notice">{notice}</div>
      <div className="settings">
        <Section
          title="Your alerts"
          aside={
            <button
              type="button"
              className="primary"
              onClick={() => void save(draft)}
            >
              Save
            </button>
          }
        >
          <label className="check-row">
            <input
              type="checkbox"
              checked={draft.on}
              onChange={() => setDraft({ ...draft, on: !draft.on })}
            />
            <strong>Rob Run alerts on</strong>
          </label>
          {problem && (
            <p className="problem" role="alert">
              {problem}
            </p>
          )}
          <div className="grid-2">
            <fieldset className="checks">
              <legend>Alerts</legend>
              {TOGGLES.map((each) => (
                <label key={each.key} className="check-row">
                  <input
                    type="checkbox"
                    checked={draft[each.key]}
                    onChange={() =>
                      setDraft({ ...draft, [each.key]: !draft[each.key] })
                    }
                  />
                  {each.label}
                </label>
              ))}
            </fieldset>
            <fieldset className="checks">
              <legend>Reminders before my server wipes</legend>
              {data.reminders.map((each) => (
                <label key={each.minutes} className="check-row">
                  <input
                    type="checkbox"
                    checked={draft.reminders.includes(each.minutes)}
                    onChange={() => toggleReminder(each.minutes)}
                  />
                  {each.label}
                </label>
              ))}
            </fieldset>
            <fieldset className="checks">
              <legend>Server types</legend>
              {data.types.map((type) => (
                <label key={type.id} className="check-row">
                  <input
                    type="checkbox"
                    checked={draft.types.includes(type.id)}
                    onChange={() => toggle('types', type.id)}
                  />
                  {type.name}
                </label>
              ))}
            </fieldset>
            <fieldset className="checks">
              <legend>Regions</legend>
              {data.regions.map((region) => (
                <label key={region.id} className="check-row">
                  <input
                    type="checkbox"
                    checked={draft.regions.includes(region.id)}
                    onChange={() => toggle('regions', region.id)}
                  />
                  {region.name}
                </label>
              ))}
            </fieldset>
            <Field
              label="Which openings"
              hint="The daily server opens at 01:00 UTC in the US and 17:00 UTC in Europe."
            >
              {({ id, describedBy }) => (
                <select
                  id={id}
                  aria-describedby={describedBy}
                  value={draft.every ? 'every' : 'daily'}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      every: event.target.value === 'every',
                    })
                  }
                >
                  <option value="daily">The daily server only</option>
                  <option value="every">Every new server</option>
                </select>
              )}
            </Field>
            <Field
              label="Limit"
              hint="With every new server. The daily server always alerts."
            >
              {({ id, describedBy }) => (
                <select
                  id={id}
                  aria-describedby={describedBy}
                  value={draft.limitMinutes}
                  disabled={!draft.every}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      limitMinutes: Number(event.target.value),
                    })
                  }
                >
                  {data.limits.map((each) => (
                    <option key={each.minutes} value={each.minutes}>
                      {each.label}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          </div>
        </Section>

        <Section title="Where Rob Run posts">
          <Field
            label="Channel"
            hint={
              data.channelIsGames
                ? 'The Games channel, until you pick one.'
                : 'Picked for Rob Run.'
            }
          >
            {({ id, describedBy }) => (
              <select
                id={id}
                aria-describedby={describedBy}
                value={data.channelIsGames ? '' : (data.channel?.id ?? '')}
                onChange={(event) => void moveTo(event.target.value || null)}
              >
                <option value="">The Games channel</option>
                {session.channels.map((channel) => (
                  <option key={channel.id} value={channel.id}>
                    #{channel.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <p className="muted">
            {data.channel
              ? `Posting in #${data.channel.name}. `
              : 'No channel yet. '}
            {data.peopleOn === 1
              ? '1 person has Rob Run alerts on.'
              : `${data.peopleOn} people have Rob Run alerts on.`}
          </p>
          {data.maintenance?.active && (
            <p>
              <Badge tone="warn">Maintenance</Badge>{' '}
              {data.maintenance.since
                ? `since ${time.when(data.maintenance.since)}`
                : 'now'}
            </p>
          )}
        </Section>

        <Section title="Followed servers">
          {data.servers.length === 0 ? (
            <p className="empty">
              Nobody follows a server yet. In Discord, press “This is my server”
              on an alert, or use /robrun server.
            </p>
          ) : (
            <ul className="rows">
              {data.servers.map((server) => (
                <li key={server.followId} className="row">
                  <span className="row-main">
                    <strong>{server.title}</strong>
                    <span className="muted">
                      {server.type} · wipes {time.when(server.wipeAt)} ·{' '}
                      {server.wipeAt > now ? `${server.left} left` : 'wiping'} ·{' '}
                      {server.people.join(', ')}
                    </span>
                  </span>
                  {server.mine && (
                    <span className="actions">
                      <button
                        type="button"
                        onClick={() => void stop(server.followId, server.title)}
                      >
                        Stop following
                      </button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section title="Newest openings" aside={credit}>
          {data.openings.length === 0 ? (
            <p className="empty">
              Nothing saved yet: Rob Run checks only the regions and types
              someone has switched on.
            </p>
          ) : (
            data.openings.map((group) => (
              <div key={group.label} className="robrun-group">
                <h3>
                  {group.label}{' '}
                  {group.unavailable && (
                    <Badge tone="warn">MetaForge has no data</Badge>
                  )}
                </h3>
                <p className="muted">
                  {group.nextScheduledAt && group.nextScheduledAt > now
                    ? `Next daily server ${time.when(group.nextScheduledAt)}. `
                    : ''}
                  Checked {time.when(group.at)}.
                </p>
                <ul className="rows">
                  {group.newest.map((server) => (
                    <li
                      key={`${server.label}-${server.startTs}`}
                      className="row"
                    >
                      <span className="row-main">
                        <strong>
                          {server.label} {server.name}
                        </strong>
                        <span className="muted">
                          Opened {time.when(server.startTs)}
                          {server.daily ? ' · daily server' : ''}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ))
          )}
        </Section>
      </div>
    </Page>
  );
}
