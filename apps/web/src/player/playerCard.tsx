// The player on a phone is a card over the page you opened it from, as Apple Music's is: that page stays mounted
// underneath (scrolled where it was, smaller and dimmed), and pulling the card down brings it forward again. The player
// keeps its own address (/now-playing) so Back closes it; the page under it rides along in the history entry's state.
//
// On a wider screen the player is a page of its own, as before.
import { createContext, useContext, type ReactNode } from 'react';
import { useLocation, useNavigate, type Location } from 'react-router';
import { useMediaQuery } from '@joepittsy/ui';

export const PLAYER_PATH = '/now-playing';
/** A phone: the player is a card. The same breakpoint the ui components use for touch sizing. */
export const PHONE = '(width < 40em)';

/** What a history entry for the player carries: the page it was opened over. */
interface PlayerState {
  below?: Pick<Location, 'pathname' | 'search' | 'hash'> & { state?: unknown };
}

export interface PlayerRoute {
  /** The address is the player's. */
  open: boolean;
  /** …and it is drawn as a card over `below`, which is what the routes render. */
  card: boolean;
  /** The page the routes render: the one under the card, or simply where the address is. */
  below: Location | NonNullable<PlayerState['below']>;
}

const Ctx = createContext<PlayerRoute | null>(null);

/** Works out, from the address, whether the player is a card and what is under it. Provided once, above the routes. */
export function PlayerRouteProvider({ children }: { children: ReactNode }) {
  const location = useLocation();
  const phone = useMediaQuery(PHONE);
  const open = location.pathname === PLAYER_PATH;
  const card = open && phone;
  // Opened from an address (a reload, a link): the library is under it.
  const below = card
    ? ((location.state as PlayerState | null)?.below ?? { pathname: '/', search: '', hash: '' })
    : location;
  return <Ctx.Provider value={{ open, card, below }}>{children}</Ctx.Provider>;
}

/**
 * Where the player is, from the real address. Inside the routes `useLocation` gives the page under the card, so
 * anything that must know the player is up (the glass bar, the frame) asks here.
 */
export function usePlayerRoute(): PlayerRoute {
  const real = useLocation();
  const v = useContext(Ctx);
  if (v) return v;
  // No provider (a screen rendered on its own, in a test): only the address to go on.
  const open = real.pathname === PLAYER_PATH;
  return { open, card: false, below: real };
}

/** Opens the player over the page it is called from (the page stays under the card on a phone). */
export function useOpenPlayer(): () => void {
  const navigate = useNavigate();
  const here = useLocation();
  return () => {
    if (here.pathname === PLAYER_PATH) return;
    const below = { pathname: here.pathname, search: here.search, hash: here.hash, state: here.state as unknown };
    void navigate(PLAYER_PATH, { state: { below } satisfies PlayerState });
  };
}
