import {
  type AnchorHTMLAttributes,
  createContext,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';

// A small router on the History API: each page has its own address, so the
// back button, reloads and bookmarks work.

interface Location {
  path: string;
  query: URLSearchParams;
}

interface Router extends Location {
  navigate: (to: string, options?: { replace?: boolean }) => void;
}

const RouterContext = createContext<Router | undefined>(undefined);

function current(): Location {
  return {
    path: window.location.pathname.replace(/\/+$/, '') || '/',
    query: new URLSearchParams(window.location.search),
  };
}

export function RouterProvider({ children }: { children: ReactNode }) {
  const [location, setLocation] = useState(current);
  useEffect(() => {
    const changed = () => setLocation(current());
    window.addEventListener('popstate', changed);
    return () => window.removeEventListener('popstate', changed);
  }, []);
  const navigate = useCallback(
    (to: string, options: { replace?: boolean } = {}) => {
      if (options.replace) window.history.replaceState(null, '', to);
      else window.history.pushState(null, '', to);
      setLocation(current());
      window.scrollTo({ top: 0 });
    },
    [],
  );
  const value = useMemo(
    () => ({ ...location, navigate }),
    [location, navigate],
  );
  return <RouterContext value={value}>{children}</RouterContext>;
}

export function useRouter(): Router {
  const router = useContext(RouterContext);
  if (!router) throw new Error('No router');
  return router;
}

/** A link inside the app: a real link, so it opens in a new tab with a modifier key. */
export function Link({
  to,
  children,
  ...rest
}: {
  to: string;
  children: ReactNode;
} & AnchorHTMLAttributes<HTMLAnchorElement>) {
  const { navigate, path } = useRouter();
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    rest.onClick?.(event);
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    navigate(to);
  };
  const here =
    to === '/' ? path === '/' : path === to || path.startsWith(`${to}/`);
  return (
    <a
      href={to}
      {...rest}
      onClick={onClick}
      aria-current={here ? 'page' : undefined}
    >
      {children}
    </a>
  );
}
