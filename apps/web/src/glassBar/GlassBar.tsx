import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { withLibrary } from '../api/people';
import { usePlayer } from '../player/engine';
import { useGlassBar, type GlassBarPlugin, type GlassTab } from './state';
import { useOpenPlayer, usePlayerRoute } from '../player/playerCard';

/** Where each native tab goes. Settings is the app's, not the library's: no library in its address. */
const TAB_PATHS: Record<Exclude<GlassTab, 'search' | 'none'>, string> = {
  library: '/',
  series: '/series',
  history: '/history',
  settings: '/settings',
};
const isTab = (key: unknown): key is keyof typeof TAB_PATHS => typeof key === 'string' && key in TAB_PATHS;

/** The native tab a route sits under. Authors and Narrators are inside Library here; detail pages have none. */
export function glassTabFor(pathname: string): GlassTab {
  if (['/', '/collections', '/playlists', '/authors', '/narrators'].includes(pathname)) return 'library';
  if (pathname === '/series') return 'series';
  if (pathname === '/settings') return 'settings';
  if (pathname === '/history' || pathname.startsWith('/history/')) return 'history';
  return 'none';
}

/** Types into a field with the on-screen keyboard: text boxes and the like, not checkboxes or buttons. */
export const TYPES_TEXT =
  'textarea, [contenteditable="true"], input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"], [type="range"], [type="file"], [type="color"])';

/** A modal <dialog> is open: Dialog, Sheet and GrabSheet are all one, opened with showModal(). */
function useModalOpen(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const check = () => setOpen(!!document.querySelector('dialog[open]'));
    check();
    // Dialogs are portalled straight into <body>, and gain `open` when shown.
    // Two observers: a second observe() of the same node would replace the first one's options.
    const added = new MutationObserver(check);
    const shown = new MutationObserver(check);
    added.observe(document.body, { childList: true });
    shown.observe(document.body, { attributes: true, attributeFilter: ['open'], subtree: true });
    return () => (added.disconnect(), shown.disconnect());
  }, []);
  return open;
}

const isField = (t: EventTarget | null) => t instanceof Element && t.matches(TYPES_TEXT);

/** A text field has focus, so the on-screen keyboard is up (also true with a hardware keyboard: the bar steps aside). */
function useKeyboardOpen(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onIn = (e: FocusEvent) => setOpen(isField(e.target));
    const onOut = (e: FocusEvent) => setOpen(isField(e.relatedTarget));
    document.addEventListener('focusin', onIn);
    document.addEventListener('focusout', onOut);
    return () => {
      document.removeEventListener('focusin', onIn);
      document.removeEventListener('focusout', onOut);
    };
  }, []);
  // A field removed while focused (a search result opened, a sheet closed) may fire no focusout.
  useEffect(() => {
    if (!open) return;
    const removed = new MutationObserver(() => setOpen(isField(document.activeElement)));
    removed.observe(document.body, { childList: true, subtree: true });
    return () => removed.disconnect();
  }, [open]);
  return open;
}

/** Listens to the plugin's events; `handlers` is read fresh at each event. */
function useGlassEvents(bar: GlassBarPlugin, handlers: Record<string, (data: Record<string, unknown>) => void>) {
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  });
  useEffect(() => {
    const added = Object.keys(handlers).map((event) => bar.addListener(event, (d) => latest.current[event]?.(d)));
    return () => added.forEach((h) => void h.then((x) => x.remove()));
    // The set of events never changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bar]);
}

interface Props {
  libraryId: string | undefined;
  /** The frame's "/" shortcut: focuses the library's search box, going to the library first when needed. */
  onSearch: (reveal?: boolean) => void;
}

/**
 * Drives the iPhone app's native tab bar and mini player over the web view. Renders nothing; mounted in the frame, so the
 * bar is hidden on sign-in and Car mode (which have no frame) and when the frame goes away.
 */
export function GlassBar(props: Props) {
  const bar = useGlassBar();
  return bar && <Bar bar={bar} {...props} />;
}

function Bar({ bar, libraryId, onSearch }: Props & { bar: GlassBarPlugin }) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [searching, setSearching] = useState(false);
  const focusOnArrival = useRef(false);
  const latest = useRef({ pathname, libraryId, onSearch });
  useEffect(() => {
    latest.current = { pathname, libraryId, onSearch };
  });

  // The Search tab stays lit while the listener is in the library; leaving it (or choosing a tab) ends that.
  const [seenPath, setSeenPath] = useState(pathname);
  if (seenPath !== pathname) {
    setSeenPath(pathname);
    if (pathname !== '/') setSearching(false);
  }
  // iOS opens the keyboard only for a focus() made while handling the tap, and the library's box doesn't exist yet when
  // Search is tapped from another page. A stand-in field takes focus (and the keyboard) at once, and hands it over.
  const standIn = useRef<HTMLInputElement | null>(null);
  const dropStandIn = () => {
    standIn.current?.remove();
    standIn.current = null;
  };
  useEffect(() => {
    const field = standIn.current;
    if (pathname !== '/' || !focusOnArrival.current) return dropStandIn();
    focusOnArrival.current = false;
    latest.current.onSearch(true); // finds the box once the page has drawn it, so the stand-in must outlast this
    if (!field) return;
    const release = () => {
      document.removeEventListener('focusin', onFocus);
      clearTimeout(timer);
      if (standIn.current === field) dropStandIn();
    };
    const onFocus = (e: FocusEvent) => e.target !== field && release();
    document.addEventListener('focusin', onFocus);
    const timer = setTimeout(release, 2000);
  }, [pathname]);
  useEffect(() => dropStandIn, []);

  const tab = searching && pathname === '/' ? 'search' : glassTabFor(pathname);
  useEffect(() => void bar.setTab({ key: tab }).catch(() => undefined), [bar, tab]);

  const modal = useModalOpen();
  const keyboard = useKeyboardOpen();
  // Not over the player (a card on a phone, or its page): the address is the real one, not the page under the card.
  const visible = !usePlayerRoute().open && !modal && !keyboard;
  useEffect(() => void bar.setVisible({ visible }).catch(() => undefined), [bar, visible]);
  useEffect(() => () => void bar.setVisible({ visible: false }).catch(() => undefined), [bar]);

  useGlassEvents(bar, {
    tab: ({ key, again }) => {
      const { pathname, libraryId, onSearch } = latest.current;
      if (key === 'search') {
        setSearching(true);
        if (pathname === '/') onSearch(true);
        else {
          focusOnArrival.current = true;
          const field = document.createElement('input');
          field.setAttribute('aria-hidden', 'true');
          field.tabIndex = -1;
          field.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;font-size:16px';
          document.body.append(field);
          field.focus({ preventScroll: true });
          standIn.current = field;
          void navigate(withLibrary('/', libraryId));
        }
        return;
      }
      if (!isTab(key)) return;
      setSearching(false);
      const path = TAB_PATHS[key];
      // The tab you are on, tapped again: the top of its list, or back to it from a section or detail page.
      if (again === true && pathname === path) {
        const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
        window.scrollTo({ top: 0, behavior: calm ? 'auto' : 'smooth' });
      } else void navigate(key === 'settings' ? path : withLibrary(path, libraryId));
    },
  });

  return <NowPlayingSync bar={bar} />;
}

/** What the native mini player shows, sent when it changes (not with the position). Its own component, so the rest
 * of the bar doesn't re-render with the player. */
function NowPlayingSync({ bar }: { bar: GlassBarPlugin }) {
  const p = usePlayer();
  const open = useOpenPlayer();
  const book = p.item;
  const title = book?.title;
  const subtitle = p.chapters[p.chapterIndex]?.title ?? '';
  // A copy on the device (a blob) means nothing to the native side.
  const coverUrl = book && /^(blob|data):/.test(book.coverUrl) ? '' : (book?.coverUrl ?? '');
  const playing = p.status === 'playing';
  const busy = p.status === 'loading';
  const skipBack = p.skipBack;
  useEffect(() => {
    const now = title === undefined ? {} : { title, subtitle, coverUrl, playing, busy, skipBack };
    void bar.setNowPlaying(now).catch(() => undefined);
  }, [bar, title, subtitle, coverUrl, playing, busy, skipBack]);

  useGlassEvents(bar, {
    open,
    togglePlay: () => p.toggle(),
    skipBack: () => p.skip(-1),
  });
  return null;
}
