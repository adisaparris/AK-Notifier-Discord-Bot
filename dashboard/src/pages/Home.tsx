import type {
  Home as HomeData,
  UpcomingItem,
} from '../../../src/web/api-types.js';
import { api } from '../api.js';
import {
  ErrorNote,
  Loading,
  Page,
  Section,
  StateBadge,
  useLoad,
  useTime,
} from '../components/ui.js';
import { Link } from '../router.js';
import { useSession } from '../session.js';

export function Home() {
  const { data, error, reload } = useLoad(
    () => api.get<HomeData>('/api/home'),
    [],
  );
  const time = useTime();
  const { session } = useSession();
  const labels = new Map(
    session.providers.map((provider) => [provider.id, provider.label]),
  );

  if (error) return <ErrorNote error={error} retry={() => void reload()} />;
  if (!data) return <Loading />;

  const days = new Map<string, UpcomingItem[]>();
  for (const item of data.upcoming) {
    const key = time.dayKey(item.at);
    days.set(key, [...(days.get(key) ?? []), item]);
  }

  return (
    <Page
      title="Home"
      intro="The next 7 days, the latest alerts, and anything that needs you."
    >
      <div className="home-grid">
        <Section title="Needs attention">
          {data.attention.length === 0 ? (
            <p className="empty">Nothing needs you. Every source is working.</p>
          ) : (
            <ul className="attention">
              {data.attention.map((item, index) => (
                <li key={index} className={`attention-${item.kind}`}>
                  {item.href ? (
                    <Link to={item.href}>{item.text}</Link>
                  ) : (
                    item.text
                  )}
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section title="Next 7 days">
          {data.upcoming.length === 0 ? (
            <p className="empty">
              Nothing scheduled. TV, anime, movies and scheduled streams show
              here once followed.
            </p>
          ) : (
            [...days.values()].map((items) => (
              <div key={time.dayKey(items[0]?.at ?? 0)} className="day">
                <h3>{time.day(items[0]?.at ?? 0)}</h3>
                <ul className="rows">
                  {items.map((item, index) => (
                    <li key={index} className="row">
                      <span className="row-time">
                        {item.dateOnly ? 'Date only · ' : ''}
                        {time.clock(item.at)}
                      </span>
                      <span className="row-main">
                        <strong>{item.name}</strong>
                        <span>{item.text}</span>
                      </span>
                      <span className="row-meta">
                        {labels.get(item.provider) ?? item.provider} ·{' '}
                        {item.channels
                          .map((channel) => `#${channel.name}`)
                          .join(', ')}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ))
          )}
        </Section>

        <Section
          title="Recent alerts"
          aside={<Link to="/activity">All activity</Link>}
        >
          {data.recent.length === 0 ? (
            <p className="empty">No alerts yet.</p>
          ) : (
            <ul className="rows">
              {data.recent.map((item) => (
                <li key={item.id} className="row">
                  <span className="row-time">{time.when(item.at)}</span>
                  <span className="row-main">
                    <strong>{item.title ?? 'Message'}</strong>
                    <span>{item.reason}</span>
                  </span>
                  <span className="row-meta">
                    <StateBadge state={item.state} label={item.stateLabel} />{' '}
                    {item.where}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
    </Page>
  );
}
