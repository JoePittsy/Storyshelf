// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@joepittsy/ui';

vi.mock('../api/libraries', async (orig) => ({
  ...(await orig<typeof import('../api/libraries')>()),
  useLibraries: () => ({ data: [], isPending: false }),
}));
vi.mock('../player/engine', () => ({
  usePlayer: () => ({ item: null, chapters: [], chapterIndex: -1, status: 'idle', skipBack: 15 }),
}));
vi.mock('../player/RestoreLastBook', () => ({ RestoreLastBook: () => null }));
vi.mock('../player/useUndoableJump', () => ({ usePlayerJump: () => ({}) }));
vi.mock('../player/useBookmarkHere', () => ({ useBookmarkHere: () => () => {} }));
vi.mock('./AccountMenu', () => ({ AccountMenu: () => null }));

import { Frame } from './Frame';
import { setGlassBar, type GlassBarPlugin } from '../glassBar/state';

afterEach(() => {
  cleanup();
  setGlassBar(null);
});

const plugin = {
  setTab: async () => {},
  setVisible: async () => {},
  setNowPlaying: async () => {},
  addListener: async () => ({ remove: async () => {} }),
} as unknown as GlassBarPlugin;

function renderFrame() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <MemoryRouter initialEntries={['/settings']}>
          <Routes>
            <Route element={<Frame />}>
              <Route path="/settings" element={<main>Settings page</main>} />
            </Route>
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>
  );
}

describe('Frame with the iPhone app’s native bar', () => {
  it('keeps the section tabs on the website', () => {
    renderFrame();
    expect(screen.getByRole('navigation', { name: 'Sections' })).toBeInTheDocument();
  });

  it('drops the section tabs, and keeps the page and the slot offers sit in', () => {
    setGlassBar(plugin);
    renderFrame();
    expect(screen.queryByRole('navigation', { name: 'Sections' })).not.toBeInTheDocument();
    expect(screen.getByText('Settings page')).toBeInTheDocument();
    expect(document.getElementById('mini-player-slot')).toBeInTheDocument();
  });
});
