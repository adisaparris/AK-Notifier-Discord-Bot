import { useState } from 'react';
import type { CardImage, ThemeSummary } from '../../../src/web/api-types.js';
import { api, messageOf } from '../api.js';
import {
  ErrorNote,
  Field,
  Loading,
  Page,
  useLoad,
  useNotice,
} from '../components/ui.js';
import { Link, useRouter } from '../router.js';
import { useSession } from '../session.js';

// The theme gallery: every theme as a sample card of one kind of alert.
// Custom themes start as a copy of another, and open in the editor.

export function Themes() {
  const { session, reload } = useSession();
  const themes = useLoad(() => api.get<ThemeSummary[]>('/api/themes'), []);
  const [category, setCategory] = useState('shows');
  const [notice, notify] = useNotice();
  const { navigate } = useRouter();

  const remove = async (theme: ThemeSummary) => {
    try {
      const answer = await api.delete<{ themes: ThemeSummary[] }>(
        `/api/themes/${theme.id}`,
      );
      themes.set(answer.themes);
      await reload();
      notify(
        `Deleted ${theme.name}. What used it went back to the inherited theme.`,
      );
    } catch (error) {
      notify(messageOf(error), 'bad');
    }
  };

  return (
    <Page
      title="Themes"
      intro="Every theme, drawn by the bot’s own renderer. Duplicate one to make your own."
    >
      <div className="filters">
        <Field label="Show a sample of">
          {({ id }) => (
            <select
              id={id}
              value={category}
              onChange={(event) => setCategory(event.target.value)}
            >
              {session.categories.map((each) => (
                <option key={each.id} value={each.id}>
                  {each.name}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
      {notice}
      {themes.error ? (
        <ErrorNote error={themes.error} retry={() => void themes.reload()} />
      ) : !themes.data ? (
        <Loading />
      ) : (
        <ul className="gallery">
          {themes.data.map((theme) => (
            <li key={theme.id} className="theme-card">
              <Sample id={theme.id} category={category} name={theme.name} />
              <div className="theme-meta">
                <h2>{theme.name}</h2>
                <p>
                  {theme.custom ? 'Custom' : 'Built-in'} ·{' '}
                  {theme.usedBy === 0
                    ? 'not used'
                    : `used ${theme.usedBy} ${theme.usedBy === 1 ? 'time' : 'times'}`}
                </p>
                <div className="actions">
                  <button
                    type="button"
                    onClick={() => navigate(`/themes/new?from=${theme.id}`)}
                  >
                    Duplicate
                  </button>
                  {theme.custom && (
                    <>
                      <Link className="button" to={`/themes/${theme.id}`}>
                        Edit
                      </Link>
                      <DeleteButton
                        name={theme.name}
                        onDelete={() => void remove(theme)}
                      />
                    </>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}

function Sample({
  id,
  category,
  name,
}: {
  id: string;
  category: string;
  name: string;
}) {
  const sample = useLoad(
    () =>
      api.get<{ card: CardImage | null }>(
        `/api/themes/${id}/sample?category=${category}`,
      ),
    [id, category],
  );
  if (sample.data?.card)
    return (
      <img
        className="sample"
        src={sample.data.card.url}
        alt={`${name}: ${sample.data.card.alt}`}
        width={sample.data.card.width}
        height={sample.data.card.height}
        loading="lazy"
      />
    );
  return (
    <div className="sample blank" aria-hidden="true">
      {sample.loading ? 'Drawing…' : ''}
    </div>
  );
}

function DeleteButton({
  name,
  onDelete,
}: {
  name: string;
  onDelete: () => void;
}) {
  const [asking, setAsking] = useState(false);
  if (!asking)
    return (
      <button type="button" className="danger" onClick={() => setAsking(true)}>
        Delete…
      </button>
    );
  return (
    <span
      className="inline confirm"
      role="group"
      aria-label={`Confirm deleting ${name}`}
    >
      Delete {name}?
      <button type="button" className="danger" onClick={onDelete}>
        Delete
      </button>
      <button type="button" onClick={() => setAsking(false)}>
        Keep
      </button>
    </span>
  );
}
