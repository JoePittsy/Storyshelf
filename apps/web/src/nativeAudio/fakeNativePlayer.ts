// A stand-in for the iPhone app's native player (apps/ios/ios/App/App/NativePlayerPlugin.swift) that behaves as the Swift
// does, for tests of the engine on the native player. Test support only: nothing in the app imports it.
//
// What it copies from the Swift:
// - `index` is a position in `urls` (from 0), never ABS's track `index`, in every payload and argument.
// - Calls are asynchronous: they act a microtask after they are made, as DispatchQueue.main.async does. Lock-screen
//   commands (`remote`) run at once, on the main thread, as the Swift does.
// - The player moves on to the next file by itself, and keeps playing, advancing and obeying lock-screen commands
//   while the web view sleeps (`sleepJs`). Events sent while it sleeps are lost, not queued.
// - `timeupdate` comes once a second, only while playing. A seek inside the file, or while paused, emits nothing. A new
//   file played over a playing one (the next file, or a seek into another) emits `waiting` and `playing`.
// - `remoteCommand` carries only the command's name: the place is only in `getState()`.
// - A file that has died (`killStream`, `expireSession`) is reopened by the next play, at the place it had.
//
// What it decides where the Swift is not settled (named so a test can say which it relies on):
// - `load` clears the sleep limit, as a new book should.
// - The sleep limit is checked after each second of playing, before that second's `timeupdate`; when it stops the
//   book it emits `sleepEnd` and `pause` (in the order `sleepEventOrder` says) and no `timeupdate`.
// - An error is emitted before the `pause` that follows it.
import type { NativePlayerPlugin } from './plugin';

type Data = Record<string, unknown>;
type Listener = (data: Data) => void;
export type LoadArgs = Parameters<NativePlayerPlugin['load']>[0];
export type RemoteCommand =
  'play' | 'pause' | 'togglePlayPause' | 'skipBackward' | 'skipForward' | 'changePlaybackPosition';

export interface FakeNativeOptions {
  /** `announce-first` is the Swift's order: `remoteCommand` goes out, then the command runs. */
  remoteOrder?: 'announce-first' | 'act-first';
  /** Which of the two events a sleep limit's stop sends first. */
  sleepEventOrder?: 'sleepEnd-first' | 'pause-first';
}

export class FakeNativePlayer implements NativePlayerPlugin {
  /** Every `load`, in order. */
  readonly loads: LoadArgs[] = [];
  /** The name of every plugin method called, in order. */
  readonly calls: string[] = [];
  /** `pause()` calls that found the player already paused: a double pause. */
  redundantPauses = 0;
  volume = 1;
  rate = 1;
  skip = { back: 30, forward: 30 };
  sleep: { playingMs?: number; atBookSeconds?: number } | null = null;
  sleepEndedAt: number | null = null;
  /** What the lock screen shows, set by `load`. */
  nowPlaying: { title: string; author: string; coverUrl: string } | null = null;
  /** The audio session is claimed: set by the first play, before anything is loaded or heard. */
  audioSessionActive = false;
  status: 'playing' | 'paused' = 'paused';

  private urls: string[] = [];
  private durations: number[] = [];
  private index = 0;
  private seconds = 0;
  private wantsToPlay = false;
  private failed = false;
  private loaded = false;
  private dead: string[] = [];
  private asleep = false;
  private listeners = new Map<string, Set<Listener>>();

  constructor(private options: FakeNativeOptions = {}) {}

  // ---- What a test asks of it --------------------------------------------------------------------------------------

  get playing(): boolean {
    return this.status === 'playing';
  }
  place(): { index: number; seconds: number; bookSeconds: number } {
    return { index: this.index, seconds: this.seconds, bookSeconds: this.bookSeconds() };
  }
  callsOf(name: string): string[] {
    return this.calls.filter((c) => c === name);
  }
  /** The addresses of the last `load`, or null when nothing was loaded. */
  loadedUrls(): string[] | null {
    return this.loads.length ? this.loads[this.loads.length - 1].urls : null;
  }
  /** The web view is suspended: events sent from now on never reach it. */
  sleepJs(): void {
    this.asleep = true;
  }
  wakeJs(): void {
    this.asleep = false;
  }
  /** Real seconds of the device's time passing: playing moves the book on by `rate` book seconds each. */
  advance(realSeconds: number): void {
    for (let n = 0; n < realSeconds; n++) this.step();
  }
  /** A lock-screen or headphone command. `value` is the interval of a skip, or the position of a scrub (book seconds). */
  remote(command: RemoteCommand, value?: number): void {
    if (!this.loaded) return;
    const run = () => {
      if (command === 'play') this.startPlaying();
      else if (command === 'pause') this.pausePlayback();
      else if (command === 'togglePlayPause') {
        if (this.status === 'paused') this.startPlaying();
        else this.pausePlayback();
      } else if (command === 'skipBackward') this.seekBook(this.bookSeconds() - (value ?? this.skip.back));
      else if (command === 'skipForward') this.seekBook(this.bookSeconds() + (value ?? this.skip.forward));
      else this.seekBook(value ?? 0);
    };
    if (this.options.remoteOrder === 'act-first') {
      run();
      this.emit('remoteCommand', { command });
    } else {
      this.emit('remoteCommand', { command });
      run();
    }
  }
  /** The file being played dies (the stream was dropped): nothing is heard until a play reopens it. */
  killStream(): void {
    if (!this.loaded) return;
    this.failed = true;
    this.fail();
  }
  /** The server forgets the session whose addresses contain `marker`: that file dies, and so does any opened later. */
  expireSession(marker: string): void {
    this.dead.push(marker);
    if (this.loaded && this.urls[this.index]?.includes(marker)) this.killStream();
  }

  // ---- The plugin, as the web code calls it ------------------------------------------------------------------------

  load(o: LoadArgs): Promise<void> {
    return this.call('load', () => {
      this.loads.push(o);
      const wasPlaying = this.status === 'playing';
      this.urls = o.urls;
      this.durations = o.durations;
      this.rate = o.rate;
      this.skip = { back: o.skipBack, forward: o.skipForward };
      this.nowPlaying = { title: o.title, author: o.author, coverUrl: o.coverUrl };
      this.wantsToPlay = false;
      this.status = 'paused';
      if (wasPlaying) this.emit('pause', this.placeData());
      this.sleep = null;
      this.sleepEndedAt = null;
      this.loaded = true;
      this.playItem(Math.min(Math.max(o.startAt.index, 0), o.urls.length - 1), o.startAt.seconds, false);
    });
  }
  play(): Promise<void> {
    return this.call('play', () => this.startPlaying());
  }
  pause(): Promise<void> {
    return this.call('pause', () => {
      if (this.status === 'paused') this.redundantPauses++;
      this.pausePlayback();
    });
  }
  seek(o: { seconds: number; index?: number }): Promise<void> {
    return this.call('seek', () => this.seekFile(o.index ?? this.index, o.seconds));
  }
  setRate(o: { rate: number }): Promise<void> {
    return this.call('setRate', () => {
      this.rate = o.rate;
    });
  }
  setSleep(o: { playingMs?: number; atBookSeconds?: number }): Promise<void> {
    return this.call('setSleep', () => {
      this.sleep = o.playingMs === undefined && o.atBookSeconds === undefined ? null : { ...o };
      this.sleepEndedAt = null;
    });
  }
  setVolume(o: { volume: number }): Promise<void> {
    return this.call('setVolume', () => {
      this.volume = o.volume;
    });
  }
  setSkip(o: { back: number; forward: number }): Promise<void> {
    return this.call('setSkip', () => {
      this.skip = { ...o };
    });
  }
  getState() {
    return this.call('getState', () => ({
      ...this.placeData(),
      status: this.status,
      rate: this.rate,
      duration: this.durations.reduce((a, b) => a + b, 0),
      loaded: this.loaded,
      sleepEndedAt: this.sleepEndedAt,
    }));
  }
  getNativeLog() {
    return this.call('getNativeLog', () => ({ entries: [] as string[], build: 'fake', ios: 'fake' }));
  }
  stop(): Promise<void> {
    return this.call('stop', () => {
      this.wantsToPlay = false;
      this.status = 'paused';
      this.loaded = false;
      this.nowPlaying = null;
      this.audioSessionActive = false;
    });
  }
  addListener(event: string, cb: Listener) {
    const set = this.listeners.get(event) ?? new Set<Listener>();
    set.add(cb);
    this.listeners.set(event, set);
    return Promise.resolve({ remove: () => Promise.resolve(void set.delete(cb)) });
  }

  // ---- The Swift's own logic ---------------------------------------------------------------------------------------

  private call<T>(name: string, act: () => T): Promise<T> {
    this.calls.push(name);
    return Promise.resolve().then(act);
  }

  private emit(name: string, data: Data = {}): void {
    if (this.asleep) return;
    this.listeners.get(name)?.forEach((cb) => cb(data));
  }

  private bookSeconds(): number {
    return this.durations.slice(0, this.index).reduce((a, b) => a + b, 0) + this.seconds;
  }
  private placeData(): { index: number; seconds: number; bookSeconds: number } {
    return this.place();
  }
  private alive(i: number): boolean {
    return !this.dead.some((m) => this.urls[i]?.includes(m));
  }
  /** The file fails: it stops, and says so. */
  private fail(): void {
    const wasPlaying = this.status === 'playing';
    this.status = 'paused';
    this.emit('error', { domain: 'NSURLErrorDomain', code: -1005 });
    if (wasPlaying) this.emit('pause', this.placeData());
  }

  private startPlaying(): void {
    this.audioSessionActive = true;
    this.wantsToPlay = true;
    this.sleepEndedAt = null;
    // A failed file never plays again: open it afresh at the place it had.
    if (this.loaded && this.failed) this.playItem(this.index, this.seconds, false);
    this.emit('play', this.placeData());
    if (this.loaded && !this.failed && this.status !== 'playing') {
      this.status = 'playing';
      this.emit('playing', this.placeData());
    }
  }

  private pausePlayback(): void {
    this.wantsToPlay = false;
    if (this.status === 'playing') {
      this.status = 'paused';
      this.emit('pause', this.placeData());
    }
  }

  private playItem(i: number, at: number, play: boolean): void {
    if (!this.urls[i]) return;
    this.index = i;
    this.seconds = at;
    const was = this.status === 'playing';
    this.failed = !this.alive(i);
    this.emit('trackchange', { index: i });
    if (this.failed) this.fail();
    if (play) this.startPlaying();
    // A new item while playing makes the player wait for it, then play: the status changes the web code can hear.
    if (play && was && !this.failed) {
      this.emit('waiting', this.placeData());
      this.emit('playing', this.placeData());
    }
  }

  private seekFile(i: number, seconds: number): void {
    const s = Math.max(0, seconds);
    if (i === this.index) this.seconds = s;
    else this.playItem(i, s, this.wantsToPlay);
  }

  /** A position in book time, which may be in another file. */
  private seekBook(t: number): void {
    const total = this.durations.reduce((a, b) => a + b, 0);
    const target = Math.max(0, Math.min(t, total));
    let start = 0;
    for (let i = 0; i < this.durations.length; i++) {
      if (target < start + this.durations[i] || i === this.durations.length - 1)
        return this.seekFile(i, target - start);
      start += this.durations[i];
    }
  }

  /** One second of the device's time. */
  private step(): void {
    if (this.status !== 'playing') return;
    let left = this.rate;
    while (left > 0) {
      const room = this.durations[this.index] - this.seconds;
      if (left < room) {
        this.seconds += left;
        left = 0;
      } else if (this.index + 1 < this.urls.length) {
        left -= room;
        this.playItem(this.index + 1, 0, true);
      } else {
        this.seconds = this.durations[this.index];
        this.wantsToPlay = false;
        this.status = 'paused';
        this.emit('ended', this.placeData());
        this.emit('pause', this.placeData());
        return;
      }
    }
    if (this.sleep) {
      if (this.sleep.playingMs !== undefined) this.sleep.playingMs -= 1000;
      const byTime = this.sleep.playingMs !== undefined && this.sleep.playingMs <= 0;
      const byPlace = this.sleep.atBookSeconds !== undefined && this.bookSeconds() >= this.sleep.atBookSeconds;
      if (byTime || byPlace) return this.sleepStops();
    }
    this.emit('timeupdate', this.placeData());
  }

  private sleepStops(): void {
    this.sleep = null;
    this.sleepEndedAt = this.bookSeconds();
    this.wantsToPlay = false;
    this.status = 'paused';
    if (this.options.sleepEventOrder === 'pause-first') {
      this.emit('pause', this.placeData());
      this.emit('sleepEnd', this.placeData());
    } else {
      this.emit('sleepEnd', this.placeData());
      this.emit('pause', this.placeData());
    }
  }
}
