import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';

/**
 * Hash-based router.
 *
 * The SPA lives under a single Next.js route (`/`), so all client-side
 * navigation uses the URL hash (`#/dashboard`, `#/workflows/<id>/editor`).
 * This survives full page reloads and deep links without needing any
 * additional server routes.
 */

interface RouterContextValue {
  pathname: string;
  search: string;
  navigate: (to: string, replace?: boolean) => void;
}

const RouterContext = createContext<RouterContextValue>({
  pathname: '/',
  search: '',
  navigate: () => {},
});

function readHashLocation(): { pathname: string; search: string } {
  const raw = window.location.hash || '';
  const withoutHash = raw.startsWith('#') ? raw.slice(1) : raw;
  if (!withoutHash || withoutHash === '/') {
    return { pathname: '/', search: '' };
  }
  try {
    const url = new URL(withoutHash, window.location.origin);
    return { pathname: url.pathname || '/', search: url.search || '' };
  } catch {
    return { pathname: '/', search: '' };
  }
}

export function RouterProvider({ children }: { children: React.ReactNode }) {
  const [loc, setLoc] = useState(() => readHashLocation());

  useEffect(() => {
    const sync = () => setLoc(readHashLocation());
    window.addEventListener('hashchange', sync);
    window.addEventListener('popstate', sync);
    return () => {
      window.removeEventListener('hashchange', sync);
      window.removeEventListener('popstate', sync);
    };
  }, []);

  const navigate = useCallback((to: string, replace = false) => {
    const url = new URL(to, window.location.origin);
    const target = `${url.pathname}${url.search}`;
    if (replace) {
      window.history.replaceState({}, '', `#${target}`);
      setLoc({ pathname: url.pathname || '/', search: url.search || '' });
    } else {
      // Setting location.hash fires `hashchange` which updates state; set
      // state directly too so navigation is synchronous within a tick.
      if (window.location.hash === `#${target}`) {
        setLoc({ pathname: url.pathname || '/', search: url.search || '' });
      } else {
        window.location.hash = target;
      }
    }
  }, []);

  return (
    <RouterContext.Provider value={{ pathname: loc.pathname, search: loc.search, navigate }}>
      {children}
    </RouterContext.Provider>
  );
}

export function useRouter() {
  return useContext(RouterContext);
}
