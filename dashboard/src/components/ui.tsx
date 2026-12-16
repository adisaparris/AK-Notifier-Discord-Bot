import {
  type DependencyList,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import type { ActivityState, From } from '../../../src/web/api-types.js';
import { messageOf } from '../api.js';
import { useSession } from '../session.js';

/** Loads something for a page, with its loading and error states. */
export function useLoad<T>(
  load: () => Promise<T>,
  deps: DependencyList,
): {
  data: T | undefined;
  error: string | undefined;
  loading: boolean;
  reload: () => Promise<void>;
  set: (data: T) => void;
} {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const latest = useRef(0);
  const run = useCallback(load, deps);
  const reload = useCallback(async () => {
    const ticket = ++latest.current;
    setLoading(true);
    try {
      const next = await run();
      if (ticket === latest.current) {
        setData(next);
        setError(undefined);
      }
    } catch (failure) {
      if (ticket === latest.current) setError(messageOf(failure));
    } finally {
      if (ticket === latest.current) setLoading(false);
    }
  }, [run]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, error, loading, reload, set: setData };
}

export function Page({
  title,
  intro,
  actions,
  children,
}: {
  title: string;
  intro?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  useEffect(() => {
    document.title = `${title} · AK Notifier`;
  }, [title]);
  return (
    <>
      <header className="page-head">
        <div>
          <h1>{title}</h1>
          {intro && <p className="intro">{intro}</p>}
        </div>
        {actions && <div className="page-actions">{actions}</div>}
      </header>
      {children}
    </>
  );
}

export function Section({
  title,
  children,
  aside,
}: {
  title: string;
  children: ReactNode;
  aside?: ReactNode;
}) {
  const id = useId();
  return (
    <section className="panel" aria-labelledby={id}>
      <div className="panel-head">
        <h2 id={id}>{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** A labelled control, with a hint and the problem with it. */
export function Field({
  label,
  hint,
  problem,
  tag,
  children,
}: {
  label: string;
  hint?: ReactNode;
  problem?: string | undefined;
  tag?: ReactNode;
  children: (ids: { id: string; describedBy: string | undefined }) => ReactNode;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const problemId = `${id}-problem`;
  const describedBy =
    [hint ? hintId : '', problem ? problemId : ''].filter(Boolean).join(' ') ||
    undefined;
  return (
    <div className={problem ? 'field has-problem' : 'field'}>
      <div className="field-label">
        <label htmlFor={id}>{label}</label>
        {tag}
      </div>
      {children({ id, describedBy })}
      {hint && (
        <p className="hint" id={hintId}>
          {hint}
        </p>
      )}
      {problem && (
        <p className="problem" id={problemId} role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

const FROM_LABELS: Record<From, string> = {
  follow: 'Changed',
  category: 'From its kind of alert',
  server: 'Server default',
  default: 'Built-in default',
};

/** "Inherited from …" or "Changed", with a reset button. */
export function Inherited({
  changed,
  from,
  onReset,
  what,
}: {
  changed: boolean;
  from: From;
  onReset: () => void;
  what: string;
}) {
  if (!changed)
    return (
      <span className="tag inherited">Inherited · {FROM_LABELS[from]}</span>
    );
  return (
    <span className="tag changed">
      Changed
      <button
        type="button"
        className="link-button"
        onClick={onReset}
        aria-label={`Reset ${what} to the inherited value`}
      >
        Reset
      </button>
    </span>
  );
}

const STATE_CLASS: Record<ActivityState, string> = {
  sent: 'ok',
  digest: 'info',
  filtered: 'quiet',
  held: 'warn',
  sending: 'info',
  failed: 'bad',
};

export function StateBadge({
  state,
  label,
}: {
  state: ActivityState;
  label: string;
}) {
  return <span className={`badge ${STATE_CLASS[state]}`}>{label}</span>;
}

export function Badge({
  tone,
  children,
}: {
  tone: 'ok' | 'info' | 'quiet' | 'warn' | 'bad';
  children: ReactNode;
}) {
  return <span className={`badge ${tone}`}>{children}</span>;
}

export function Loading({ what = 'Loading' }: { what?: string }) {
  return (
    <p className="loading" role="status">
      {what}…
    </p>
  );
}

export function ErrorNote({
  error,
  retry,
}: {
  error: string;
  retry?: () => void;
}) {
  return (
    <div className="error-note" role="alert">
      <p>{error}</p>
      {retry && (
        <button type="button" onClick={retry}>
          Try again
        </button>
      )}
    </div>
  );
}

/** Says something to screen readers and on screen, then clears it. */
export function useNotice(): [
  ReactNode,
  (text: string, tone?: 'ok' | 'bad') => void,
] {
  const [notice, setNotice] = useState<{ text: string; tone: 'ok' | 'bad' }>();
  const timer = useRef<number>(undefined);
  const show = useCallback((text: string, tone: 'ok' | 'bad' = 'ok') => {
    setNotice({ text, tone });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setNotice(undefined), 6000);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return [
    <p
      className={`notice ${notice?.tone ?? ''}`}
      role="status"
      aria-live="polite"
    >
      {notice?.text}
    </p>,
    show,
  ];
}

/** Dates and times in the server's time zone. */
export function useTime() {
  const { session } = useSession();
  const zone = session.timeZone;
  const format = (time: number, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat('en-US', { ...options, timeZone: zone }).format(
      time,
    );
  return {
    zone,
    when: (time: number) =>
      format(time, {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      }),
    day: (time: number) =>
      format(time, { weekday: 'long', month: 'long', day: 'numeric' }),
    clock: (time: number) =>
      format(time, { hour: 'numeric', minute: '2-digit' }),
    date: (time: number) => format(time, { dateStyle: 'medium' }),
    dayKey: (time: number) =>
      format(time, { year: 'numeric', month: '2-digit', day: '2-digit' }),
  };
}

export function categoryName(id: string): string {
  return CATEGORY_NAMES[id] ?? id;
}
const CATEGORY_NAMES: Record<string, string> = {
  youtube: 'YouTube',
  twitch: 'Twitch',
  podcasts: 'Podcasts',
  shows: 'TV',
  anime: 'Anime',
  movies: 'Movies',
  manga: 'Manga',
  games: 'Games',
  sites: 'Websites',
};
