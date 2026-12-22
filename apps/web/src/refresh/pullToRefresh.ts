// Pull to refresh in the iPhone app. The native side (CapacitorView.swift) puts iOS's own refresh control on the web
// view's scroll view; a pull calls window.storyshelfRefresh and the spinner stays until the promise it returns settles.
// The page refetches what is on screen, as a native list reloads its data. Capped, so a slow server never leaves the
// spinner up.
import type { QueryClient } from '@tanstack/react-query';
import { haptic } from '../haptics/haptics';

declare global {
  interface Window {
    storyshelfRefresh?: () => Promise<void>;
  }
}

export const REFRESH_CAP_MS = 10_000;

/** Long enough for the spinner to be seen, and the finger lifted, when the server answers at once. */
export const REFRESH_MIN_MS = 600;

export function installPullToRefresh(client: QueryClient, cap = REFRESH_CAP_MS, min = REFRESH_MIN_MS): void {
  window.storyshelfRefresh = async () => {
    haptic('tap');
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const done = client.refetchQueries({ type: 'active' }).catch(() => undefined);
    await Promise.all([Promise.race([done, wait(cap)]), wait(min)]);
  };
}
