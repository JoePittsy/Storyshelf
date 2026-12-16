// The native player's JavaScript side. Loaded only on demand (the iPhone app's start-up and the /debug/native-audio
// page), so the main bundle never carries @capacitor/core. Code that only needs the types imports them with `import type`.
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
  /** The player's own limit on playing: only time spent playing counts. An empty object clears it. */
  setSleep(o: { playingMs?: number; atBookSeconds?: number }): Promise<void>;
  /** 0 to 1: the sleep timer's fade. */
  setVolume(o: { volume: number }): Promise<void>;
  /** The lock screen's skip distances, changed after `load`. */
  setSkip(o: { back: number; forward: number }): Promise<void>;
  getState(): Promise<
    NativePlace & {
      status: 'playing' | 'waiting' | 'paused';
      rate: number;
      duration: number;
      loaded: boolean;
      /** Book seconds where the sleep limit last stopped the book; cleared by the next play, load or setSleep. */
      sleepEndedAt: number | null;
      /** Real milliseconds spent playing since `load`: counts listened time after JavaScript has slept. */
      playedMs: number;
    }
  >;
  /**
   * Events, each with `at` (ms since the epoch, when it happened: one may arrive long after): `play`, `playing`, `pause`, `waiting`, `timeupdate`, `ended` (end of the book only), `error` ({ domain, code },
   * always before the `pause` it causes), `sleepEnd`, `interruption`, `trackchange` ({ index }: native moves to the next
   * file by itself, and also on `load` and a seek into another file), and `remoteCommand`: a lock-screen command acts
   * first, then is announced with { command, index, seconds, bookSeconds }, the place after it (the target of a skip or
   * scrub). `load` clears the sleep limit: send it again after any load.
   */
  getNativeLog(): Promise<{ entries: string[]; build: string; ios: string }>;
  stop(): Promise<void>;
  addListener(event: string, cb: (data: Record<string, unknown>) => void): Promise<PluginListenerHandle>;
}

export const NativePlayer = registerPlugin<NativePlayerPlugin>('NativePlayer');
export const hasNativePlayer = (): boolean => Capacitor.isNativePlatform();
