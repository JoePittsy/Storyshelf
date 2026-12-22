import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { installPullToRefresh } from './pullToRefresh';

const g = globalThis as unknown as { window: Window & typeof globalThis };

describe('pull to refresh', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('refetches what is on screen and settles when that does', async () => {
    g.window ??= globalThis as never;
    const client = new QueryClient();
    const refetch = vi.spyOn(client, 'refetchQueries').mockResolvedValue(undefined);
    installPullToRefresh(client, 1000, 0);
    await g.window.storyshelfRefresh?.();
    expect(refetch).toHaveBeenCalledWith({ type: 'active' });
  });

  it('keeps the spinner up long enough to be seen when the server answers at once', async () => {
    vi.useFakeTimers();
    g.window ??= globalThis as never;
    const client = new QueryClient();
    vi.spyOn(client, 'refetchQueries').mockResolvedValue(undefined);
    installPullToRefresh(client, 1000, 600);
    let settled = false;
    void g.window.storyshelfRefresh?.().then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(599);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
  });

  it('gives up waiting after the cap, so the spinner never sticks', async () => {
    vi.useFakeTimers();
    g.window ??= globalThis as never;
    const client = new QueryClient();
    vi.spyOn(client, 'refetchQueries').mockReturnValue(new Promise(() => {}));
    installPullToRefresh(client, 1000);
    let settled = false;
    void g.window.storyshelfRefresh?.().then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
  });
});
