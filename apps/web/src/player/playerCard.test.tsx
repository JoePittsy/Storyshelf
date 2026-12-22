// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { PLAYER_PATH, PlayerRouteProvider, useOpenPlayer, usePlayerRoute } from './playerCard';

const realMatchMedia = window.matchMedia;
afterEach(() => {
  cleanup();
  window.matchMedia = realMatchMedia;
});

function setPhone(phone: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: phone && query === '(width < 40em)',
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
}

/** The app's shape: the pages render the page under the card, and the card renders over them. */
function Shell() {
  const { card, below } = usePlayerRoute();
  return (
    <>
      <Routes location={below}>
        <Route path="/" element={<Page name="Library" />} />
        <Route path="/book/:id" element={<Page name="Book" />} />
        <Route path={PLAYER_PATH} element={<p>Player page</p>} />
      </Routes>
      {card && <p>Player card</p>}
    </>
  );
}

function Page({ name }: { name: string }) {
  const open = useOpenPlayer();
  const { pathname, search } = useLocation();
  return (
    <>
      <h1>{name}</h1>
      <p>
        at {pathname}
        {search}
      </p>
      <button onClick={open}>Open player</button>
    </>
  );
}

function renderAt(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <PlayerRouteProvider>
        <Shell />
      </PlayerRouteProvider>
    </MemoryRouter>
  );
}

describe('the player card', () => {
  it('on a phone, opens over the page it was opened from, which stays where it was', () => {
    setPhone(true);
    renderAt('/book/li_1?tab=chapters');
    act(() => screen.getByRole('button', { name: 'Open player' }).click());
    expect(screen.getByText('Player card')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Book' })).toBeTruthy();
    // The page under the card still sees its own address.
    expect(screen.getByText('at /book/li_1?tab=chapters')).toBeTruthy();
    expect(screen.queryByText('Player page')).toBeNull();
  });

  it('on a phone, opened straight from its address, has the library under it', () => {
    setPhone(true);
    renderAt(PLAYER_PATH);
    expect(screen.getByText('Player card')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Library' })).toBeTruthy();
  });

  it('on a wider screen, is a page of its own', () => {
    setPhone(false);
    renderAt('/book/li_1');
    act(() => screen.getByRole('button', { name: 'Open player' }).click());
    expect(screen.getByText('Player page')).toBeTruthy();
    expect(screen.queryByText('Player card')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Book' })).toBeNull();
  });
});
