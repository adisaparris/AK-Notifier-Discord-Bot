import { useEffect, useState } from 'react';
import type {
  ActivityItem,
  ActivityPage,
  ActivityState,
  ReportLine,
  RunReport,
} from '../../../src/web/api-types.js';
import { api, messageOf } from '../api.js';
import {
  ErrorNote,
  Loading,
  Page,
  StateBadge,
  useNotice,
  useTime,
} from '../components/ui.js';
import { Link, useRouter } from '../router.js';

// Every alert with what happened to it and why: sent, waiting for a digest,
// filtered, held or failed (PLAN.md section 8). Resend posts it again. On
// top, the last 7 days at a glance: anything missed or posted twice
// (PLAN.md section 10).

const STATES: { id: ActivityState | ''; label: string }[] = [
  { id: '', label: 'All' },
  { id: 'sent', label: 'Sent' },
  { id: 'held', label: 'Held' },
  { id: 'filtered', label: 'Filtered' },
  { id: 'digest', label: 'In a digest' },
  { id: 'failed', label: 'Failed' },
];

export function Activity() {
  const { query, navigate } = useRouter();
  const state = (query.get('state') ?? '') as ActivityState | '';
  const follow = query.get('follow') ?? '';
  const [search, setSearch] = useState(query.get('q') ?? '');
  const q = query.get('q') ?? '';
  const [items, setItems] = useState<ActivityItem[]>();
  const [next, setNext] = useState<number | null>(null);
  const [error, setError] = useState<string>();
  const [more, setMore] = useState(false);
  const [notice, notify] = useNotice();

  const address = (changes: Record<string, string>) => {
    const params = new URLSearchParams({ state, follow, q, ...changes });
    for (const [key, value] of [...params]) if (!value) params.delete(key);
    const text = params.toString();
    return text ? `/activity?${text}` : '/activity';
  };
  const url = (before?: number) => {
    const params = new URLSearchParams();
    if (state) params.set('state', state);
    if (follow) params.set('follow', follow);
    if (q) params.set('q', q);
    if (before !== undefined) params.set('before', String(before));
    return `/api/activity?${params.toString()}`;
  };

  const load = async () => {
    setError(undefined);
    try {
      const page = await api.get<ActivityPage>(url());
      setItems(page.items);
      setNext(page.next);
    } catch (failure) {
      setError(messageOf(failure));
    }
  };

  useEffect(() => {
    setItems(undefined);
    void load();
  }, [state, follow, q]);

  const older = async () => {
    if (next === null) return;
    setMore(true);
    try {
      const page = await api.get<ActivityPage>(url(next));
      setItems([...(items ?? []), ...page.items]);
      setNext(page.next);
    } catch (failure) {
      notify(messageOf(failure), 'bad');
    } finally {
      setMore(false);
    }
  };

  const resent = (item: ActivityItem) => {
    setItems(items?.map((each) => (each.id === item.id ? item : each)));
    notify('Queued to post again.');
  };

  return (
    <Page title="Activity" intro="Every alert, what happened to it, and why.">
      <Report />
      <div className="filters">
        <div className="chips" role="group" aria-label="Show">
          {STATES.map((each) => (
            <button
              key={each.id}
              type="button"
              className="chip"
              aria-pressed={state === each.id}
              onClick={() =>
                navigate(address({ state: each.id }), { replace: true })
              }
            >
              {each.label}
            </button>
          ))}
        </div>
        <form
          role="search"
          className="inline"
          onSubmit={(event) => {
            event.preventDefault();
            navigate(address({ q: search.trim() }), { replace: true });
          }}
        >
          <label htmlFor="activity-search" className="sr-only">
            Search activity
          </label>
          <input
            id="activity-search"
            type="search"
            placeholder="Search titles and reasons"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <button type="submit">Search</button>
        </form>
      </div>
      {follow && (
        <p className="hint">
          Showing one follow.{' '}
          <Link to={address({ follow: '' })}>Show every follow</Link>
        </p>
      )}
      {notice}
      {error ? (
        <ErrorNote error={error} retry={() => void load()} />
      ) : !items ? (
        <Loading />
      ) : items.length === 0 ? (
        <p className="empty">Nothing here yet.</p>
      ) : (
        <>
          <ul className="activity">
            {items.map((item) => (
              <Entry key={item.id} item={item} onResent={resent} />
            ))}
          </ul>
          {next !== null && (
            <button type="button" onClick={() => void older()} disabled={more}>
              {more ? 'Loading…' : 'Load older'}
            </button>
          )}
        </>
      )}
    </Page>
  );
}

function Entry({
  item,
  onResent,
}: {
  item: ActivityItem;
  onResent: (item: ActivityItem) => void;
}) {
  const time = useTime();
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string>();

  const resend = async () => {
    try {
      onResent(await api.post<ActivityItem>(`/api/activity/${item.id}/resend`));
      setAsking(false);
      setProblem(undefined);
    } catch (failure) {
      setProblem(messageOf(failure));
    }
  };

  return (
    <li className={`entry state-${item.state}`}>
      <div className="entry-head">
        <StateBadge state={item.state} label={item.stateLabel} />
        <time dateTime={new Date(item.at).toISOString()}>
          {time.when(item.at)}
        </time>
        <span className="where">{item.where}</span>
      </div>
      <p className="entry-title">
        {item.followId !== null ? (
          <Link to={`/follows/${item.followId}`}>
            {item.source ?? item.title ?? item.kind}
          </Link>
        ) : (
          (item.source ?? item.title ?? item.kind)
        )}
        {item.title && item.source && (
          <span className="muted"> · {item.title}</span>
        )}
      </p>
      <p className="reason">{item.reason}</p>
      {(item.content || item.card || item.url) && (
        <details>
          <summary>Details</summary>
          {item.content && <p className="content">{item.content}</p>}
          {item.url && (
            <p>
              <a href={item.url} rel="noreferrer noopener" target="_blank">
                {item.url}
              </a>
            </p>
          )}
          {item.card && (
            <img
              className="sample"
              src={item.card}
              alt="The card that was posted"
              loading="lazy"
            />
          )}
        </details>
      )}
      {item.canResend && (
        <div className="actions">
          {!asking ? (
            <button type="button" onClick={() => setAsking(true)}>
              Resend…
            </button>
          ) : (
            <span
              className="inline confirm"
              role="group"
              aria-label="Confirm resending"
            >
              Post it again to {item.where}?
              <button
                type="button"
                className="primary"
                onClick={() => void resend()}
              >
                Resend
              </button>
              <button type="button" onClick={() => setAsking(false)}>
                Cancel
              </button>
            </span>
          )}
        </div>
      )}
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
    </li>
  );
}

/** The last 7 days: nothing missed or posted twice, or what to look at. */
function Report() {
  const time = useTime();
  const [report, setReport] = useState<RunReport>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    api
      .get<RunReport>('/api/report?days=7')
      .then(setReport, (failure) => setError(messageOf(failure)));
  }, []);
  if (error) return <p className="notice bad">{error}</p>;
  if (!report) return null;

  const { counts } = report;
  const issues = report.repeats.length + report.missed.length;
  const plural = (n: number, one: string, many = `${one}s`) =>
    `${n} ${n === 1 ? one : many}`;
  const lines = (title: string, items: ReportLine[]) =>
    items.length > 0 && (
      <>
        <h3>{title}</h3>
        <ul className="report-lines">
          {items.map((item, index) => (
            <li key={index}>
              <strong>
                {item.href ? (
                  <Link to={item.href}>{item.title}</Link>
                ) : (
                  item.title
                )}
              </strong>
              <span className="muted">
                {item.where && `${item.where} · `}
                {time.when(item.at)}
              </span>
              <span>{item.why}</span>
            </li>
          ))}
        </ul>
      </>
    );
  return (
    <details className="category report" open={!report.ok}>
      <summary>
        <strong>Last {report.days} days</strong>
        <span className={`badge ${report.ok ? 'ok' : 'bad'}`}>
          {report.ok
            ? 'Nothing missed or posted twice'
            : `${plural(issues, 'thing')} to check`}
        </span>
      </summary>
      <p>
        {plural(counts.sent, 'alert')} sent, {plural(counts.digests, 'digest')},{' '}
        {counts.filtered} filtered out, {counts.held} held now, {counts.failed}{' '}
        failed.{' '}
        {report.starts === 0
          ? 'The bot ran the whole time.'
          : `The bot started ${plural(report.starts, 'time')}${
              report.longestGap
                ? `; the longest it was off was ${plural(report.longestGap.minutes, 'minute')}, until ${time.when(report.longestGap.at)}`
                : ''
            }. Anything that came out meanwhile was posted when it came back.`}
      </p>
      {lines('Posted more than once', report.repeats)}
      {lines('Possibly missed', report.missed)}
    </details>
  );
}
