// How a move between pages is drawn on a phone, as a UINavigationController pushes and pops: a page you open slides
// in from the right over the one you were on, which drifts a little left and dims; Back reverses it. Moves between the
// sections (Library, History, Settings…) don't slide, as switching tabs doesn't on iOS, and nor does the player, which
// is a card of its own (player/playerCard.tsx). The browser's or iOS's own back gesture already draws its slide, so a
// pop only animates when the app's own Back asked for one (markBack).
import { navTabFor } from '../api/people';
import { PLAYER_PATH } from '../player/playerCard';

export type NavDirection = 'forward' | 'back';

let backPending = false;

/** Call just before the app's own Back (navigate(-1)): that pop slides. */
export function markBack(): void {
  backPending = true;
}

const isSection = (pathname: string) => navTabFor(pathname) !== undefined;
const unslid = new Set([PLAYER_PATH, '/car']);

export function navDirection(action: 'PUSH' | 'POP' | 'REPLACE', from: string, to: string): NavDirection | null {
  const back = backPending;
  backPending = false;
  if (from === to || unslid.has(from) || unslid.has(to)) return null;
  if (action === 'POP') return back ? 'back' : null;
  if (action !== 'PUSH') return null;
  if (isSection(to)) return isSection(from) ? null : 'back';
  return 'forward';
}
