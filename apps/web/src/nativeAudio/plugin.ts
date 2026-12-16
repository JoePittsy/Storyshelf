// The native player's JavaScript side. Imported only by the lazy /debug/native-audio page, so the main bundle never
// carries @capacitor/core.
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export interface NativePlace {
  index: number;
  seconds: number;
  bookSeconds: number;
}

export interface NativePlayerPlugin {
  load(o: {
    urls: string[];
    durations: number[];
    startAt: { index: number; seconds: number };
    title: string;
    author: string;
    coverUrl: string;
    skipBack: number;
    skipForward: number;
    rate: number;
  }): Promise<void>;
  play(): Promise<void>;
  pause(): Promise<void>;
  /** A place in a file; the current file when index is left out. */
  seek(o: { seconds: number; index?: number }): Promise<void>;
  setRate(o: { rate: number }): Promise<void>;
  getState(): Promise<NativePlace & { status: string; rate: number; duration: number; loaded: boolean }>;
  getNativeLog(): Promise<{ entries: string[]; build: string; ios: string }>;
  stop(): Promise<void>;
  addListener(event: string, cb: (data: Record<string, unknown>) => void): Promise<PluginListenerHandle>;
}

export const NativePlayer = registerPlugin<NativePlayerPlugin>('NativePlayer');
export const hasNativePlayer = (): boolean => Capacitor.isNativePlatform();
