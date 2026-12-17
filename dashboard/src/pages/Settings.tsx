import { type ReactNode, useEffect, useRef, useState } from 'react';
import type {
  Backups,
  ButtonKind,
  CardSize,
  Category,
  PageWatchPolicy,
  Problem,
  ServerSettings,
  SettingsChange,
} from '../../../src/web/api-types.js';
import { api, ApiError, messageOf } from '../api.js';
import {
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

// Server defaults, each kind of alert, digests and drop time, people, saved
// text lines, and backup and restore (PLAN.md sections 7 and 8). Each part
// saves on its own; the bot checks everything before keeping any of it.

const DAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];
const WATCHES: { id: PageWatchPolicy; label: string }[] = [
  { id: 'approval', label: 'Anyone, once you approve it' },
  { id: 'everyone', label: 'Anyone' },
  { id: 'owner', label: 'Only you' },
];

export function Settings() {
  const loaded = useLoad(() => api.get<ServerSettings>('/api/settings'), []);
  if (loaded.error)
    return (
      <ErrorNote error={loaded.error} retry={() => void loaded.reload()} />
    );
  if (!loaded.data) return <Loading />;
  return <SettingsForm saved={loaded.data} onSaved={loaded.set} />;
}

function SettingsForm({
  saved,
  onSaved,
}: {
  saved: ServerSettings;
  onSaved: (settings: ServerSettings) => void;
}) {
  const { session, reload } = useSession();
  const [draft, setDraft] = useState(saved);
  const [problems, setProblems] = useState<Problem[]>([]);
  const [notice, notify] = useNotice();
  const about = (field: string) =>
    problems.find((each) => each.field === field)?.message;

  const save = async (change: SettingsChange, what: string) => {
    try {
      const next = await api.patch<ServerSettings>('/api/settings', change);
      onSaved(next);
      setDraft(next);
      setProblems([]);
      notify(`${what} saved.`);
      if ('defaultTheme' in change || 'dashboardTheme' in change)
        await reload();
    } catch (error) {
      setProblems(
        error instanceof ApiError
          ? error.problems
          : [{ message: messageOf(error) }],
      );
      notify(`${what} not saved. ${messageOf(error)}`, 'bad');
    }
  };

  const themeOptions = session.themes.map((theme) => (
    <option key={theme.id} value={theme.id}>
      {theme.name}
    </option>
  ));
  const templates = [...draft.templates, ...session.builtInTemplates];

  return (
    <Page
      title="Settings"
      intro="Server-wide defaults. A follow’s own settings win, then its kind of alert’s, then these."
    >
      <div className="sticky-notice">{notice}</div>
      <div className="settings">
        <Section
          title="Defaults"
          aside={
            <SaveButton
              onClick={() =>
                void save(
                  {
                    defaultTheme: draft.defaultTheme,
                    dashboardTheme: draft.dashboardTheme,
                    soundEffects: draft.soundEffects,
                    template: draft.template,
                    cardSize: draft.cardSize,
                    buttons: draft.buttons,
                  },
                  'Defaults',
                )
              }
            />
          }
        >
          <div className="grid-2">
            <Field label="Theme" problem={about('defaultTheme')}>
              {({ id }) => (
                <select
                  id={id}
                  value={draft.defaultTheme}
                  onChange={(event) =>
                    setDraft({ ...draft, defaultTheme: event.target.value })
                  }
                >
                  {themeOptions}
                </select>
              )}
            </Field>
            <Field
              label="Dashboard theme"
              hint="How this dashboard looks."
              problem={about('dashboardTheme')}
            >
              {({ id, describedBy }) => (
                <select
                  id={id}
                  aria-describedby={describedBy}
                  value={draft.dashboardTheme ?? ''}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      dashboardTheme: event.target.value || null,
                    })
                  }
                >
                  <option value="">Same as the server’s theme</option>
                  {themeOptions}
                </select>
              )}
            </Field>
            <Field label="Card size" problem={about('cardSize')}>
              {({ id }) => (
                <select
                  id={id}
                  value={draft.cardSize}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      cardSize: event.target.value as CardSize,
                    })
                  }
                >
                  {session.cardSizes.map((size) => (
                    <option key={size.id} value={size.id}>
                      {size.label}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <TemplateSelect
              label="Text line"
              value={draft.template}
              templates={templates}
              problem={about('template')}
              onChange={(template) => setDraft({ ...draft, template })}
            />
          </div>
          <fieldset className="checks">
            <legend>Buttons under each alert</legend>
            {session.buttons.map((button) => (
              <label key={button.id} className="check-row">
                <input
                  type="checkbox"
                  checked={draft.buttons.includes(button.id)}
                  onChange={() =>
                    setDraft({
                      ...draft,
                      buttons: draft.buttons.includes(button.id)
                        ? draft.buttons.filter((each) => each !== button.id)
                        : ([...draft.buttons, button.id] as ButtonKind[]),
                    })
                  }
                />
                {button.label}
              </label>
            ))}
            {about('buttons') && <p className="problem">{about('buttons')}</p>}
          </fieldset>
          <label className="check-row">
            <input
              type="checkbox"
              checked={draft.soundEffects}
              onChange={() =>
                setDraft({ ...draft, soundEffects: !draft.soundEffects })
              }
            />
            Manga sound effects on cards
          </label>
        </Section>

        <Section
          title="Each kind of alert"
          aside={
            <SaveButton
              onClick={() =>
                void save({ categories: draft.categories }, 'Kinds of alert')
              }
            />
          }
        >
          <p className="hint">
            Empty means the server default. A follow can still change any of
            these.
          </p>
          <div className="categories">
            {session.categories.map(({ id: category, name }) => (
              <CategoryRow
                key={category}
                category={category}
                name={name}
                value={draft.categories[category]}
                templates={templates}
                about={about}
                themeOptions={themeOptions}
                onChange={(value) =>
                  setDraft({
                    ...draft,
                    categories: { ...draft.categories, [category]: value },
                  })
                }
              />
            ))}
          </div>
        </Section>

        <Section
          title="Times"
          aside={
            <SaveButton
              onClick={() =>
                void save(
                  { digest: draft.digest, dropTime: draft.dropTime },
                  'Times',
                )
              }
            />
          }
        >
          <p className="hint">In {session.timeZone}.</p>
          <div className="grid-3">
            <Field label="Daily digest" problem={about('digest.daily')}>
              {({ id }) => (
                <input
                  id={id}
                  type="time"
                  value={draft.digest.daily}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      digest: { ...draft.digest, daily: event.target.value },
                    })
                  }
                />
              )}
            </Field>
            <Field
              label="Weekly digest day"
              problem={about('digest.weeklyDay')}
            >
              {({ id }) => (
                <select
                  id={id}
                  value={draft.digest.weeklyDay}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      digest: {
                        ...draft.digest,
                        weeklyDay: Number(event.target.value),
                      },
                    })
                  }
                >
                  {DAYS.map((day, index) => (
                    <option key={day} value={index}>
                      {day}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field label="Weekly digest time" problem={about('digest.weekly')}>
              {({ id }) => (
                <input
                  id={id}
                  type="time"
                  value={draft.digest.weekly}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      digest: { ...draft.digest, weekly: event.target.value },
                    })
                  }
                />
              )}
            </Field>
            <Field
              label="Drop time"
              hint="When a release with only a date goes out."
              problem={about('dropTime')}
            >
              {({ id, describedBy }) => (
                <input
                  id={id}
                  type="time"
                  aria-describedby={describedBy}
                  value={draft.dropTime}
                  onChange={(event) =>
                    setDraft({ ...draft, dropTime: event.target.value })
                  }
                />
              )}
            </Field>
          </div>
        </Section>

        <Section
          title="People"
          aside={
            <SaveButton
              onClick={() =>
                void save(
                  {
                    followLimit: draft.followLimit,
                    pageWatches: draft.pageWatches,
                  },
                  'People settings',
                )
              }
            />
          }
        >
          <div className="grid-2">
            <Field label="Follows per person" problem={about('followLimit')}>
              {({ id }) => (
                <input
                  id={id}
                  type="number"
                  min={1}
                  max={1000}
                  className="short"
                  value={draft.followLimit}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      followLimit: Number(event.target.value),
                    })
                  }
                />
              )}
            </Field>
            <Field
              label="Who may watch web pages"
              problem={about('pageWatches')}
            >
              {({ id }) => (
                <select
                  id={id}
                  value={draft.pageWatches}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      pageWatches: event.target.value as PageWatchPolicy,
                    })
                  }
                >
                  {WATCHES.map((each) => (
                    <option key={each.id} value={each.id}>
                      {each.label}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          </div>
          <People
            people={saved.people}
            serverLimit={saved.followLimit}
            onSaved={onSaved}
            notify={notify}
          />
        </Section>

        <TextLines
          templates={saved.templates}
          onSaved={(templates) => {
            onSaved({ ...saved, templates });
            setDraft({ ...draft, templates });
          }}
          notify={notify}
        />

        <Backup />
      </div>
    </Page>
  );
}

function SaveButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="primary" onClick={onClick}>
      Save
    </button>
  );
}

function TemplateSelect({
  label,
  value,
  templates,
  problem,
  onChange,
  inheritLabel = 'Built-in text line',
}: {
  label: string;
  value: string | null;
  templates: { name: string; text: string }[];
  problem?: string | undefined;
  onChange: (value: string | null) => void;
  inheritLabel?: string;
}) {
  const known = value === null || templates.some((each) => each.text === value);
  return (
    <Field label={label} problem={problem} hint={value ?? undefined}>
      {({ id, describedBy }) => (
        <select
          id={id}
          aria-describedby={describedBy}
          value={value ?? ''}
          onChange={(event) => onChange(event.target.value || null)}
        >
          <option value="">{inheritLabel}</option>
          {!known && value && <option value={value}>Its own text line</option>}
          {templates.map((each) => (
            <option key={each.name} value={each.text}>
              {each.name}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

function CategoryRow({
  category,
  name,
  value,
  templates,
  about,
  themeOptions,
  onChange,
}: {
  category: Category;
  name: string;
  value: ServerSettings['categories'][Category];
  templates: { name: string; text: string }[];
  about: (field: string) => string | undefined;
  themeOptions: ReactNode;
  onChange: (value: ServerSettings['categories'][Category]) => void;
}) {
  const { session } = useSession();
  const field = (key: string) => `categories.${category}.${key}`;
  const problem = ['channelId', 'theme', 'template', 'cardSize'].some((key) =>
    about(field(key)),
  );
  const channel = session.channels.find((each) => each.id === value.channelId);
  const changed = [
    value.channelId ? `#${channel?.name ?? 'channel'}` : '',
    value.theme
      ? (session.themes.find((each) => each.id === value.theme)?.name ?? '')
      : '',
    value.template ? 'own text line' : '',
    value.cardSize
      ? (session.cardSizes.find((each) => each.id === value.cardSize)?.label ??
        '')
      : '',
  ].filter(Boolean);
  return (
    <details className="category" open={problem || undefined}>
      <summary>
        <span>{name}</span>
        <span className="muted">
          {changed.length > 0 ? changed.join(' · ') : 'All server defaults'}
        </span>
      </summary>
      <div className="grid-4">
        <Field label="Channel" problem={about(field('channelId'))}>
          {({ id }) => (
            <select
              id={id}
              value={value.channelId ?? ''}
              onChange={(event) =>
                onChange({ ...value, channelId: event.target.value || null })
              }
            >
              <option value="">Not set</option>
              {session.channels.map((channel) => (
                <option key={channel.id} value={channel.id}>
                  #{channel.name}
                </option>
              ))}
              {value.channelId &&
                !session.channels.some(
                  (channel) => channel.id === value.channelId,
                ) && (
                  <option value={value.channelId}>
                    A channel the bot can’t see
                  </option>
                )}
            </select>
          )}
        </Field>
        <Field label="Theme" problem={about(field('theme'))}>
          {({ id }) => (
            <select
              id={id}
              value={value.theme ?? ''}
              onChange={(event) =>
                onChange({ ...value, theme: event.target.value || null })
              }
            >
              <option value="">Server default</option>
              {themeOptions}
            </select>
          )}
        </Field>
        <TemplateSelect
          label="Text line"
          value={value.template}
          templates={templates}
          problem={about(field('template'))}
          inheritLabel="Server default"
          onChange={(template) => onChange({ ...value, template })}
        />
        <Field label="Card size" problem={about(field('cardSize'))}>
          {({ id }) => (
            <select
              id={id}
              value={value.cardSize ?? ''}
              onChange={(event) =>
                onChange({
                  ...value,
                  cardSize: (event.target.value || null) as CardSize | null,
                })
              }
            >
              <option value="">Server default</option>
              {session.cardSizes.map((size) => (
                <option key={size.id} value={size.id}>
                  {size.label}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
    </details>
  );
}

function People({
  people,
  serverLimit,
  onSaved,
  notify,
}: {
  people: ServerSettings['people'];
  serverLimit: number;
  onSaved: (settings: ServerSettings) => void;
  notify: (text: string, tone?: 'ok' | 'bad') => void;
}) {
  if (people.length === 0)
    return <p className="empty">Nobody follows anything yet.</p>;
  const setLimit = async (id: string, name: string, text: string) => {
    const followLimit = text.trim() === '' ? null : Number(text);
    try {
      onSaved(
        await api.patch<ServerSettings>(`/api/people/${id}`, { followLimit }),
      );
      notify(
        followLimit === null
          ? `${name} has the server’s limit again.`
          : `${name} may follow ${followLimit}.`,
      );
    } catch (error) {
      notify(messageOf(error), 'bad');
    }
  };
  return (
    <div className="table-wrap">
      <table>
        <caption className="sr-only">People and their settings</caption>
        <thead>
          <tr>
            <th scope="col">Person</th>
            <th scope="col">Follows</th>
            <th scope="col">Time zone</th>
            <th scope="col">Quiet hours</th>
            <th scope="col">DM theme</th>
            <th scope="col">Own limit</th>
          </tr>
        </thead>
        <tbody>
          {people.map((person) => (
            <tr key={person.id}>
              <th scope="row">{person.name}</th>
              <td>{person.follows}</td>
              <td>{person.timeZone ?? 'The server’s'}</td>
              <td>{person.quietHours}</td>
              <td>{person.dmTheme?.name ?? 'Same as the channel'}</td>
              <td>
                <input
                  key={`${person.id}:${person.followLimit ?? ''}`}
                  type="number"
                  min={1}
                  max={1000}
                  className="short"
                  aria-label={`${person.name}’s own follow limit`}
                  placeholder={String(serverLimit)}
                  defaultValue={person.followLimit ?? ''}
                  onBlur={(event) => {
                    const text = event.target.value;
                    if (text !== String(person.followLimit ?? ''))
                      void setLimit(person.id, person.name, text);
                  }}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hint">
        Empty: the server’s limit. People change the rest with /me.
      </p>
    </div>
  );
}

function TextLines({
  templates,
  onSaved,
  notify,
}: {
  templates: { name: string; text: string }[];
  onSaved: (templates: { name: string; text: string }[]) => void;
  notify: (text: string, tone?: 'ok' | 'bad') => void;
}) {
  const { session, reload } = useSession();
  const [name, setName] = useState('');
  const [text, setText] = useState('');
  const [error, setError] = useState<ApiError>();
  const input = useRef<HTMLTextAreaElement>(null);

  const save = async () => {
    try {
      const answer = await api.put<{
        templates: { name: string; text: string }[];
      }>(`/api/templates/${encodeURIComponent(name.trim())}`, { text });
      onSaved(answer.templates);
      await reload();
      notify(`Saved the text line ${name.trim()}.`);
      setName('');
      setText('');
      setError(undefined);
    } catch (failure) {
      if (failure instanceof ApiError) setError(failure);
      else notify(messageOf(failure), 'bad');
    }
  };
  const remove = async (which: string) => {
    try {
      const answer = await api.delete<{
        templates: { name: string; text: string }[];
      }>(`/api/templates/${encodeURIComponent(which)}`);
      onSaved(answer.templates);
      await reload();
      notify(`Deleted ${which}. Anything using it keeps its own copy.`);
    } catch (failure) {
      notify(messageOf(failure), 'bad');
    }
  };

  return (
    <Section title="Saved text lines">
      <p className="hint">
        The line above each card. Follows and kinds of alert can start from
        these.
      </p>
      {templates.length > 0 && (
        <ul className="rows">
          {templates.map((each) => (
            <li key={each.name} className="row">
              <span className="row-main">
                <strong>{each.name}</strong>
                <code>{each.text}</code>
              </span>
              <span className="actions">
                <button
                  type="button"
                  onClick={() => {
                    setName(each.name);
                    setText(each.text);
                    input.current?.focus();
                  }}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className="danger"
                  onClick={() => void remove(each.name)}
                >
                  Delete
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <form
        className="text-line-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Field label="Name" problem={error?.about('name')}>
          {({ id }) => (
            <input
              id={id}
              value={name}
              maxLength={40}
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </Field>
        <Field
          label="Text line"
          problem={error?.about('text')}
          hint={
            <>
              Variables:{' '}
              {session.templateVariables.map((variable, index) => (
                <span key={variable.name}>
                  {index > 0 && ' '}
                  <button
                    type="button"
                    className="chip small"
                    title={variable.description}
                    onClick={() => setText(`${text}{${variable.name}}`)}
                  >
                    {`{${variable.name}}`}
                  </button>
                </span>
              ))}
            </>
          }
        >
          {({ id, describedBy }) => (
            <textarea
              id={id}
              ref={input}
              rows={2}
              aria-describedby={describedBy}
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
          )}
        </Field>
        <button
          type="submit"
          className="primary"
          disabled={!name.trim() || !text.trim()}
        >
          Save text line
        </button>
      </form>
    </Section>
  );
}

function Backup() {
  const loaded = useLoad(() => api.get<Backups>('/api/backups'), []);
  const time = useTime();
  const [file, setFile] = useState<File>();
  /** What a confirm is open for: a nightly backup's name, or "upload". */
  const [asking, setAsking] = useState<string>();
  const [message, setMessage] = useState<{
    text: string;
    tone: 'ok' | 'bad';
  }>();
  const [busy, setBusy] = useState(false);

  useEffect(() => setAsking(undefined), [file]);

  const act = async (work: () => Promise<{ message: string }>) => {
    setBusy(true);
    try {
      const answer = await work();
      setMessage({
        text: `${answer.message} Reload this page in a minute.`,
        tone: 'ok',
      });
    } catch (error) {
      setMessage({ text: messageOf(error), tone: 'bad' });
    } finally {
      setBusy(false);
      setAsking(undefined);
    }
  };

  const backUpNow = async () => {
    setBusy(true);
    try {
      loaded.set(await api.post<Backups>('/api/backups'));
      setMessage({ text: 'Backed up.', tone: 'ok' });
    } catch (error) {
      setMessage({ text: messageOf(error), tone: 'bad' });
    } finally {
      setBusy(false);
    }
  };

  const confirm = (what: string, label: string, run: () => void) =>
    asking === what ? (
      <span
        className="inline confirm"
        role="group"
        aria-label="Confirm the restore"
      >
        Replace everything with {label}?
        <button type="button" className="danger" disabled={busy} onClick={run}>
          {busy ? 'Restoring…' : 'Restore'}
        </button>
        <button type="button" onClick={() => setAsking(undefined)}>
          Cancel
        </button>
      </span>
    ) : (
      <button
        type="button"
        aria-label={`Restore ${label}…`}
        onClick={() => setAsking(what)}
      >
        Restore…
      </button>
    );

  const backups = loaded.data;
  return (
    <Section title="Backup and restore">
      <p>
        A backup is the whole database: follows, settings, themes and history.
        {backups &&
          ` The bot makes one every night at ${backups.time} (${backups.timeZone}) and keeps the last ${backups.keep} on the server, in data/backups.`}
      </p>
      {loaded.error && (
        <ErrorNote error={loaded.error} retry={() => void loaded.reload()} />
      )}
      {backups?.last && !backups.last.ok && (
        <p className="notice bad">
          The backup on {time.when(backups.last.at)} failed:{' '}
          {backups.last.error ?? 'no reason given'}.
        </p>
      )}
      <p className="actions">
        <button type="button" disabled={busy} onClick={() => void backUpNow()}>
          Back up now
        </button>
        <a className="button" href="/api/backup" download>
          Download a backup
        </a>
      </p>
      {backups && backups.files.length > 0 && (
        <ul className="backups">
          {backups.files.map((each) => (
            <li key={each.name}>
              <span>
                <strong>{time.date(each.at)}</strong>{' '}
                <span className="muted">
                  {time.clock(each.at)} · {size(each.bytes)}
                </span>
              </span>
              <span className="actions">
                <a
                  className="button"
                  href={`/api/backups/${encodeURIComponent(each.name)}`}
                  download
                  aria-label={`Download the backup from ${time.date(each.at)}`}
                >
                  Download
                </a>
                {confirm(
                  each.name,
                  `the backup from ${time.date(each.at)}`,
                  () =>
                    void act(() =>
                      api.post<{ message: string }>(
                        `/api/backups/${encodeURIComponent(each.name)}/restore`,
                      ),
                    ),
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {backups && backups.files.length === 0 && (
        <p className="muted">
          No nightly backups yet. The first is made at {backups.time}.
        </p>
      )}
      <Field
        label="Restore from a file"
        hint="Replaces everything with the backup, then restarts the bot. The current data is kept beside it."
      >
        {({ id, describedBy }) => (
          <input
            id={id}
            type="file"
            accept=".sqlite,.db,application/vnd.sqlite3,application/octet-stream"
            aria-describedby={describedBy}
            onChange={(event) => setFile(event.target.files?.[0])}
          />
        )}
      </Field>
      {file &&
        confirm('upload', file.name, () => {
          void act(() => api.upload<{ message: string }>('/api/restore', file));
        })}
      {message && (
        <p className={`notice ${message.tone}`} role="status">
          {message.text}
        </p>
      )}
    </Section>
  );
}

function size(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
