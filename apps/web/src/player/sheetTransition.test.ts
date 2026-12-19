// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dismissSheet, presentSheet } from './sheetTransition';

afterEach(() => {
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.sheet;
});

describe('the player sheet transition', () => {
  it('just navigates where the browser has no view transitions', () => {
    const go = vi.fn();
    presentSheet(go);
    dismissSheet(go);
    expect(go).toHaveBeenCalledTimes(2);
    expect(document.documentElement.dataset.sheet).toBeUndefined();
  });

  it('just navigates under reduced motion, even with view transitions', () => {
    const start = vi.fn();
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce') || q.includes('width < 40em') }));
    Object.assign(document, { startViewTransition: start });
    const go = vi.fn();
    presentSheet(go);
    expect(go).toHaveBeenCalledOnce();
    expect(start).not.toHaveBeenCalled();
    Reflect.deleteProperty(document, 'startViewTransition');
  });

  it('marks the root and runs the navigation inside the transition on a phone', async () => {
    let update: (() => unknown) | undefined;
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('width < 40em') }));
    Object.assign(document, {
      startViewTransition: (u: () => unknown) => {
        update = u;
        return { finished: Promise.resolve() };
      },
    });
    const go = vi.fn(() => {
      const el = document.createElement('div');
      el.setAttribute('data-player-sheet', '');
      document.body.append(el);
    });
    presentSheet(go);
    expect(document.documentElement.dataset.sheet).toBe('present');
    await update?.();
    expect(go).toHaveBeenCalledOnce();
    await Promise.resolve();
    expect(document.documentElement.dataset.sheet).toBe('shown');
    document.querySelector('[data-player-sheet]')?.remove();
    Reflect.deleteProperty(document, 'startViewTransition');
  });
});
