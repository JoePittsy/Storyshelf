// Whether the iPhone app's native tab bar and mini player (iOS 26 Liquid Glass) are in use, and the plugin that drives
// them. No @capacitor/core here: the frame reads this on the web too, where it is always "not in use". glassBar/install.ts
// (loaded with `import()` inside the app only) fills it in.
import { useSyncExternalStore } from 'react';

export type GlassTab = 'library' | 'series' | 'history' | 'settings' | 'search' | 'none';

export interface GlassNowPlaying {
  title: string;
  subtitle: string;
  coverUrl: string;
  playing: boolean;
  busy: boolean;
  skipBack: number;
}

export interface GlassBarPlugin {
  isAvailable(): Promise<{ available: boolean }>;
  setTab(o: { key: GlassTab }): Promise<void>;
  setVisible(o: { visible: boolean }): Promise<void>;
  /** An empty object: nothing is playing. */
  setNowPlaying(o: Partial<GlassNowPlaying>): Promise<void>;
  /** Events: `tab` ({ key, again }), `open`, `togglePlay`, `skipBack`. */
  addListener(event: string, cb: (data: Record<string, unknown>) => void): Promise<{ remove(): Promise<void> }>;
}

let plugin: GlassBarPlugin | null = null;
const listeners = new Set<() => void>();

/** Called once at start-up, before the app renders; tests call it with a fake (and null to clear it). */
export function setGlassBar(p: GlassBarPlugin | null): void {
  plugin = p;
  listeners.forEach((l) => l());
}

const subscribe = (cb: () => void) => (listeners.add(cb), () => void listeners.delete(cb));

/** The plugin while the glass bar is in use, otherwise null. */
export const useGlassBar = (): GlassBarPlugin | null => useSyncExternalStore(subscribe, () => plugin);

/** The one value the frame reads: is the native bar standing in for the section tabs and the mini player? */
export const useGlassBarInUse = (): boolean => useGlassBar() !== null;
