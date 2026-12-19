// The player sheet's arrival and departure on a phone, as iOS presents a card: the sheet rises over the page you were on
// while that page recedes behind it, and on the way out the page comes forward again. The player is its own route, so
// the page behind is gone once it opens; the View Transitions API keeps a picture of it for the move. The CSS is in
// app.css (keyed on data-sheet on the root); the sheet names itself `player-sheet` in NowPlaying.module.css.
//
// Without the API (an older browser), under reduced motion, or on a wide screen, the change just happens.

type Kind = 'present' | 'dismiss';

const PHONE = '(width < 40em)';
/** Longest the page is held still waiting for the new route to be drawn before the transition runs anyway. */
const WAIT_MS = 500;

function canAnimate(): boolean {
  return (
    typeof document !== 'undefined' &&
    typeof document.startViewTransition === 'function' &&
    matchMedia(PHONE).matches &&
    !matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/** The player sheet in the page (NowPlaying marks its root). */
const sheetShown = () => !!document.querySelector('[data-player-sheet]');

/**
 * Resolves once `ready` holds, or after `maxMs` at most. The router draws a new route in a React transition, a little
 * after the address changes, so the picture of the new page has to wait for it. Polled with timers, not animation
 * frames: the browser draws no frames while a view transition waits for its update.
 */
function until(ready: () => boolean, maxMs: number): Promise<void> {
  return new Promise((resolve) => {
    const end = performance.now() + maxMs;
    const check = () => (ready() || performance.now() > end ? resolve() : setTimeout(check, 16));
    check();
  });
}

function run(kind: Kind, go: () => void, ready: () => boolean): void {
  if (!canAnimate()) {
    go();
    return;
  }
  const root = document.documentElement;
  root.dataset.sheet = kind;
  try {
    const t = document.startViewTransition(() => {
      go();
      return until(ready, WAIT_MS);
    });
    // Left as "shown" while the sheet is up, so its own entrance (GrabSheet) doesn't play again once this ends.
    void t.finished.finally(() => {
      if (root.dataset.sheet !== kind) return;
      if (kind === 'present') root.dataset.sheet = 'shown';
      else delete root.dataset.sheet;
    });
  } catch {
    delete root.dataset.sheet;
    go();
  }
}

/** Opens the player with `go` (a navigation), rising over the current page. */
export function presentSheet(go: () => void): void {
  run('present', go, sheetShown);
}

/** Closes the player with `go` (a Back, or a navigation), sinking away as the page behind comes forward. */
export function dismissSheet(go: () => void): void {
  run('dismiss', go, () => !sheetShown());
}
