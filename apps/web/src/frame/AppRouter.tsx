import { startTransition, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Router, UNSAFE_createBrowserHistory, type Location } from 'react-router';
import { PHONE } from '../player/playerCard';
import { navDirection } from './navTransition';

type History = ReturnType<typeof UNSAFE_createBrowserHistory>;
type Update = { action: 'PUSH' | 'POP' | 'REPLACE'; location: Location };

/**
 * react-router's BrowserRouter, plus iOS-style page transitions on a phone (frame/navTransition.ts). The new page is
 * rendered inside a view transition, so the browser keeps a picture of the old page to slide away; app.css draws it.
 * Everywhere else, and with reduced motion or no View Transitions, it is exactly BrowserRouter.
 */
export function AppRouter({ children }: { children: ReactNode }) {
  const [history] = useState<History>(() => UNSAFE_createBrowserHistory({ v5Compat: true }));
  const [state, setState] = useState<Update>({ action: history.action, location: history.location });
  const current = useRef(state.location.pathname);

  useLayoutEffect(
    () =>
      history.listen((next: Update) => {
        const from = current.current;
        current.current = next.location.pathname;
        const dir = navDirection(next.action, from, next.location.pathname);
        const root = document.documentElement;
        const canSlide =
          dir !== null &&
          typeof document.startViewTransition === 'function' &&
          matchMedia(PHONE).matches &&
          !matchMedia('(prefers-reduced-motion: reduce)').matches &&
          document.visibilityState === 'visible';
        if (!canSlide) return startTransition(() => setState(next));
        root.dataset.nav = dir;
        const t = document.startViewTransition(() => flushSync(() => setState(next)));
        void t.finished.finally(() => {
          if (root.dataset.nav === dir) delete root.dataset.nav;
        });
      }),
    [history]
  );

  return (
    <Router location={state.location} navigationType={state.action as never} navigator={history}>
      {children}
    </Router>
  );
}
