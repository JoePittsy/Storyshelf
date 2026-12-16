// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { MemoryRouter } from 'react-router';
import { LibrarySections } from './LibrarySections';
import { setGlassBar, type GlassBarPlugin } from '../glassBar/state';

afterEach(() => {
  cleanup();
  setGlassBar(null);
});

const links = () => screen.queryAllByRole('link').map((l) => l.textContent);
const show = (current: 'books' | 'authors', counts = {}) =>
  render(
    <MemoryRouter>
      <LibrarySections current={current} libraryId="lib1" counts={counts} />
    </MemoryRouter>
  );

describe('LibrarySections with the iPhone app’s native bar', () => {
  it('shows nothing on the website when the library has no collections or playlists', () => {
    show('books');
    expect(links()).toEqual([]);
  });

  it('shows Authors and Narrators beside Books, Collections and Playlists with the bar', () => {
    setGlassBar({} as GlassBarPlugin);
    show('books', { collections: 2, playlists: 1 });
    expect(links()).toEqual(['Books', 'Collections', 'Playlists', 'Authors', 'Narrators']);
  });

  it('is there with the bar even when there are no lists, and keeps Authors current on its own page', () => {
    setGlassBar({} as GlassBarPlugin);
    show('authors');
    expect(links()).toEqual(['Books', 'Authors', 'Narrators']);
  });

  it('keeps the website’s row as it was with collections', () => {
    show('books', { collections: 2 });
    expect(links()).toEqual(['Books', 'Collections']);
  });
});
