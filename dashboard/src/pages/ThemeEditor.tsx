import { useEffect, useRef, useState } from 'react';
import type {
  CardImage,
  Category,
  ThemeData,
  ThemeSummary,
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
} from '../components/ui.js';
import { Link, useRouter } from '../router.js';
import { useSession } from '../session.js';

// A custom theme's colours, fonts, corners, texture and layouts, with a live
// preview drawn by the bot's renderer (PLAN.md section 7, "Custom themes").

const COLOURS: [keyof ThemeData['colors'], string, string][] = [
  ['background', 'Background', ''],
  ['text', 'Title and text', ''],
  ['secondary', 'Facts', 'Facts and other secondary text'],
  ['accent', 'Label', 'The label above the title'],
  ['glow', 'Glow', 'Neon’s glow and frame'],
];
const ROLES: [keyof ThemeData['fonts'], string][] = [
  ['label', 'Label'],
  ['title', 'Title'],
  ['body', 'Names and subtitles'],
  ['facts', 'Facts'],
];
const LAYOUT_NAMES = {
  backdrop: 'Backdrop',
  screen: 'Screen',
  cover: 'Cover',
} as const;

export function ThemeEditor({ id }: { id: string }) {
  const { query } = useRouter();
  const themes = useLoad(() => api.get<ThemeSummary[]>('/api/themes'), []);
  if (themes.error)
    return (
      <ErrorNote error={themes.error} retry={() => void themes.reload()} />
    );
  if (!themes.data) return <Loading />;
  const creating = id === 'new';
  const base = themes.data.find(
    (theme) =>
      theme.id === (creating ? (query.get('from') ?? 'cinematic') : id),
  );
  if (!base || (!creating && !base.custom))
    return (
      <p>
        That theme isn’t there. <Link to="/themes">Back to themes</Link>
      </p>
    );
  const start: ThemeData = creating
    ? { ...base.data, name: copyName(base.name, themes.data) }
    : base.data;
  return <Editor id={creating ? null : id} start={start} basedOn={base.name} />;
}

function copyName(name: string, themes: ThemeSummary[]): string {
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? `${name} copy` : `${name} copy ${n}`;
    if (
      !themes.some(
        (theme) => theme.name.toLowerCase() === candidate.toLowerCase(),
      )
    )
      return candidate;
  }
}

function Editor({
  id,
  start,
  basedOn,
}: {
  id: string | null;
  start: ThemeData;
  basedOn: string;
}) {
  const { session, reload } = useSession();
  const { navigate } = useRouter();
  const [data, setData] = useState<ThemeData>(start);
  const [category, setCategory] = useState<Category>('shows');
  const [card, setCard] = useState<CardImage | null>();
  const [problem, setProblem] = useState<string>();
  const [notice, notify] = useNotice();
  const ticket = useRef(0);
  const key = JSON.stringify(data);

  useEffect(() => {
    const mine = ++ticket.current;
    const timer = window.setTimeout(() => {
      api
        .post<{ card: CardImage | null }>('/api/themes/preview', {
          data,
          category,
        })
        .then((answer) => {
          if (mine !== ticket.current) return;
          setCard(answer.card);
          setProblem(undefined);
        })
        .catch((error: unknown) => {
          if (mine === ticket.current) setProblem(messageOf(error));
        });
    }, 350);
    return () => window.clearTimeout(timer);
  }, [key, category]);

  const save = async () => {
    try {
      await api.post<{ id: string }>('/api/themes', { id, data });
      await reload();
      notify('Saved.');
      navigate('/themes');
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : messageOf(error));
    }
  };

  const colour = (name: keyof ThemeData['colors'], value: string) =>
    setData({ ...data, colors: { ...data.colors, [name]: value } });
  const font = (
    role: keyof ThemeData['fonts'],
    family: string,
    weight?: number,
  ) => {
    const choice = session.fontChoices.find((each) => each.family === family);
    const weights = choice?.weights ?? [400];
    const next =
      weight && weights.includes(weight) ? weight : (weights.at(-1) ?? 400);
    setData({
      ...data,
      fonts: { ...data.fonts, [role]: { family, weight: next } },
    });
  };

  return (
    <Page
      title={id ? `Edit ${start.name}` : 'New theme'}
      intro={`Based on ${basedOn}, which decides its shapes.`}
    >
      <div className="editor">
        <div className="editor-form">
          <Section title="Name">
            <Field label="Name">
              {({ id: fieldId }) => (
                <input
                  id={fieldId}
                  value={data.name}
                  maxLength={40}
                  onChange={(event) =>
                    setData({ ...data, name: event.target.value })
                  }
                />
              )}
            </Field>
          </Section>
          <Section title="Colours">
            {COLOURS.filter(
              ([name]) => name !== 'glow' || data.kind === 'neon',
            ).map(([name, label, hint]) => (
              <Field key={name} label={label} hint={hint || undefined}>
                {({ id: fieldId, describedBy }) => (
                  <span className="inline">
                    <input
                      type="color"
                      aria-label={`Pick the ${label.toLowerCase()} colour`}
                      value={data.colors[name] ?? '#000000'}
                      onChange={(event) =>
                        colour(name, event.target.value.toUpperCase())
                      }
                    />
                    <input
                      id={fieldId}
                      aria-describedby={describedBy}
                      className="short"
                      value={data.colors[name] ?? ''}
                      maxLength={7}
                      onChange={(event) => colour(name, event.target.value)}
                    />
                  </span>
                )}
              </Field>
            ))}
            <label className="check-row">
              <input
                type="checkbox"
                checked={data.accentFromArt}
                onChange={() =>
                  setData({ ...data, accentFromArt: !data.accentFromArt })
                }
              />
              Take the label colour from the artwork, made readable
            </label>
          </Section>
          <Section title="Fonts">
            {ROLES.map(([role, label]) => {
              const current = data.fonts[role];
              const weights =
                session.fontChoices.find(
                  (each) => each.family === current.family,
                )?.weights ?? [];
              return (
                <div key={role} className="font-row">
                  <Field label={`${label} font`}>
                    {({ id: fieldId }) => (
                      <select
                        id={fieldId}
                        value={current.family}
                        onChange={(event) => font(role, event.target.value)}
                      >
                        {session.fontChoices.map((choice) => (
                          <option key={choice.family} value={choice.family}>
                            {choice.family}
                          </option>
                        ))}
                      </select>
                    )}
                  </Field>
                  <Field label="Weight">
                    {({ id: fieldId }) => (
                      <select
                        id={fieldId}
                        value={current.weight}
                        onChange={(event) =>
                          font(role, current.family, Number(event.target.value))
                        }
                      >
                        {weights.map((weight) => (
                          <option key={weight} value={weight}>
                            {weight}
                          </option>
                        ))}
                      </select>
                    )}
                  </Field>
                </div>
              );
            })}
          </Section>
          <Section title="Corners and texture">
            <Field label={`Picture corners: ${data.corners} px`}>
              {({ id: fieldId }) => (
                <input
                  id={fieldId}
                  type="range"
                  min={0}
                  max={40}
                  value={data.corners}
                  onChange={(event) =>
                    setData({ ...data, corners: Number(event.target.value) })
                  }
                />
              )}
            </Field>
            <Field label={`Film grain: ${Math.round(data.grain * 100)}%`}>
              {({ id: fieldId }) => (
                <input
                  id={fieldId}
                  type="range"
                  min={0}
                  max={0.6}
                  step={0.02}
                  value={data.grain}
                  onChange={(event) =>
                    setData({ ...data, grain: Number(event.target.value) })
                  }
                />
              )}
            </Field>
          </Section>
          <Section title="Layouts">
            <p className="hint">
              Podcasts always use Cover, as Spotify asks. Patch notes and new
              versions use Plain.
            </p>
            {session.layoutCategories.map((each) => (
              <Field
                key={each}
                label={
                  session.categories.find((c) => c.id === each)?.name ?? each
                }
              >
                {({ id: fieldId }) => (
                  <select
                    id={fieldId}
                    value={data.layouts[each] ?? ''}
                    onChange={(event) => {
                      const layouts = { ...data.layouts };
                      if (event.target.value)
                        layouts[each] = event.target
                          .value as keyof typeof LAYOUT_NAMES;
                      else delete layouts[each];
                      setData({ ...data, layouts });
                    }}
                  >
                    <option value="">The usual</option>
                    {Object.entries(LAYOUT_NAMES).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
            ))}
          </Section>
        </div>
        <aside className="editor-preview" aria-label="Preview">
          <div className="preview-sticky">
            <h2>Preview</h2>
            <Field label="Sample">
              {({ id: fieldId }) => (
                <select
                  id={fieldId}
                  value={category}
                  onChange={(event) =>
                    setCategory(event.target.value as Category)
                  }
                >
                  {session.categories.map((each) => (
                    <option key={each.id} value={each.id}>
                      {each.name}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            {card ? (
              <img
                className="sample"
                src={card.url}
                alt={card.alt}
                width={card.width}
                height={card.height}
              />
            ) : card === null ? (
              <p className="empty">Cards aren’t drawn in this copy.</p>
            ) : (
              <Loading what="Drawing" />
            )}
            {problem && (
              <p className="problem" role="alert">
                {problem}
              </p>
            )}
            <div className="actions">
              <button
                type="button"
                className="primary"
                onClick={() => void save()}
              >
                Save theme
              </button>
              <Link className="button" to="/themes">
                Cancel
              </Link>
            </div>
            {notice}
          </div>
        </aside>
      </div>
    </Page>
  );
}
