import { useMemo, useState } from 'react';
import type {
  BulkChange,
  FollowListItem,
  SavedPodcast,
} from '../../../src/web/api-types.js';
import { api, messageOf } from '../api.js';
import {
  Badge,
  categoryName,
  ErrorNote,
  Field,
  Loading,
  Page,
  Section,
  useLoad,
  useNotice,
  useTime,
} from '../components/ui.js';
import { Link } from '../router.js';
import { useSession } from '../session.js';

const MODE: Record<string, string> = {
  daily: 'Daily digest',
  weekly: 'Weekly digest',
};

export function Follows() {
  const { session } = useSession();
  const follows = useLoad(() => api.get<FollowListItem[]>('/api/follows'), []);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const [person, setPerson] = useState('');
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [importing, setImporting] = useState(false);
  const [notice, notify] = useNotice();
  const time = useTime();

  const all = follows.data ?? [];
  const people = useMemo(() => {
    const found = new Map<string, string>();
    for (const follow of all)
      for (const each of follow.people) found.set(each.id, each.name);
    return [...found].sort((a, b) => a[1].localeCompare(b[1]));
  }, [all]);
  const shown = all.filter(
    (follow) =>
      (!query ||
        `${follow.title} ${follow.providerLabel} ${follow.channel.name}`
          .toLowerCase()
          .includes(query.toLowerCase())) &&
      (!category || follow.category === category) &&
      (!person || follow.people.some((each) => each.id === person)),
  );

  const toggle = (id: number) => {
    const next = new Set(picked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setPicked(next);
  };
  const allShown =
    shown.length > 0 && shown.every((follow) => picked.has(follow.id));

  const bulk = async (action: BulkChange['action'], value?: string | null) => {
    try {
      const answer = await api.post<{
        changed: number;
        problems: string[];
        follows: FollowListItem[];
      }>('/api/follows/bulk', { ids: [...picked], action, value });
      follows.set(answer.follows);
      if (action === 'remove') setPicked(new Set());
      notify(
        answer.problems.length > 0
          ? `Changed ${answer.changed}. ${answer.problems.join(' ')}`
          : `Changed ${answer.changed} ${answer.changed === 1 ? 'follow' : 'follows'}.`,
        answer.problems.length > 0 ? 'bad' : 'ok',
      );
    } catch (error) {
      notify(messageOf(error), 'bad');
    }
  };

  return (
    <Page
      title="Follows"
      intro="Everything followed in the server. Pick some to change them together."
      actions={
        session.providers.some((provider) => provider.id === 'spotify') && (
          <button
            type="button"
            onClick={() => setImporting(!importing)}
            aria-expanded={importing}
          >
            Import podcasts
          </button>
        )
      }
    >
      {importing && (
        <PodcastImport
          onDone={(next, added) => {
            follows.set(next);
            setImporting(false);
            notify(
              `Followed ${added} ${added === 1 ? 'podcast' : 'podcasts'}.`,
            );
          }}
        />
      )}
      <div className="filters" role="search">
        <Field label="Search">
          {({ id }) => (
            <input
              id={id}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Name, source or channel"
            />
          )}
        </Field>
        <Field label="Kind">
          {({ id }) => (
            <select
              id={id}
              value={category}
              onChange={(event) => setCategory(event.target.value)}
            >
              <option value="">All kinds</option>
              {session.categories.map((each) => (
                <option key={each.id} value={each.id}>
                  {each.name}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Person">
          {({ id }) => (
            <select
              id={id}
              value={person}
              onChange={(event) => setPerson(event.target.value)}
            >
              <option value="">Everyone</option>
              {people.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>

      {picked.size > 0 && (
        <BulkBar
          count={picked.size}
          onApply={bulk}
          onClear={() => setPicked(new Set())}
        />
      )}
      {notice}

      {follows.error ? (
        <ErrorNote error={follows.error} retry={() => void follows.reload()} />
      ) : !follows.data ? (
        <Loading />
      ) : shown.length === 0 ? (
        <p className="empty">
          {all.length === 0
            ? 'Nothing is followed yet. Use /follow in Discord.'
            : 'Nothing matches. Try another search.'}
        </p>
      ) : (
        <div className="table-wrap">
          <table className="follows">
            <caption className="sr-only">Follows, {shown.length} shown</caption>
            <thead>
              <tr>
                <th scope="col" className="check">
                  <input
                    type="checkbox"
                    aria-label="Pick every follow shown"
                    checked={allShown}
                    onChange={() =>
                      setPicked(
                        allShown
                          ? new Set(
                              [...picked].filter(
                                (id) =>
                                  !shown.some((follow) => follow.id === id),
                              ),
                            )
                          : new Set([
                              ...picked,
                              ...shown.map((follow) => follow.id),
                            ]),
                      )
                    }
                  />
                </th>
                <th scope="col">Follow</th>
                <th scope="col">Channel</th>
                <th scope="col">People</th>
                <th scope="col">State</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((follow) => (
                <tr key={follow.id}>
                  <td className="check">
                    <input
                      type="checkbox"
                      aria-label={`Pick ${follow.title}`}
                      checked={picked.has(follow.id)}
                      onChange={() => toggle(follow.id)}
                    />
                  </td>
                  <td>
                    <div className="follow-name">
                      {follow.art ? (
                        <img
                          src={follow.art}
                          alt=""
                          width="40"
                          height="40"
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          onError={(event) =>
                            (event.currentTarget.style.visibility = 'hidden')
                          }
                        />
                      ) : (
                        <span className="art-blank" aria-hidden="true" />
                      )}
                      <span>
                        <Link to={`/follows/${follow.id}`}>{follow.title}</Link>
                        <small>
                          {follow.providerLabel} ·{' '}
                          {categoryName(follow.category)}
                          {follow.theme ? ` · ${follow.theme.name}` : ''}
                        </small>
                      </span>
                    </div>
                  </td>
                  <td>#{follow.channel.name}</td>
                  <td>
                    {follow.people.length === 0
                      ? 'Nobody'
                      : follow.people.map((each) => each.name).join(', ')}
                  </td>
                  <td className="states">
                    {!follow.healthy && <Badge tone="bad">Failing</Badge>}
                    {follow.pausedUntil && (
                      <Badge tone="warn">
                        Paused until {time.date(follow.pausedUntil)}
                      </Badge>
                    )}
                    {MODE[follow.deliveryMode] && (
                      <Badge tone="info">{MODE[follow.deliveryMode]}</Badge>
                    )}
                    {follow.healthy &&
                      !follow.pausedUntil &&
                      follow.deliveryMode === 'instant' && (
                        <Badge tone="ok">Working</Badge>
                      )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Page>
  );
}

function BulkBar({
  count,
  onApply,
  onClear,
}: {
  count: number;
  onApply: (
    action: BulkChange['action'],
    value?: string | null,
  ) => Promise<void>;
  onClear: () => void;
}) {
  const { session } = useSession();
  const [channel, setChannel] = useState('');
  const [theme, setTheme] = useState('');
  const [delivery, setDelivery] = useState('');
  const [confirming, setConfirming] = useState(false);
  return (
    <section className="bulk" aria-label={`Change ${count} picked`}>
      <p>
        <strong>{count}</strong> picked ·{' '}
        <button type="button" className="link-button" onClick={onClear}>
          Clear
        </button>
      </p>
      <div className="bulk-controls">
        <span className="inline">
          <select
            aria-label="Move to channel"
            value={channel}
            onChange={(event) => setChannel(event.target.value)}
          >
            <option value="">Move to channel…</option>
            {session.channels.map((each) => (
              <option key={each.id} value={each.id}>
                #{each.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={!channel}
            onClick={() => void onApply('channel', channel)}
          >
            Move
          </button>
        </span>
        <span className="inline">
          <select
            aria-label="Theme"
            value={theme}
            onChange={(event) => setTheme(event.target.value)}
          >
            <option value="">Theme…</option>
            <option value="inherit">Inherited (no theme of its own)</option>
            {session.themes.map((each) => (
              <option key={each.id} value={each.id}>
                {each.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={!theme}
            onClick={() =>
              void onApply('theme', theme === 'inherit' ? null : theme)
            }
          >
            Set
          </button>
        </span>
        <span className="inline">
          <select
            aria-label="How alerts arrive"
            value={delivery}
            onChange={(event) => setDelivery(event.target.value)}
          >
            <option value="">Arrives…</option>
            <option value="instant">As it happens</option>
            <option value="daily">In the daily digest</option>
            <option value="weekly">In the weekly digest</option>
          </select>
          <button
            type="button"
            disabled={!delivery}
            onClick={() => void onApply('delivery', delivery)}
          >
            Set
          </button>
        </span>
        <button type="button" onClick={() => void onApply('pause')}>
          Pause a week
        </button>
        <button type="button" onClick={() => void onApply('resume')}>
          Resume
        </button>
        {confirming ? (
          <span
            className="inline confirm"
            role="group"
            aria-label="Confirm removing"
          >
            Remove {count} for everyone?
            <button
              type="button"
              className="danger"
              onClick={() => {
                setConfirming(false);
                void onApply('remove');
              }}
            >
              Remove
            </button>
            <button type="button" onClick={() => setConfirming(false)}>
              Keep
            </button>
          </span>
        ) : (
          <button
            type="button"
            className="danger"
            onClick={() => setConfirming(true)}
          >
            Remove…
          </button>
        )}
      </div>
    </section>
  );
}

function PodcastImport({
  onDone,
}: {
  onDone: (follows: FollowListItem[], added: number) => void;
}) {
  const { session } = useSession();
  const shows = useLoad(() => api.get<SavedPodcast[]>('/api/podcasts'), []);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [channel, setChannel] = useState('');
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const answer = await api.post<{
        added: number;
        follows: FollowListItem[];
      }>('/api/podcasts/import', { ids: [...picked], channelId: channel });
      onDone(answer.follows, answer.added);
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section title="Import podcasts from Spotify">
      {shows.error ? (
        <ErrorNote error={shows.error} />
      ) : !shows.data ? (
        <Loading what="Asking Spotify" />
      ) : (
        <>
          <fieldset className="checks">
            <legend>Your saved shows</legend>
            {shows.data.map((show) => (
              <label key={show.id} className="check-row">
                <input
                  type="checkbox"
                  disabled={show.followed}
                  checked={show.followed || picked.has(show.id)}
                  onChange={() => {
                    const next = new Set(picked);
                    if (next.has(show.id)) next.delete(show.id);
                    else next.add(show.id);
                    setPicked(next);
                  }}
                />
                {show.title}
                {show.followed && <small> · already followed</small>}
              </label>
            ))}
          </fieldset>
          <Field label="Post in" problem={problem}>
            {({ id, describedBy }) => (
              <select
                id={id}
                aria-describedby={describedBy}
                value={channel}
                onChange={(event) => setChannel(event.target.value)}
              >
                <option value="">Pick a channel</option>
                {session.channels.map((each) => (
                  <option key={each.id} value={each.id}>
                    #{each.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <button
            type="button"
            className="primary"
            disabled={busy || picked.size === 0 || !channel}
            onClick={() => void run()}
          >
            Follow {picked.size || ''}{' '}
            {picked.size === 1 ? 'podcast' : 'podcasts'}
          </button>
        </>
      )}
    </Section>
  );
}
