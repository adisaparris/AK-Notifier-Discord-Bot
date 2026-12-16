import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useState,
} from 'react';
import type { Session } from '../../src/web/api-types.js';
import { api, messageOf } from './api.js';

// What the whole app needs once: menus' lists, and its own look. The
// dashboard takes the server's default theme, unless Settings picks one.

interface SessionState {
  session: Session;
  reload: () => Promise<void>;
}

const SessionContext = createContext<SessionState | undefined>(undefined);

export function useSession(): SessionState {
  const state = useContext(SessionContext);
  if (!state) throw new Error('No session');
  return state;
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session>();
  const [problem, setProblem] = useState<string>();
  const reload = useCallback(async () => {
    try {
      const next = await api.get<Session>('/api/session');
      applyTheme(next);
      setSession(next);
      setProblem(undefined);
    } catch (error) {
      setProblem(messageOf(error));
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  if (problem && !session)
    return (
      <main className="boot" id="main">
        <h1>AK Notifier</h1>
        <p role="alert">{problem}</p>
        <button type="button" onClick={() => void reload()}>
          Try again
        </button>
      </main>
    );
  if (!session)
    return (
      <main className="boot" id="main" aria-busy="true">
        <p>Loading…</p>
      </main>
    );
  return (
    <SessionContext value={{ session, reload }}>{children}</SessionContext>
  );
}

/** The theme's colours, fonts and corners as CSS variables. */
function applyTheme(session: Session): void {
  const { theme } = session;
  const root = document.documentElement;
  const set = (name: string, value: string) =>
    root.style.setProperty(name, value);
  set('--bg', theme.colors.background);
  set('--text', theme.colors.text);
  set('--muted', theme.colors.secondary);
  set('--accent', theme.colors.accent);
  set('--glow', theme.colors.glow ?? theme.colors.accent);
  set('--radius', `${Math.min(14, Math.max(4, theme.corners))}px`);
  const font = (role: { family: string; weight: number }, fallback: string) =>
    `"${role.family}", ${fallback}`;
  set('--font-title', font(theme.fonts.title, 'system-ui, sans-serif'));
  set('--font-label', font(theme.fonts.label, 'system-ui, sans-serif'));
  set('--font-body', font(theme.fonts.body, 'system-ui, sans-serif'));
  set('--weight-title', String(theme.fonts.title.weight));
  set('--weight-label', String(theme.fonts.label.weight));
  set('--weight-body', String(theme.fonts.body.weight));
  root.style.colorScheme = theme.scheme;
  root.dataset.scheme = theme.scheme;
  root.dataset.kind = theme.kind;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', theme.colors.background);

  let faces = document.getElementById('theme-fonts');
  if (!faces) {
    faces = document.createElement('style');
    faces.id = 'theme-fonts';
    document.head.append(faces);
  }
  faces.textContent = session.fonts
    .map(
      (face) =>
        `@font-face{font-family:"${face.family}";font-weight:${face.weight};font-display:swap;src:url("${face.url}") format("woff")}`,
    )
    .join('\n');
}
