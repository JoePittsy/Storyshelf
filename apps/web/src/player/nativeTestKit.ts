// Test support for the engine on the native player (engine.native*.test.ts): a three-file book, a fake ABS server that
// records what it is sent, a fake clock, and `boot`, which wires a fresh engine to a FakeNativePlayer through
// `setAudioFactory`. Nothing in the app imports it.
//
// Each test file mocks ./session and ./handoffServer with `sessionModule` and `handoffServerModule` from here, and calls
// `vi.resetModules()` and then `boot()` in `beforeEach`. The kit, the mocks and the engine then share one module registry.
import { vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { FakeNativePlayer, type FakeNativeOptions } from '../nativeAudio/fakeNativePlayer';

export const HOST = 'https://abs.example.com';

/**
 * Three files whose ABS `index` is not their position in the list (2, 5 and 9, where positions are 0, 1 and 2), so a
 * place named by `index` and one named by position can't be mistaken for each other:
 * file A (index 2) is 0..400, B (5) is 400..1000, C (9) is 1000..1300.
 */
export const ABS_INDEXES = [2, 5, 9];
const audioTracks = [
  { index: 2, startOffset: 0, duration: 400, contentUrl: '/t/2', mimeType: 'audio/mpeg' },
  { index: 5, startOffset: 400, duration: 600, contentUrl: '/t/5', mimeType: 'audio/mpeg' },
  { index: 9, startOffset: 1000, duration: 300, contentUrl: '/t/9', mimeType: 'audio/mpeg' },
];
/** Chapter Three runs over the end of file B into file C; none begins at a file boundary. */
export const chapters = [
  { id: 0, start: 0, end: 300, title: 'One' },
  { id: 1, start: 300, end: 700, title: 'Two' },
  { id: 2, start: 700, end: 1100, title: 'Three' },
  { id: 3, start: 1100, end: 1300, title: 'Four' },
];
const book = {
  libraryItemId: 'li_1',
  duration: 1300,
  playMethod: 0,
  audioTracks,
  chapters,
  displayTitle: 'The Book',
  displayAuthor: 'An Author',
};
/** The address the engine's `trackUrl` gives a file: it names the session, so a re-opened session has new ones. */
export const fileAddress = (sessionId: string, absIndex: number): string => `${HOST}/s/${sessionId}/t/${absIndex}`;

interface World {
  now: number;
  perf: number;
  /** Every place the server is sent (syncs and closes), rounded, in order. */
  sent: number[];
  /** The `timeListened` of every sync, in order. */
  listened: number[];
  /** ABS's progress record for li_1: our writes, and another device's. */
  server: { currentTime: number; lastUpdate: number } | null;
  /** Sessions the server has lost: a sync on one re-opens it under the same id with a `b` on the end. */
  lost: Set<string>;
  opened: number;
  gate: Promise<void> | null;
  startsAt: number;
}

// On `globalThis`, not in this module: vitest builds a mock's factory result once per file and keeps it through
// `vi.resetModules()`, so the mocked ./session must keep reaching the same world as each test's fresh copy of this kit.
const shared = globalThis as { __nativeTestWorld?: World };
const world: World = (shared.__nativeTestWorld ??= {
  now: 0,
  perf: 0,
  sent: [],
  listened: [],
  server: null,
  lost: new Set(),
  opened: 0,
  gate: null,
  startsAt: 450,
});

function write(t: number, listened?: number): void {
  world.sent.push(Math.round(t));
  if (listened !== undefined) world.listened.push(listened);
  world.server = { currentTime: t, lastUpdate: world.now };
}

/** The pieces of ./session that reach the server. Pass `await orig()`: everything else stays real. */
export function sessionModule(orig: typeof import('./session')) {
  return {
    ...orig,
    openSession: vi.fn(async (id: string) => {
      await world.gate;
      world.opened++;
      return { ...book, id: `s${world.opened}`, libraryItemId: id, currentTime: world.startsAt };
    }),
    closeSession: vi.fn((_s: unknown, p?: { currentTime: number }) => {
      if (p) write(p.currentTime);
      return Promise.resolve();
    }),
    syncSession: vi.fn((s: { id: string }, p: { currentTime: number; timeListened: number }) => {
      write(p.currentTime, p.timeListened);
      return Promise.resolve(world.lost.has(s.id) ? { ...s, id: `${s.id}b` } : s);
    }),
    saveProgress: vi.fn(() => Promise.resolve()),
    trackUrl: (s: { id: string }, i: number) => fileAddress(s.id, i),
    ourDeviceId: () => 'dev-here',
  };
}

export function handoffServerModule() {
  return {
    serverPlace: vi.fn(() => Promise.resolve(world.server && { ...world.server, isFinished: false })),
    recentSessions: vi.fn(() => Promise.resolve([])),
  };
}

/** An <audio> stand-in for the web fallback (a downloaded book played offline). Events are fired by the test. */
export class FakeWebAudio {
  static last: FakeWebAudio | null = null;
  paused = true;
  currentTime = 0;
  src = '';
  error = null;
  networkState = 0;
  readyState = 0;
  preload = '';
  defaultPlaybackRate = 1;
  playbackRate = 1;
  volume = 1;
  muted = false;
  ended = false;
  private handlers = new Map<string, (() => void)[]>();
  constructor() {
    FakeWebAudio.last = this;
  }
  setAttribute() {}
  removeAttribute() {}
  addEventListener(ev: string, cb: () => void) {
    this.handlers.set(ev, [...(this.handlers.get(ev) ?? []), cb]);
  }
  fire(ev: string) {
    this.handlers.get(ev)?.forEach((cb) => cb());
  }
  canPlayType() {
    return 'maybe';
  }
  load() {}
  pause() {
    if (this.paused) return;
    this.paused = true;
    this.fire('pause');
  }
  play() {
    this.paused = false;
    return Promise.resolve();
  }
}

export interface BootOptions extends FakeNativeOptions {
  /** Where the server says the book is, in book seconds. */
  startsAt?: number;
}

/** A fresh engine on a fresh FakeNativePlayer, with the app in its iPhone (hosted-server) mode. */
export async function boot(o: BootOptions = {}) {
  localStorage.clear();
  Object.assign(world, {
    now: 1_000_000_000_000,
    perf: 0,
    sent: [],
    listened: [],
    lost: new Set(),
    opened: 0,
    gate: null,
    startsAt: o.startsAt ?? 450,
  });
  world.server = { currentTime: world.startsAt, lastUpdate: world.now - 60_000 };
  FakeWebAudio.last = null;
  vi.stubGlobal('Audio', FakeWebAudio);
  vi.spyOn(Date, 'now').mockImplementation(() => world.now);
  vi.spyOn(performance, 'now').mockImplementation(() => world.perf);

  const server = await import('../api/server');
  server.setMode('hosted');
  server.setServerUrl(HOST);
  const native = new FakeNativePlayer(o);
  // Dynamic imports, after the registry was reset: the factory must be set on the engine's own copy of the module.
  const audioElement = await import('./audioElement');
  const nativeElement = await import('../nativeAudio/nativeElement');
  audioElement.setAudioFactory(() => nativeElement.createNativeAudio(native));
  const engine = await import('./engine');

  /** Lets what is waiting on a promise (the engine's opens and syncs, the fake's asynchronous calls) run. */
  const settle = async (turns = 60) => {
    for (let i = 0; i < turns; i++) await Promise.resolve();
  };
  const snapshot = () => renderHook(() => engine.usePlayer()).result.current;
  return {
    engine,
    native,
    world,
    snapshot,
    settle,
    /** Press Play on li_1 in the app (from the server's place unless `from` is given) and let the book open. */
    async start(from?: number) {
      void engine.play('li_1', from);
      await settle();
    },
    /** Playing time passes, a second at a time as `timeupdate` comes: the clocks move, and so does the native player. */
    async listen(seconds: number) {
      for (let i = 0; i < seconds; i++) {
        world.now += 1000;
        world.perf += 1000;
        native.advance(1);
      }
      await settle();
    },
    /** Time passes with nothing playing (a pause, a lock). */
    pass(ms: number) {
      world.now += ms;
      world.perf += ms;
    },
    /** The page comes to the front: iOS fires this (and `pageshow`) as it wakes. */
    async wake() {
      document.dispatchEvent(new Event('visibilitychange'));
      await settle();
    },
    /** Another device writes a place (ABS stamps it with its own clock). */
    elsewhere(t: number) {
      world.now += 1000;
      world.server = { currentTime: t, lastUpdate: world.now };
      world.now += 1000;
    },
    /** The server loses the session the book is playing on (a restart): the next sync re-opens it. */
    loseSession(id = 's1') {
      world.lost.add(id);
      native.expireSession(`/s/${id}/`);
    },
    /** Holds the session open until the returned function is called. */
    holdOpening(): () => void {
      let release: () => void = () => undefined;
      world.gate = new Promise<void>((resolve) => (release = resolve));
      return release;
    },
  };
}

/** The seam module, loaded through here so a test file that is only about it still lists its tests while it is missing. */
export const loadAudioElement = () => import('./audioElement');

export type Rig = Awaited<ReturnType<typeof boot>>;
