import { useEffect, useRef } from 'react';
import { About } from './pages/About.js';
import { Activity } from './pages/Activity.js';
import { Connections } from './pages/Connections.js';
import { FollowEditor } from './pages/FollowEditor.js';
import { Follows } from './pages/Follows.js';
import { Home } from './pages/Home.js';
import { RobRun } from './pages/RobRun.js';
import { Settings } from './pages/Settings.js';
import { ThemeEditor } from './pages/ThemeEditor.js';
import { Themes } from './pages/Themes.js';
import { Link, useRouter } from './router.js';
import { useSession } from './session.js';

const NAV = [
  { to: '/', label: 'Home' },
  { to: '/follows', label: 'Follows' },
  { to: '/activity', label: 'Activity' },
  { to: '/robrun', label: 'Rob Run' },
  { to: '/themes', label: 'Themes' },
  { to: '/connections', label: 'Connections' },
  { to: '/settings', label: 'Settings' },
  { to: '/about', label: 'About' },
];

export function App() {
  const { path } = useRouter();
  const { session } = useSession();
  const main = useRef<HTMLElement>(null);
  const first = useRef(true);

  // After moving to another page, focus its content, as a page load would.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    main.current?.focus();
  }, [path]);

  return (
    <div className="shell">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="top">
        <Link to="/" className="brand" aria-label="AK Notifier, home">
          <img src="/favicon.svg" alt="" width="32" height="32" />
          AK Notifier
        </Link>
        <nav aria-label="Pages">
          <ul>
            {NAV.map((item) => (
              <li key={item.to}>
                <Link to={item.to}>{item.label}</Link>
              </li>
            ))}
          </ul>
        </nav>
      </header>
      <main id="main" ref={main} tabIndex={-1}>
        <Route path={path} />
      </main>
      <footer className="foot">
        <span>Version {session.version}</span>
        <span>Times in {session.timeZone}</span>
      </footer>
    </div>
  );
}

function Route({ path }: { path: string }) {
  if (path === '/') return <Home />;
  if (path === '/follows') return <Follows />;
  const follow = /^\/follows\/(\d+)$/.exec(path);
  if (follow?.[1])
    return <FollowEditor key={follow[1]} id={Number(follow[1])} />;
  if (path === '/themes') return <Themes />;
  const theme = /^\/themes\/([\w-]+)$/.exec(path);
  if (theme?.[1]) return <ThemeEditor key={theme[1]} id={theme[1]} />;
  if (path === '/activity') return <Activity />;
  if (path === '/robrun') return <RobRun />;
  if (path === '/connections') return <Connections />;
  if (path === '/settings') return <Settings />;
  if (path === '/about') return <About />;
  return (
    <>
      <h1>Not found</h1>
      <p>
        There’s no page here. <Link to="/">Go home</Link>.
      </p>
    </>
  );
}
