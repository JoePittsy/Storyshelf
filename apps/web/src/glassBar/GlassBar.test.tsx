// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, useLocation } from 'react-router';

const player = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  toggle: vi.fn(),
  skip: vi.fn(),
}));
vi.mock('../player/engine', () => ({
  usePlayer: () => ({ ...player.state, toggle: player.toggle, skip: player.skip }),
}));

import { GlassBar, glassTabFor } from './GlassBar';
import { setGlassBar, type GlassBarPlugin } from './state';

type Handler = (d: Record<string, unknown>) => void;

function fakePlugin() {
  const handlers = new Map<string, Handler>();
  const plugin = {
    isAvailable: vi.fn(async () => ({ available: true })),
    setTab: vi.fn(async () => {}),
    setVisible: vi.fn(async () => {}),
    setNowPlaying: vi.fn(async () => {}),
    addListener: vi.fn(async (event: string, cb: Handler) => {
      handlers.set(event, cb);
      return { remove: async () => void handlers.delete(event) };
    }),
  } satisfies GlassBarPlugin;
  const emit = (event: string, data: Record<string, unknown> = {}) => act(() => handlers.get(event)?.(data));
  return { plugin, emit, handlers };
}

const book = (over: Record<string, unknown> = {}) => ({
  item: { id: 'b1', title: 'A Book', author: 'Someone Example', coverUrl: 'https://abs.test/cover.jpg' },
  chapters: [{ title: 'One' }, { title: 'Two' }],
  chapterIndex: 0,
  status: 'paused',
  skipBack: 15,
  position: 1,
  ...over,
});

const Where = () => <p data-testid="at">{useLocation().pathname + useLocation().search}</p>;
const lastCall = (fn: { mock: { calls: unknown[][] } }) => fn.mock.calls.at(-1)?.[0];

function setup(at = '/', onSearch = vi.fn()) {
  const fake = fakePlugin();
  setGlassBar(fake.plugin);
  const ui = (
    <MemoryRouter initialEntries={[at]}>
      <GlassBar libraryId="lib1" onSearch={onSearch} />
      <Where />
      <Link to="/history/stats">stats</Link>
      <Link to="/book/b1">book</Link>
      <Link to="/now-playing">now</Link>
      <Link to="/series">series</Link>
    </MemoryRouter>
  );
  const view = render(ui);
  return { ...fake, ...view, onSearch, at: () => view.getByTestId('at').textContent };
}

beforeEach(() => {
  player.state = { item: null, chapters: [], chapterIndex: -1, status: 'idle', skipBack: 15 };
  player.toggle.mockClear();
  player.skip.mockClear();
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
  window.matchMedia = vi.fn(() => ({ matches: false })) as unknown as typeof window.matchMedia;
});
afterEach(() => {
  cleanup();
  setGlassBar(null);
  document.body.innerHTML = '';
});

describe('glassTabFor: the tab each route highlights', () => {
  it.each([
    ['/', 'library'],
    ['/collections', 'library'],
    ['/playlists', 'library'],
    ['/authors', 'library'],
    ['/narrators', 'library'],
    ['/series', 'series'],
    ['/history', 'history'],
    ['/history/stats', 'history'],
    ['/settings', 'settings'],
    ['/book/b1', 'none'],
    ['/series/s1', 'none'],
    ['/author/a1', 'none'],
    ['/now-playing', 'none'],
  ])('%s is %s', (path, key) => expect(glassTabFor(path)).toBe(key));
});

describe('GlassBar', () => {
  it('does nothing with no plugin', () => {
    const fake = fakePlugin();
    render(
      <MemoryRouter>
        <GlassBar libraryId="lib1" onSearch={() => {}} />
      </MemoryRouter>
    );
    expect(fake.plugin.setTab).not.toHaveBeenCalled();
    expect(fake.plugin.addListener).not.toHaveBeenCalled();
  });

  it('highlights the tab of the route, following links', async () => {
    const t = setup('/');
    await waitFor(() => expect(lastCall(t.plugin.setTab)).toEqual({ key: 'library' }));
    fireEvent.click(t.getByText('series'));
    await waitFor(() => expect(lastCall(t.plugin.setTab)).toEqual({ key: 'series' }));
    fireEvent.click(t.getByText('stats'));
    await waitFor(() => expect(lastCall(t.plugin.setTab)).toEqual({ key: 'history' }));
    fireEvent.click(t.getByText('book'));
    await waitFor(() => expect(lastCall(t.plugin.setTab)).toEqual({ key: 'none' }));
  });

  it('opens the tab asked for, keeping the library except for Settings', async () => {
    const t = setup('/');
    await waitFor(() => expect(t.handlers.has('tab')).toBe(true));
    t.emit('tab', { key: 'series', again: false });
    expect(t.at()).toBe('/series?library=lib1');
    t.emit('tab', { key: 'history', again: false });
    expect(t.at()).toBe('/history?library=lib1');
    t.emit('tab', { key: 'settings', again: false });
    expect(t.at()).toBe('/settings');
    t.emit('tab', { key: 'library', again: false });
    expect(t.at()).toBe('/?library=lib1');
  });

  it('goes to the top when the current tab is tapped again, and back to the list from a section', async () => {
    const t = setup('/series');
    await waitFor(() => expect(t.handlers.has('tab')).toBe(true));
    t.emit('tab', { key: 'series', again: true });
    expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
    expect(t.at()).toBe('/series');
    fireEvent.click(t.getByText('stats'));
    (window.scrollTo as ReturnType<typeof vi.fn>).mockClear();
    t.emit('tab', { key: 'history', again: true });
    expect(window.scrollTo).not.toHaveBeenCalled();
    expect(t.at()).toBe('/history?library=lib1');
  });

  it('Search focuses the box at once in the library, and goes there first from elsewhere', async () => {
    const inLibrary = setup('/');
    await waitFor(() => expect(inLibrary.handlers.has('tab')).toBe(true));
    inLibrary.emit('tab', { key: 'search', again: false });
    expect(inLibrary.onSearch).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(lastCall(inLibrary.plugin.setTab)).toEqual({ key: 'search' }));
    cleanup();

    const away = setup('/series');
    await waitFor(() => expect(away.handlers.has('tab')).toBe(true));
    const focused: string[] = [];
    const onFocus = (e: FocusEvent) => focused.push((e.target as Element).tagName);
    document.addEventListener('focusin', onFocus);
    away.emit('tab', { key: 'search', again: false });
    document.removeEventListener('focusin', onFocus);
    // A stand-in field takes focus inside the tap (iOS only opens the keyboard then), and is dropped on arrival.
    expect(focused).toEqual(['INPUT']);
    expect(away.at()).toBe('/?library=lib1');
    await waitFor(() => expect(away.onSearch).toHaveBeenCalledTimes(1));
    // It stays until the page's own box takes focus, so the keyboard is never let go in between.
    expect(document.querySelectorAll('input[aria-hidden="true"]')).toHaveLength(1);
    const box = document.createElement('input');
    document.body.append(box);
    act(() => box.focus());
    expect(document.querySelectorAll('input[aria-hidden="true"]')).toHaveLength(0);
    box.remove();
    await waitFor(() => expect(lastCall(away.plugin.setTab)).toEqual({ key: 'search' }));
  });

  it('keeps Search lit until the listener leaves the library or chooses a tab', async () => {
    const t = setup('/');
    await waitFor(() => expect(t.handlers.has('tab')).toBe(true));
    t.emit('tab', { key: 'search', again: false });
    await waitFor(() => expect(lastCall(t.plugin.setTab)).toEqual({ key: 'search' }));
    fireEvent.click(t.getByText('series'));
    await waitFor(() => expect(lastCall(t.plugin.setTab)).toEqual({ key: 'series' }));
    t.emit('tab', { key: 'library', again: false });
    await waitFor(() => expect(lastCall(t.plugin.setTab)).toEqual({ key: 'library' }));
    t.emit('tab', { key: 'search', again: false });
    await waitFor(() => expect(lastCall(t.plugin.setTab)).toEqual({ key: 'search' }));
    t.emit('tab', { key: 'settings', again: false });
    await waitFor(() => expect(lastCall(t.plugin.setTab)).toEqual({ key: 'settings' }));
  });

  describe('the mini player', () => {
    it('sends {} with no book, then the book, and only again when something shown changes', async () => {
      const t = setup('/');
      await waitFor(() => expect(t.plugin.setNowPlaying).toHaveBeenCalledTimes(1));
      expect(lastCall(t.plugin.setNowPlaying)).toEqual({});

      player.state = book();
      t.rerender(
        <MemoryRouter initialEntries={['/']}>
          <GlassBar libraryId="lib1" onSearch={t.onSearch} />
        </MemoryRouter>
      );
      // (a fresh router is a fresh tree: only the latest call matters from here)
      await waitFor(() =>
        expect(lastCall(t.plugin.setNowPlaying)).toEqual({
          title: 'A Book',
          subtitle: 'One',
          coverUrl: 'https://abs.test/cover.jpg',
          playing: false,
          busy: false,
          skipBack: 15,
        })
      );
      const sent = t.plugin.setNowPlaying.mock.calls.length;
      // The position ticks: nothing shown changes.
      player.state = book({ position: 2 });
      t.rerender(
        <MemoryRouter initialEntries={['/']}>
          <GlassBar libraryId="lib1" onSearch={t.onSearch} />
        </MemoryRouter>
      );
      player.state = book({ position: 3 });
      t.rerender(
        <MemoryRouter initialEntries={['/']}>
          <GlassBar libraryId="lib1" onSearch={t.onSearch} />
        </MemoryRouter>
      );
      expect(t.plugin.setNowPlaying).toHaveBeenCalledTimes(sent);
      // A chapter and playing do.
      player.state = book({ chapterIndex: 1, status: 'playing' });
      t.rerender(
        <MemoryRouter initialEntries={['/']}>
          <GlassBar libraryId="lib1" onSearch={t.onSearch} />
        </MemoryRouter>
      );
      await waitFor(() => expect(lastCall(t.plugin.setNowPlaying)).toMatchObject({ subtitle: 'Two', playing: true }));
      expect(t.plugin.setNowPlaying).toHaveBeenCalledTimes(sent + 1);
    });

    it('sends busy while loading, and no cover that only exists on the device', async () => {
      player.state = book({ status: 'loading', item: { id: 'b1', title: 'A Book', coverUrl: 'blob:x' } });
      const t = setup('/');
      await waitFor(() => expect(lastCall(t.plugin.setNowPlaying)).toMatchObject({ busy: true, coverUrl: '' }));
    });

    it('acts through the engine, and opens Now Playing', async () => {
      player.state = book();
      const t = setup('/');
      await waitFor(() => expect(t.handlers.has('togglePlay')).toBe(true));
      t.emit('togglePlay');
      expect(player.toggle).toHaveBeenCalledTimes(1);
      t.emit('skipBack');
      expect(player.skip).toHaveBeenCalledWith(-1);
      t.emit('open');
      expect(t.at()).toBe('/now-playing');
    });
  });

  describe('when the bar is hidden', () => {
    it('is hidden on Now Playing and comes back after', async () => {
      const t = setup('/');
      await waitFor(() => expect(lastCall(t.plugin.setVisible)).toEqual({ visible: true }));
      fireEvent.click(t.getByText('now'));
      await waitFor(() => expect(lastCall(t.plugin.setVisible)).toEqual({ visible: false }));
      fireEvent.click(t.getByText('series'));
      await waitFor(() => expect(lastCall(t.plugin.setVisible)).toEqual({ visible: true }));
    });

    it('is hidden while a dialog or sheet is open, and comes back when it closes', async () => {
      const t = setup('/');
      await waitFor(() => expect(lastCall(t.plugin.setVisible)).toEqual({ visible: true }));
      const dialog = document.createElement('dialog');
      document.body.append(dialog);
      dialog.setAttribute('open', '');
      await waitFor(() => expect(lastCall(t.plugin.setVisible)).toEqual({ visible: false }));
      dialog.removeAttribute('open');
      await waitFor(() => expect(lastCall(t.plugin.setVisible)).toEqual({ visible: true }));
      dialog.setAttribute('open', '');
      await waitFor(() => expect(lastCall(t.plugin.setVisible)).toEqual({ visible: false }));
      dialog.remove();
      await waitFor(() => expect(lastCall(t.plugin.setVisible)).toEqual({ visible: true }));
    });

    it('is hidden while the keyboard is up, not for a checkbox', async () => {
      const t = setup('/');
      const box = document.createElement('input');
      box.type = 'search';
      const check = document.createElement('input');
      check.type = 'checkbox';
      document.body.append(box, check);
      await waitFor(() => expect(lastCall(t.plugin.setVisible)).toEqual({ visible: true }));
      box.focus();
      await waitFor(() => expect(lastCall(t.plugin.setVisible)).toEqual({ visible: false }));
      check.focus();
      await waitFor(() => expect(lastCall(t.plugin.setVisible)).toEqual({ visible: true }));
      box.focus();
      await waitFor(() => expect(lastCall(t.plugin.setVisible)).toEqual({ visible: false }));
      box.blur();
      await waitFor(() => expect(lastCall(t.plugin.setVisible)).toEqual({ visible: true }));
    });

    it('comes back when the field being typed in is removed, which may fire no focusout', async () => {
      const t = setup('/');
      const page = document.createElement('div');
      const box = document.createElement('input');
      box.type = 'search';
      page.append(box);
      document.body.append(page);
      box.focus();
      await waitFor(() => expect(lastCall(t.plugin.setVisible)).toEqual({ visible: false }));
      // The page re-rendering around the field changes nothing.
      page.append(document.createElement('p'));
      await new Promise((r) => setTimeout(r, 20));
      expect(lastCall(t.plugin.setVisible)).toEqual({ visible: false });
      const silence = (e: Event) => e.stopImmediatePropagation();
      window.addEventListener('focusout', silence, true);
      page.remove();
      window.removeEventListener('focusout', silence, true);
      await waitFor(() => expect(lastCall(t.plugin.setVisible)).toEqual({ visible: true }));
    });

    it('is hidden when the frame goes away (sign-in, Car mode)', async () => {
      const t = setup('/');
      await waitFor(() => expect(lastCall(t.plugin.setVisible)).toEqual({ visible: true }));
      t.unmount();
      expect(lastCall(t.plugin.setVisible)).toEqual({ visible: false });
    });
  });
});
