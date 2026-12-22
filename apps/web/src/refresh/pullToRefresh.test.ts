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
    installPullToRefresh(client);
    await g.window.storyshelfRefresh?.();
    expect(refetch).toHaveBeenCalledWith({ type: 'active' });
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
