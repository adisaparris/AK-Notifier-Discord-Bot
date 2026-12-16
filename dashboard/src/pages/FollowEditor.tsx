import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  ButtonKind,
  CardSize,
  DeliveryMode,
  FollowDetail,
  FollowDraft,
  MessagePreview,
} from '../../../src/web/api-types.js';
import { api, ApiError, messageOf } from '../api.js';
import { DiscordPreview } from '../components/DiscordPreview.js';
import {
  ErrorNote,
  Field,
  Inherited,
  Loading,
  Page,
  Section,
  useLoad,
  useNotice,
  useTime,
} from '../components/ui.js';
import { Link } from '../router.js';
import { useSession } from '../session.js';

// One follow's settings beside a live preview of its Discord message
// (PLAN.md section 8). The preview is drawn by the bot's own renderer from
// the unsaved settings, so it is what will post.

const DELAY_LABEL = (minutes: number) =>
  minutes === 0
    ? 'Send at once'
    : minutes < 60
      ? `Wait ${minutes} minutes`
      : `Wait ${minutes / 60} ${minutes === 60 ? 'hour' : 'hours'}`;

export function FollowEditor({ id }: { id: number }) {
  const detail = useLoad(
    () => api.get<FollowDetail>(`/api/follows/${id}`),
    [id],
  );
  if (detail.error)
    return (
      <ErrorNote error={detail.error} retry={() => void detail.reload()} />
    );
  if (!detail.data) return <Loading />;
  return <Editor detail={detail.data} onSaved={detail.set} />;
}

function Editor({
  detail,
  onSaved,
}: {
  detail: FollowDetail;
  onSaved: (detail: FollowDetail) => void;
}) {
  const { session } = useSession();
  const time = useTime();
  const [draft, setDraft] = useState<FollowDraft>({});
  const [problems, setProblems] = useState<ApiError>();
  const [preview, setPreview] = useState<MessagePreview>();
  const [previewProblem, setPreviewProblem] = useState<string>();
  const [drawing, setDrawing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, notify] = useNotice();
  const { item, settings, inherited, filterSpec } = detail;

  // What the form shows: saved settings with the unsaved changes on top.
  const value = {
    ...settings,
    ...draft,
    filters: { ...settings.filters, ...draft.filters },
  };
  const dirty = Object.keys(draft).length > 0;
  const change = (next: FollowDraft) =>
    setDraft((current) => ({ ...current, ...next }));
  const changeFilter = (key: string, next: unknown) =>
    setDraft((current) => ({
      ...current,
      filters: { ...current.filters, [key]: next },
    }));

  // The live preview, redrawn a moment after each change.
  const ticket = useRef(0);
  const draftKey = JSON.stringify(draft);
  useEffect(() => {
    const mine = ++ticket.current;
    setDrawing(true);
    const timer = window.setTimeout(() => {
      api
        .post<MessagePreview>(`/api/follows/${item.id}/preview`, draft)
        .then((next) => {
          if (mine !== ticket.current) return;
          setPreview(next);
          setPreviewProblem(undefined);
          setProblems(undefined);
        })
        .catch((error: unknown) => {
          if (mine !== ticket.current) return;
          if (error instanceof ApiError && error.status === 400)
            setProblems(error);
          else setPreviewProblem(messageOf(error));
        })
        .finally(() => {
          if (mine === ticket.current) setDrawing(false);
        });
    }, 350);
    return () => window.clearTimeout(timer);
  }, [draftKey, item.id]);

  // Leaving with unsaved changes asks first.
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const save = async () => {
    setSaving(true);
    try {
      const saved = await api.patch<FollowDetail>(
        `/api/follows/${item.id}`,
        draft,
      );
      setDraft({});
      setProblems(undefined);
      onSaved(saved);
      notify('Saved. The next alert looks like the preview.');
    } catch (error) {
      if (error instanceof ApiError) setProblems(error);
      notify(messageOf(error), 'bad');
    } finally {
      setSaving(false);
    }
  };

  const sendTest = async () => {
    try {
      await api.post(`/api/follows/${item.id}/test`, draft);
      notify('Sent to your Discord DMs.');
    } catch (error) {
      notify(messageOf(error), 'bad');
    }
  };

  const names = useMemo(
    () => new Map(item.people.map((person) => [person.id, person.name])),
    [item.people],
  );
  const themeName = (themeId: string | null) =>
    session.themes.find((theme) => theme.id === themeId)?.name ?? themeId;
  const filters = value.filters;
  const words = (key: 'include' | 'exclude') =>
    Array.isArray(filters[key]) ? (filters[key] as string[]).join(', ') : '';
  const [forms, setForms] = useState<Record<string, Record<string, string>>>(
    {},
  );

  return (
    <Page
      title={item.title}
      intro={
        <>
          {item.providerLabel} in #{item.channel.name}. Added by{' '}
          {item.createdBy.name}.{' '}
          <Link to={`/activity?follow=${item.id}`}>Its activity</Link>
        </>
      }
    >
      <div className="editor">
        <div className="editor-form">
          <Section title="Where">
            <Field label="Channel" problem={problems?.about('channelId')}>
              {({ id, describedBy }) => (
                <select
                  id={id}
                  aria-describedby={describedBy}
                  value={value.channelId}
                  onChange={(event) =>
                    change({ channelId: event.target.value })
                  }
                >
                  {session.channels.map((channel) => (
                    <option key={channel.id} value={channel.id}>
                      #{channel.name}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          </Section>

          <Section title="Look">
            <Field
              label="Theme"
              problem={problems?.about('theme')}
              tag={
                <Inherited
                  what="theme"
                  changed={value.theme !== null}
                  from={inherited.theme.from}
                  onReset={() => change({ theme: null })}
                />
              }
            >
              {({ id, describedBy }) => (
                <select
                  id={id}
                  aria-describedby={describedBy}
                  value={value.theme ?? ''}
                  onChange={(event) =>
                    change({ theme: event.target.value || null })
                  }
                >
                  <option value="">
                    Inherited: {inherited.theme.value.name}
                  </option>
                  {session.themes.map((theme) => (
                    <option key={theme.id} value={theme.id}>
                      {theme.name}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field
              label="Card"
              problem={problems?.about('cardSize')}
              tag={
                <Inherited
                  what="card size"
                  changed={value.cardSize !== null}
                  from={inherited.cardSize.from}
                  onReset={() => change({ cardSize: null })}
                />
              }
            >
              {({ id, describedBy }) => (
                <select
                  id={id}
                  aria-describedby={describedBy}
                  value={value.cardSize ?? ''}
                  onChange={(event) =>
                    change({
                      cardSize: (event.target.value || null) as CardSize | null,
                    })
                  }
                >
                  <option value="">
                    Inherited:{' '}
                    {
                      session.cardSizes.find(
                        (size) => size.id === inherited.cardSize.value,
                      )?.label
                    }
                  </option>
                  {session.cardSizes.map((size) => (
                    <option key={size.id} value={size.id}>
                      {size.label}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field
              label="Label colour"
              hint="The colour of the label above the title. Empty: the theme’s."
              problem={problems?.about('accent')}
              tag={
                value.accent ? (
                  <Inherited
                    what="label colour"
                    changed
                    from="follow"
                    onReset={() => change({ accent: null })}
                  />
                ) : (
                  <span className="tag inherited">The theme’s</span>
                )
              }
            >
              {({ id, describedBy }) => (
                <span className="inline">
                  <input
                    type="color"
                    aria-label="Pick a label colour"
                    value={
                      /^#[0-9a-f]{6}$/i.test(value.accent ?? '')
                        ? (value.accent ?? '')
                        : '#ffb65c'
                    }
                    onChange={(event) =>
                      change({ accent: event.target.value.toUpperCase() })
                    }
                  />
                  <input
                    id={id}
                    aria-describedby={describedBy}
                    className="short"
                    value={value.accent ?? ''}
                    placeholder="#FFB65C"
                    maxLength={7}
                    onChange={(event) =>
                      change({ accent: event.target.value || null })
                    }
                  />
                </span>
              )}
            </Field>
            <fieldset className="field">
              <legend className="field-label">
                Buttons under the alert{' '}
                <Inherited
                  what="buttons"
                  changed={value.buttons !== null}
                  from={inherited.buttons.from}
                  onReset={() => change({ buttons: null })}
                />
              </legend>
              {session.buttons.map((kind) => {
                const shown = value.buttons ?? inherited.buttons.value;
                return (
                  <label key={kind.id} className="check-row">
                    <input
                      type="checkbox"
                      checked={shown.includes(kind.id)}
                      onChange={() =>
                        change({
                          buttons: shown.includes(kind.id)
                            ? shown.filter((each) => each !== kind.id)
                            : ([...shown, kind.id] as ButtonKind[]),
                        })
                      }
                    />
                    {kind.label}
                  </label>
                );
              })}
            </fieldset>
            <TemplateField
              value={value.textTemplate}
              inherited={inherited.template}
              problem={problems?.about('textTemplate')}
              onChange={(textTemplate) => change({ textTemplate })}
            />
          </Section>

          <Section title="Delivery">
            <fieldset className="field">
              <legend className="field-label">How alerts arrive</legend>
              {(
                [
                  ['instant', 'As it happens'],
                  ['daily', 'In the daily digest'],
                  ['weekly', 'In the weekly digest'],
                ] as [DeliveryMode, string][]
              ).map(([mode, label]) => (
                <label key={mode} className="check-row">
                  <input
                    type="radio"
                    name="delivery"
                    checked={value.deliveryMode === mode}
                    onChange={() => change({ deliveryMode: mode })}
                  />
                  {label}
                </label>
              ))}
            </fieldset>
            {value.deliveryMode === 'instant' && (
              <Field label="Delay" problem={problems?.about('delayMinutes')}>
                {({ id, describedBy }) => (
                  <select
                    id={id}
                    aria-describedby={describedBy}
                    value={value.delayMinutes}
                    onChange={(event) =>
                      change({ delayMinutes: Number(event.target.value) })
                    }
                  >
                    {[...new Set([...session.delays, value.delayMinutes])]
                      .sort((a, b) => a - b)
                      .map((minutes) => (
                        <option key={minutes} value={minutes}>
                          {DELAY_LABEL(minutes)}
                        </option>
                      ))}
                  </select>
                )}
              </Field>
            )}
          </Section>

          <Section title="Filters">
            {problems?.about('filters') && (
              <p className="problem">{problems.about('filters')}</p>
            )}
            {filterSpec.toggles.length > 0 && (
              <fieldset className="field">
                <legend className="field-label">Alerts for</legend>
                {filterSpec.toggles.map((toggle) => (
                  <label key={toggle.key} className="check-row">
                    <input
                      type="checkbox"
                      checked={filters[toggle.key] === true}
                      onChange={() =>
                        changeFilter(toggle.key, filters[toggle.key] !== true)
                      }
                    />
                    <span>
                      {toggle.label}
                      {toggle.description && (
                        <small> · {toggle.description}</small>
                      )}
                    </span>
                  </label>
                ))}
              </fieldset>
            )}
            {filterSpec.choices.map((choice) => (
              <Field key={choice.key} label={choice.label}>
                {({ id }) =>
                  'dropTime' in choice ? (
                    <select
                      id={id}
                      value={
                        typeof filters[choice.key] === 'string'
                          ? (filters[choice.key] as string)
                          : ''
                      }
                      onChange={(event) =>
                        changeFilter(choice.key, event.target.value || null)
                      }
                    >
                      <option value="">The server’s drop time</option>
                      {Array.from(
                        { length: 24 },
                        (_, hour) => `${String(hour).padStart(2, '0')}:00`,
                      ).map((clock) => (
                        <option key={clock} value={clock}>
                          {clock}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <select
                      id={id}
                      value={scalar(filters[choice.key])}
                      onChange={(event) =>
                        changeFilter(choice.key, event.target.value)
                      }
                    >
                      {choice.options.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  )
                }
              </Field>
            ))}
            {filterSpec.sets.map((set) => {
              const chosen = Array.isArray(filters[set.key])
                ? (filters[set.key] as string[])
                : [];
              return (
                <fieldset key={set.key} className="field">
                  <legend className="field-label">
                    {set.label}{' '}
                    <small>(none picked: {set.none.toLowerCase()})</small>
                  </legend>
                  <div className="check-grid">
                    {set.options.map((option) => (
                      <label key={option.value} className="check-row">
                        <input
                          type="checkbox"
                          checked={chosen.includes(option.value)}
                          onChange={() =>
                            changeFilter(
                              set.key,
                              chosen.includes(option.value)
                                ? chosen.filter((each) => each !== option.value)
                                : [...chosen, option.value],
                            )
                          }
                        />
                        {option.label}
                      </label>
                    ))}
                  </div>
                </fieldset>
              );
            })}
            {filterSpec.minLength && (
              <Field label="Shortest video">
                {({ id }) => (
                  <select
                    id={id}
                    value={Number(filters.minMinutes ?? 0)}
                    onChange={(event) =>
                      changeFilter('minMinutes', Number(event.target.value))
                    }
                  >
                    {[0, 1, 2, 5, 10, 20, 30, 60].map((minutes) => (
                      <option key={minutes} value={minutes}>
                        {minutes === 0
                          ? 'Any length'
                          : `At least ${minutes} min`}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
            )}
            {filterSpec.words && (
              <>
                <Field
                  label="Title must contain one of"
                  hint="Words or phrases, separated by commas."
                >
                  {({ id, describedBy }) => (
                    <input
                      id={id}
                      aria-describedby={describedBy}
                      defaultValue={words('include')}
                      onBlur={(event) =>
                        changeFilter('include', splitWords(event.target.value))
                      }
                    />
                  )}
                </Field>
                <Field label="Title must not contain">
                  {({ id }) => (
                    <input
                      id={id}
                      defaultValue={words('exclude')}
                      onBlur={(event) =>
                        changeFilter('exclude', splitWords(event.target.value))
                      }
                    />
                  )}
                </Field>
              </>
            )}
            {filterSpec.forms.map((form) => (
              <fieldset key={form.key} className="field">
                <legend className="field-label">{form.title}</legend>
                {form.fields.map((field) => (
                  <Field
                    key={field.key}
                    label={field.label}
                    hint={field.description}
                    problem={problems?.about(`forms.${form.key}`)}
                  >
                    {({ id, describedBy }) => {
                      const props = {
                        id,
                        'aria-describedby': describedBy,
                        maxLength: field.maxLength,
                        placeholder: field.placeholder,
                        defaultValue: form.values[field.key] ?? '',
                        onBlur: (event: { target: { value: string } }) => {
                          const next = {
                            ...forms,
                            [form.key]: {
                              ...form.values,
                              ...forms[form.key],
                              [field.key]: event.target.value,
                            },
                          };
                          setForms(next);
                          change({ forms: next });
                        },
                      };
                      return field.paragraph ? (
                        <textarea rows={3} {...props} />
                      ) : (
                        <input {...props} />
                      );
                    }}
                  </Field>
                ))}
              </fieldset>
            ))}
            {filterSpec.toggles.length +
              filterSpec.choices.length +
              filterSpec.sets.length +
              filterSpec.forms.length ===
              0 &&
              !filterSpec.words &&
              !filterSpec.minLength && (
                <p className="empty">This kind of source has no filters.</p>
              )}
          </Section>

          <Section title="People">
            {item.people.length === 0 ? (
              <p className="empty">Nobody is attached, so nobody is pinged.</p>
            ) : (
              <ul className="rows">
                {item.people.map((person) => (
                  <li key={person.id} className="row">
                    <span className="row-main">
                      <strong>{person.name}</strong>
                    </span>
                    <span className="row-meta">
                      {person.mode === 'ping'
                        ? 'Pinged'
                        : person.mode === 'dm'
                          ? 'Gets a DM'
                          : 'Silent'}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <p className="hint">
              Each person chooses ping, DM or silent with /me in Discord.
            </p>
          </Section>
        </div>

        <aside className="editor-preview" aria-label="Preview">
          <div className="preview-sticky">
            <h2>Preview</h2>
            {preview ? (
              <>
                <DiscordPreview
                  preview={preview}
                  names={names}
                  busy={drawing}
                />
                <p className="hint">
                  {drawing
                    ? 'Drawing…'
                    : `Its latest release: ${preview.release.title}, ${time.when(preview.release.at)}.`}
                  {value.deliveryMode !== 'instant' &&
                    ` Alerts wait for the ${value.deliveryMode} digest, which shows them together.`}
                  {value.theme === null &&
                    inherited.theme.value.name &&
                    ` Theme: ${themeName(inherited.theme.value.id)}.`}
                </p>
              </>
            ) : previewProblem ? (
              <p className="empty">{previewProblem}</p>
            ) : (
              <Loading what="Drawing" />
            )}
            <div className="actions">
              <button
                type="button"
                className="primary"
                disabled={!dirty || saving}
                onClick={() => void save()}
              >
                {saving ? 'Saving…' : 'Save'}
              </button>
              <button
                type="button"
                disabled={!session.canSend}
                onClick={() => void sendTest()}
              >
                Send test
              </button>
              <button
                type="button"
                disabled={!dirty}
                onClick={() => setDraft({})}
              >
                Discard changes
              </button>
            </div>
            <p className="hint">
              Send test sends this preview to your Discord DMs, pinging nobody.
            </p>
            {notice}
          </div>
        </aside>
      </div>
    </Page>
  );
}

function splitWords(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[,\n]/)
        .map((word) => word.trim())
        .filter(Boolean),
    ),
  ].slice(0, 20);
}

/** The text line, with its variables to insert and saved lines to start from. */
function TemplateField({
  value,
  inherited,
  problem,
  onChange,
}: {
  value: string | null;
  inherited: FollowDetail['inherited']['template'];
  problem: string | undefined;
  onChange: (text: string | null) => void;
}) {
  const { session } = useSession();
  const input = useRef<HTMLInputElement>(null);
  const insert = (variable: string) => {
    const field = input.current;
    const text = value ?? inherited.value ?? '{name}: {title}';
    const at = field?.selectionStart ?? text.length;
    const next = `${text.slice(0, at)}{${variable}}${text.slice(field?.selectionEnd ?? at)}`;
    onChange(next);
    window.requestAnimationFrame(() => {
      field?.focus();
      const caret = at + variable.length + 2;
      field?.setSelectionRange(caret, caret);
    });
  };
  return (
    <Field
      label="Text line"
      hint="What the phone’s lock screen shows. A variable with no value is left out, with what was around it."
      problem={problem}
      tag={
        <Inherited
          what="text line"
          changed={value !== null}
          from={inherited.from}
          onReset={() => onChange(null)}
        />
      }
    >
      {({ id, describedBy }) => (
        <>
          <input
            id={id}
            ref={input}
            aria-describedby={describedBy}
            value={value ?? ''}
            placeholder={inherited.value ?? '{name}: {title}'}
            maxLength={200}
            onChange={(event) => onChange(event.target.value || null)}
          />
          <div className="chips" role="group" aria-label="Insert a variable">
            {session.templateVariables.map((variable) => (
              <button
                key={variable.name}
                type="button"
                className="chip"
                title={variable.description}
                onClick={() => insert(variable.name)}
              >
                {`{${variable.name}}`}
              </button>
            ))}
          </div>
          <select
            aria-label="Start from a saved text line"
            value=""
            onChange={(event) =>
              event.target.value && onChange(event.target.value)
            }
          >
            <option value="">Start from a saved text line…</option>
            {[...session.savedTemplates, ...session.builtInTemplates].map(
              (template) => (
                <option key={template.name} value={template.text}>
                  {template.name}: {template.text}
                </option>
              ),
            )}
          </select>
        </>
      )}
    </Field>
  );
}

/** A filter's saved value as a menu value. */
function scalar(value: unknown): string {
  return typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
    ? String(value)
    : '';
}
