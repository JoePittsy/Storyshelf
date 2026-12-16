// The engine's audio element, and the seam that lets the iPhone app give it a stand-in backed by the native player
// (nativeAudio/nativeElement.ts). With no factory set the engine gets `new Audio()`, as it always did.

/** The native player's hooks on a stand-in element: absent on a real <audio>, so the web is untouched. */
export interface NativeHooks {
  /** The book's files, given before the first `src` of a session: native opens them all and moves between them itself. */
  open(book: {
    urls: string[];
    durations: number[];
    title: string;
    author: string;
    coverUrl: string;
    skipBack: number;
    skipForward: number;
    rate: number;
  }): void;
  /** Where native is, in book seconds; undefined while a web element is being used (a downloaded book, offline). */
  readonly bookSeconds: number | undefined;
  /** The file native is in, as a position in the list given to `open`. */
  readonly fileIndex: number;
  /** The last lock-screen command heard: its place is where the listener put the book. */
  readonly remote: { command: string; bookSeconds: number } | null;
  /** Reads native's own state after the web view may have slept (a `missed` event asks for it); null when it isn't in use. */
  catchUp(): Promise<{
    status: 'playing' | 'waiting' | 'paused';
    playedMs: number;
    sleepEndedAt: number | null;
  } | null>;
  /** The limit on playing, kept by native so it works with JavaScript asleep. An empty object clears it. */
  setSleep(limit: { playingMs?: number; atBookSeconds?: number }): void;
  setSkip(back: number, forward: number): void;
}

/** The part of HTMLAudioElement the engine uses. */
export interface PlayerAudio {
  readonly paused: boolean;
  readonly ended: boolean;
  readonly error: { code: number; message: string } | null;
  readonly readyState: number;
  readonly networkState: number;
  currentTime: number;
  src: string;
  volume: number;
  muted: boolean;
  defaultPlaybackRate: number;
  playbackRate: number;
  preload: string;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  addEventListener(type: string, listener: () => void): void;
  canPlayType(type: string): string;
  play(): Promise<void>;
  pause(): void;
  load(): void;
  native?: NativeHooks;
}

let factory: () => PlayerAudio = () => new Audio();

/** Makes `make` the source of the engine's element. Call before the engine makes its element. */
export function setAudioFactory(make: () => PlayerAudio): void {
  factory = make;
}

export const makeAudio = (): PlayerAudio => factory();
