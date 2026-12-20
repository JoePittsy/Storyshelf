// The audio engine: one module-level <audio> element and a small store, outside React.
// Everything is driven by media events and real elapsed time, never timers, which background tabs and iOS throttle.
import { useSyncExternalStore } from 'react';
import { chapterIndexAt, nextChapterTarget, previousChapterTarget, type Chapter } from './chapters';
import { AbsError } from '../api/auth';
import { checkConnection, isNetworkError, isOffline, subscribeConnectivity } from '../api/connectivity';
import { absUrl } from '../api/server';
import { attachAirPlay } from './airplay';
import { makeAudio, type PlayerAudio } from './audioElement';
import { diag } from './diag';
import { coverOnDevice, localBook, onDevice, onDownloadsChanged, type LocalBook } from './localAudio';
import {
  endListening,
  flushListening,
  hasUnsent,
  onListeningSynced,
  recordListening,
  setBeforeSend,
  type SyncResult,
} from './localSessions';
import { localStart, placeOf, savePlace, type KnownPlace } from './places';
import {
  FINISH_WINDOW_S,
  finishedElsewhere,
  newerElsewhere,
  SAME_PLACE_S,
  whoWrote,
  type ServerPlace,
  type Writer,
} from './handoff';
import { recentSessions, serverPlace } from './handoffServer';
import { BIG_SEEK_SECONDS, recordJump } from './jumpLog';
import {
  installHandlers,
  leaveToNative,
  updateMetadata,
  updatePlaybackState,
  updatePositionState,
} from './mediaSession';
import { supportedMimeTypes } from './mime';
import { isRepeatFailure, srcNotSupportedError } from './failure';
import type { Progress as LibraryProgress } from '../api/libraries';
import { chooseStart, refreshedPosition, restoredPatch, restoredSeek, type Restorable } from './restore';
import {
  createRetryOnce,
  decide,
  freshAfterPause,
  GIVE_UP_MS,
  stalledFor,
  STALL_MS,
  wentQuiet,
  type Intent,
} from './resume';
import {
  UnsupportedFormatError,
  closeSession,
  openSession,
  ourDeviceId,
  saveProgress,
  syncSession,
  trackUrl,
  type PlaybackSession,
  type Progress,
} from './session';
import { clampRate, loadSettings, saveSettings } from './settings';
import { clampVolume, loadVolume, saveVolume } from './volume';
import { bookSpeed, forgetBookSpeeds, putBackBookSpeeds, rememberBookSpeed } from './bookSpeeds';
import { fellAsleepPlace, forgetFellAsleep, rememberFellAsleep } from './fellAsleep';
import { rewindSeconds, rewindTarget } from './rewind';
import { fadeLevel, sleepAtChapterEnd, sleepInMinutes, sleepRemainingMs, tickSleep, type SleepTimer } from './sleep';
import { forgetKeptSleep, keepSleep, keptSleep } from './sleepKept';
import { dueOnStop, dueWhilePlaying, markSynced, payload, startClock, tick } from './sync';
import { clampSeek, locate, toBookTime, totalDuration, type AudioTrack } from './timeline';

export type Status = 'idle' | 'loading' | 'playing' | 'paused' | 'error';
export type SleepChoice = 'off' | 'chapter' | { minutes: number } | { addMinutes: number };

/** A newer place for the loaded book, written by another device while this player sat paused (see handoff.ts). */
export interface Handoff {
  itemId: string;
  /** Book seconds: the server's place. */
  position: number;
  /** ms since the epoch: when the server got it. */
  lastUpdate: number;
  device: Writer;
}

/** What the player tells the screen about a hand-off it acted on without being asked (see `onHandoffNotice`). */
export type HandoffNotice =
  /** Play was pressed with a newer place elsewhere: the player took it. `from` is the place it left, for an Undo. */
  | { kind: 'adopted'; itemId: string; from: number; to: number; device: Writer }
  /** Another device moved the book while this one was playing. This one carried on; `at` is the other's place. */
  | { kind: 'conflict'; itemId: string; at: number; device: Writer }
  /**
   * Another device finished the book while this one was on it. This one carries on playing but sends nothing for the
   * book until the listener says so (`carryOnHere`): a sync from here would un-finish it.
   */
  | { kind: 'finished'; itemId: string; device: Writer };

/** A book finished on another device while this player was on it: see `finishedElsewhere` in handoff.ts. */
export interface FinishedElsewhere {
  itemId: string;
  /** Who finished it; unknown (name null) until the book's sessions have been looked at. */
  device: Writer;
  /** ms since the epoch: when the server got the finish. */
  lastUpdate: number;
}

export interface PlayerItem {
  id: string;
  title: string;
  author: string;
  coverUrl: string;
}

export interface PlayerState {
  status: Status;
  item: PlayerItem | null;
  /** Book seconds. */
  position: number;
  duration: number;
  chapters: Chapter[];
  /** -1 when there are no chapters or the position is in a gap. */
  chapterIndex: number;
  /** The speed playing now: the book's own (see bookSpeeds), or the default. */
  rate: number;
  /** The default speed, from Settings: for books that have no speed of their own. */
  defaultRate: number;
  skipBack: number;
  skipForward: number;
  /** Go back a little when playback resumes after a pause (see rewind). */
  rewindOnResume: boolean;
  /** The player's own volume, 0 to 1, for browsers that let a page set it (see volume.ts). */
  volume: number;
  /** Silenced, keeping the level. For this visit only: the app never opens muted. */
  muted: boolean;
  sleep: SleepTimer | null;
  /** Book seconds at the moment the sleep timer was set or changed: where the sleep progress window starts. */
  sleepFrom: number;
  error: string | null;
  /**
   * Playing, but waiting for audio to arrive (a slow or dropped connection). The screen shows it; the status stays
   * `playing`, since the listener asked for play and it carries on by itself.
   */
  buffering: boolean;
  /**
   * The book was put back on load: shown paused where it was left, but with no playback session and no audio loaded.
   * The first Play opens the session (`play()` runs, inside the click) and clears this.
   */
  restored: boolean;
  /** The book played to the end of its last file and stopped there. Cleared when it plays again, is moved, or another book starts. */
  ended: boolean;
  /** A newer place another device wrote while this book sat paused: offered, never jumped to. Play takes it; a move dismisses it. */
  handoff: Handoff | null;
  /**
   * The loaded book was finished on another device after this player last verified the server's place. Nothing is sent
   * for it while this is set (a sync from here would un-finish it); `carryOnHere` is the listener's way to resume.
   */
  finishedElsewhere: FinishedElsewhere | null;
}

const MSG_FORMAT = "This book's audio format can't play in this browser yet.";
const MSG_NETWORK = "Couldn't reach the server. Check your connection and try again.";
const MSG_OTHER = "Couldn't start this book. Try again in a moment.";
/** Play was pressed and nothing arrived for a while: a connection too weak to start the book. */
export const MSG_SLOW =
  "The book didn't start: nothing arrived from the server. Try again, or download it while you have a better signal.";
/** Offline, a book that isn't downloaded can't open: its audio streams from the server. */
export const MSG_OFFLINE = "You're offline. Download a book to listen with no connection.";

/** The settings part of the state, as stored. */
function settingsState(): Pick<PlayerState, 'rate' | 'defaultRate' | 'skipBack' | 'skipForward' | 'rewindOnResume'> {
  const s = loadSettings();
  return { ...s, defaultRate: s.rate };
}

const initial = (): PlayerState => ({
  status: 'idle',
  item: null,
  position: 0,
  duration: 0,
  chapters: [],
  chapterIndex: -1,
  ...settingsState(),
  volume: loadVolume(),
  muted: false,
  sleep: null,
  sleepFrom: 0,
  error: null,
  buffering: false,
  restored: false,
  ended: false,
  handoff: null,
  finishedElsewhere: null,
});

let state = initial();
const listeners = new Set<() => void>();
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => void listeners.delete(cb);
};
function set(patch: Partial<PlayerState>): void {
  state = { ...state, ...patch };
  // Only a playing book can be buffering: any other status ends it.
  if (state.buffering && state.status !== 'playing') state = { ...state, buffering: false };
  listeners.forEach((cb) => cb());
}

let audio: PlayerAudio | null = null;
// The native player (iPhone app) only.
let nativeBook: string | null = null; // the id of the session whose files it was given
let accountedMs = 0; // ms of playing put on the clock since then, to compare with native's own count (`playedMs`)
let deviceUrls: Map<number, string> | null = null; // a streaming book's downloaded files, for when the connection goes
/** The native player has the book, rather than a web element (the website, or a downloaded book offline). */
const onNative = (): boolean => audio?.native?.bookSeconds !== undefined;
let session: PlaybackSession | null = null;
let track: AudioTrack | null = null;
let clock = startClock(0);
let lastMs: number | null = null; // performance.now() at the last accounted playing moment
let pendingOffset = 0;
let ownChange = false; // from our own src change until its `loadstart`: the pause that implies isn't the listener's
let awaitingPlaying: number | null = null; // performance.now() of a play() that hasn't produced `playing` yet
let playSeq = 0; // bumped by every play() on the element, so a late rejection can tell it was superseded
let watchdog: ReturnType<typeof setTimeout> | undefined; // looks in on a play() that hasn't produced `playing`
// performance.now(): the last sign that the audio asked for is on its way (bytes arriving, or native still loading).
// A slow start that is getting somewhere is waited for, not reloaded from nothing or given up on.
let arrivedAt: number | null = null;
// Date.now() when the element last surely had a live stream: its file was loaded, or audio came out of it. How long a
// resume has been without one is measured from here, not from the `pause` event: iOS can deliver that event hours
// late (a call or another app stops the audio and the page is suspended before it hears), and a move made while
// paused must not make an old stream look new.
let aliveAt: number | null = null;
const retry = createRetryOnce();
let recovering = false;
let token = 0; // bumped by every play()/stop() so a slow session open can tell it was superseded
let lastRequest: { itemId: string; from?: number } | null = null;
// A restored book has no session, so nothing here syncs it. These hold what Play needs to start from the right place.
let movedHere: number | null = null; // book seconds: a deliberate seek, skip or chapter jump made since the restore
let restoredAt = 0; // ms: when the server last heard of the place the snapshot shows
let moveTimer: ReturnType<typeof setTimeout> | undefined;
let syncChain: Promise<void> = Promise.resolve();
let mimes: string[] | null = null;
// Date.now() when the listener (or the sleep timer) paused the book. A move or a play clears it. See `rewindOnResume`.
let pausedAt: number | null = null;
// The listener's own volume while the sleep timer fades it out; null when not fading.
let fadeFrom: number | null = null;
// Book seconds a file just pointed at will seek to once its metadata is in. Until then the element's clock reads 0 (a
// new src resets it), so `position()` gives this instead: a sync or a close in that moment sends the real place.
let pendingAt: number | null = null;
// A downloaded book plays from the device: its files' object URLs by track index, kept here so the `ended` handler and
// a reload can point the element at a file synchronously. Null when the book streams from the server.
let localSrc: Map<number, string> | null = null;
// The book is playing from the device with no server session behind `session` (offline): its listening is kept on the
// device and sent later (see localSessions.ts). No syncs, hand-off checks or close go to the server meanwhile.
let localSession = false;
// Book seconds where a local session's listening began.
let localFrom = 0;
// The server's last known place for a book, from the cached progress (see `setProgressLookup`).
let progressLookup: (itemId: string) => KnownPlace | undefined = () => undefined;

// Device hand-off (see handoff.ts). What the server last took from this player, and when it was sent, so a check can
// tell another device's write from this player's own.
let lastSent = 0;
let lastWriteAt = 0;
// Whether the place held here may be sent without asking the server first. A pause makes it false: from then until the
// listener chooses a place (Play, a move, taking the offer), another device may have moved on, and sending this place
// would lose theirs. Every write of the place goes through `doSync` or `detach`, which honour it.
let verified = true;
let checking: Promise<CheckResult> | null = null;
// Bumped by every move the listener makes, and by every book opened: a check that began before one is out of date.
let placeEpoch = 0;
// Date.now() when the last "another device was also playing" notice went out.
let conflictAt = -Infinity;
// Date.now() when the server's place for the loaded book was last read (a check, or the guard before a sync), or the
// session opened. A sync soon after one doesn't ask again.
let lastCheckedAt = 0;
// A page that is going away can't wait for an answer: these let a sync queued behind a read go at once.
const guardWaiters = new Set<() => void>();

const getMimes = (a: PlayerAudio) => (mimes ??= supportedMimeTypes(a));
const coverFor = (id: string) => absUrl(`/api/items/${id}/cover?width=512&format=jpeg`);

/** The element's real state, for the diagnostics log. */
function snap(extra?: Record<string, unknown>): Record<string, unknown> {
  return {
    paused: audio?.paused ?? null,
    rs: audio?.readyState ?? null,
    ns: audio?.networkState ?? null,
    ct: audio ? Math.round(audio.currentTime * 10) / 10 : null,
    st: state.status,
    vis: typeof document === 'undefined' ? null : document.visibilityState,
    ...extra,
  };
}
const note = (ev: string, extra?: Record<string, unknown>) => diag.log(ev, snap(extra));
const errInfo = (e: unknown) =>
  e instanceof Error ? { name: e.name, message: e.message } : { name: 'unknown', message: String(e) };

/** Lock-screen button follows the element, not our status. */
function syncPlaybackState(): void {
  if (audio && session) updatePlaybackState(audio.paused ? 'paused' : 'playing');
}

/** Metadata changes can make iOS forget the handlers, so install them again with every update. */
function setMetadata(item: PlayerItem | null, chapterTitle: string): void {
  updateMetadata(item, chapterTitle);
  installHandlers(mediaActions);
}

/** Book seconds, from the element. */
const position = (): number =>
  session && track && audio
    ? (pendingAt ?? audio.native?.bookSeconds ?? toBookTime(track, audio.currentTime))
    : state.position;

function silentWav(): string {
  const n = 800; // 0.1 s of 8-bit mono silence at 8 kHz
  const b = new Uint8Array(44 + n).fill(0x80);
  const v = new DataView(b.buffer);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + n, true);
  str(8, 'WAVEfmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, 8000, true);
  v.setUint32(28, 8000, true);
  v.setUint16(32, 1, true);
  v.setUint16(34, 8, true);
  str(36, 'data');
  v.setUint32(40, n, true);
  return `data:audio/wav;base64,${btoa(String.fromCharCode(...b))}`;
}

/** iOS only lets play() start inside the user's gesture, and an await ends the gesture. Calling it here, synchronously, unlocks the element for the real source later. */
function unlock(a: PlayerAudio): void {
  a.src = silentWav();
  a.play().catch(() => undefined);
}

function refresh(): void {
  const pos = position();
  const idx = chapterIndexAt(state.chapters, pos);
  const chapterChanged = idx !== state.chapterIndex;
  set({ position: pos, chapterIndex: idx });
  if (chapterChanged) setMetadata(state.item, state.chapters[idx]?.title ?? '');
}

function mediaPosition(): void {
  if (session) updatePositionState(position(), session.duration, state.rate);
}

/**
 * Send progress now, unless the place may be stale: after a pause nothing is sent until the server has been asked
 * whether another device has moved on (`verify`). If one has, a paused book offers that place and sends nothing; a
 * book that has just been played takes it, and sends that.
 */
function doSync(final = false): Promise<void> {
  if (!session || !audio) return Promise.resolve();
  keepPlace();
  if (verified) return send(final);
  // One sync waits for the answer; any that come due meanwhile are that one (it sends the place as it is then).
  held ??= verify()
    .then((r) => (verified || r === 'clear' || r === 'failed' ? send(final) : undefined))
    .finally(() => {
      held = null;
    });
  return held;
}
let held: Promise<void> | null = null;

/**
 * Send progress now. Serialised, so a slow sync can't be overtaken; a failed one keeps its listened time for the next.
 * Before it goes the server is asked whether another device has finished the book (`heldBack`), unless `final`: the
 * page is hiding or closing, and a sync waiting on an answer would never be sent.
 */
function send(final = false): Promise<void> {
  const cur = session;
  if (!cur || !audio) return Promise.resolve();
  const p: Progress = payload(clock, position(), cur.duration);
  clock = markSynced(p.currentTime);
  if (localSession) {
    keepListening(cur, p);
    return Promise.resolve();
  }
  syncChain = syncChain.then(async () => {
    if (!session || session.libraryItemId !== cur.libraryItemId) return;
    const skip = await heldBack(cur, p, final);
    if (!session || session.libraryItemId !== cur.libraryItemId) return;
    if (skip) {
      // Not lost: the listening stays on the clock, and goes with the place if the listener carries on from here.
      clock = { listened: clock.listened + p.timeListened, lastSynced: clock.lastSynced };
      return;
    }
    try {
      const before = session.id;
      const sentAt = Date.now();
      const active = await syncSession(session, p, mimes ?? []);
      if (session && session.libraryItemId === active.libraryItemId) {
        session = active;
        lastSent = p.currentTime;
        lastWriteAt = sentAt;
      }
      // Stopped while the server was re-opening a lost session: that new session is nobody's, so close it.
      else if (active.id !== before) void closeSession(active);
      diag.log('sync ok', { status: 200, reopened: active.id !== before, at: Math.round(p.currentTime) });
    } catch (e) {
      diag.log('sync failed', { status: e instanceof AbsError ? e.status : null, ...errInfo(e) });
      // Not lost: add it back so the next sync carries it.
      clock = { listened: clock.listened + p.timeListened, lastSynced: clock.lastSynced };
    }
  });
  return syncChain;
}

function syncIfDue(final = false): Promise<void> {
  return session && dueOnStop(clock, position()) ? doSync(final) : Promise.resolve();
}

/** How long a read of the server's place (for the finish guard) may take: a pause or a book change waits no longer. */
const GUARD_TIMEOUT_MS = 3000;
/** A sync within this of the last read of the server's place doesn't read it again. */
const GUARD_FRESH_MS = 2000;

/** Whether a book finished elsewhere is held back from sending `place`: a place near the end leaves a finish alone. */
const holdsFinish = (itemId: string, place: number, duration: number): boolean =>
  state.finishedElsewhere?.itemId === itemId && duration - place > FINISH_WINDOW_S;

/**
 * The server's place, read before a write that could undo a finish, or null when it can't be had in time (a page that
 * is going away, or a slow server): the write then goes, as it always did. Never throws.
 */
async function readBeforeWrite(itemId: string): Promise<ServerPlace | null> {
  let release: () => void = () => undefined;
  const leaving = new Promise<null>((resolve) => {
    release = () => resolve(null);
    guardWaiters.add(release);
  });
  try {
    return await within(Promise.race([serverPlace(itemId), leaving]), GUARD_TIMEOUT_MS);
  } catch (e) {
    diag.log('finish guard failed', errInfo(e));
    return null;
  } finally {
    guardWaiters.delete(release);
  }
}

/**
 * True when this sync must not go, because another device has finished the book since this player last verified the
 * server's place (ABS un-finishes a finished book when a sync moves its place off the end, and a sync's answer says
 * nothing of what the server held). Known already, or found by reading the server's place now: that is one small read
 * per sync, skipped when a check has just made one, when the place is at the very end (it keeps a finish a finish), and
 * when there is no server to ask. A read that fails or is cut short lets the sync go.
 */
async function heldBack(cur: PlaybackSession, p: Progress, final: boolean): Promise<boolean> {
  const id = cur.libraryItemId;
  if (holdsFinish(id, p.currentTime, cur.duration)) return true;
  if (final || localSession || isOffline() || cur.duration - p.currentTime <= FINISH_WINDOW_S) return false;
  if (Date.now() - lastCheckedAt < GUARD_FRESH_MS) return false;
  const server = await readBeforeWrite(id);
  if (!server || session?.libraryItemId !== id) return false;
  lastCheckedAt = Date.now();
  if (!finishedElsewhere(server, { position: p.currentTime, lastSent, lastWriteAt }, cur.duration)) return false;
  holdFinish(id, server);
  return true;
}

/** Keeps the loaded book's place on the device (see places.ts), and its sleep timer's time left. */
function keepPlace(): void {
  if (session && track) savePlace(session.libraryItemId, position());
  keepSleepTimer();
}

/**
 * Keeps the loaded book's sleep timer on the device so a reload brings it back (see sleepKept.ts), or forgets it when
 * the book has none. Called wherever the place is kept, so a running timer's time left is never more than a sync old,
 * and when the timer is set or changed. With no book loaded (before the last one is restored) there is nothing to say.
 */
function keepSleepTimer(): void {
  if (!state.item) return;
  if (state.sleep) keepSleep(state.item.id, state.sleep);
  else forgetKeptSleep();
}

/** A local session's sync: the listening goes in the device's queue, and on to the server when it can be reached. */
function keepListening(s: PlaybackSession, p: Progress): void {
  recordListening({
    itemId: s.libraryItemId,
    title: s.displayTitle,
    author: s.displayAuthor,
    duration: s.duration,
    startTime: localFrom,
    currentTime: p.currentTime,
    timeListened: p.timeListened,
  });
  if (!isOffline()) void flushListening();
}

/** The close's place is sent only if it can't undo a finish another device wrote (see `heldBack`). */
async function closeIsSafe(old: Detached, p: Progress): Promise<boolean> {
  if (isOffline() || old.s.duration - p.currentTime <= FINISH_WINDOW_S || Date.now() - old.checkedAt < GUARD_FRESH_MS)
    return true;
  const server = await readBeforeWrite(old.s.libraryItemId);
  return !server || !finishedElsewhere(server, { position: p.currentTime, ...old.sent }, old.s.duration);
}

/** Closes what `detach` let go of: the server session, or a local session's last listening. */
async function closeDetached(old: Detached): Promise<void> {
  if (!old.local) return closeSession(old.s, old.p && ((await closeIsSafe(old, old.p)) ? old.p : undefined));
  if (old.p) keepListening(old.s, old.p);
  endListening(old.s.libraryItemId);
  if (!isOffline()) await flushListening();
}

/**
 * Before a book opens a server session, the listening this device did offline goes first, so the place the server
 * opens at is current. Best effort, and never long: the book opens anyway.
 */
async function sendListeningFirst(): Promise<void> {
  await within(flushListening(), CHECK_TIMEOUT_MS).catch((e: unknown) => diag.log('local sessions late', errInfo(e)));
}

const savedListeners = new Set<() => void>();
/**
 * Calls back when the server has been given the latest progress for a stop: after a pause has synced, and after a
 * session has closed. Not on the periodic syncs while playing. Returns the unsubscribe.
 */
export function onProgressSaved(cb: () => void): () => void {
  savedListeners.add(cb);
  return () => void savedListeners.delete(cb);
}
const emitSaved = () => savedListeners.forEach((cb) => cb());

const endedListeners = new Set<(itemId: string) => void>();
/**
 * Calls back with the book's id when it has played to the end of its last file, once that final place has been sent
 * (ABS marks a book finished when its place reaches the end). Returns the unsubscribe.
 */
export function onBookEnded(cb: (itemId: string) => void): () => void {
  endedListeners.add(cb);
  return () => void endedListeners.delete(cb);
}

const offlineListeners = new Set<() => void>();
/** Calls back when Play was pressed for a book that can't open because the app is offline. Returns the unsubscribe. */
export function onOfflinePlay(cb: () => void): () => void {
  offlineListeners.add(cb);
  return () => void offlineListeners.delete(cb);
}

/** Play was pressed for a book that needs the server, offline: say so. The server is asked again now, in case the browser had it wrong, so the next tap can work. */
function offlinePlay(): void {
  note('play while offline');
  void checkConnection();
  offlineListeners.forEach((cb) => cb());
}

let lastFailAt: number | null = null;

function fail(e: unknown): void {
  awaitingPlaying = null;
  clearTimeout(watchdog);
  const now = performance.now();
  // The error event and the play() rejection report one failure twice; say it once.
  if (isRepeatFailure(lastFailAt, now)) return void diag.log('fail (repeat)', errInfo(e));
  lastFailAt = now;
  diag.log('fail', errInfo(e));
  const message =
    e instanceof UnsupportedFormatError
      ? MSG_FORMAT
      : isNetworkError(e)
        ? isOffline()
          ? MSG_OFFLINE
          : MSG_NETWORK
        : MSG_OTHER;
  set({ status: 'error', error: message });
  updatePlaybackState('paused');
}

/**
 * play() on the element, logged. A rejection that isn't a missing gesture gets one reload-and-retry, and so does an
 * abort nothing here caused: iOS can abort a play() on an element whose audio it took away while it sat paused.
 */
function startPlay(a: PlayerAudio, why = 'play'): void {
  const mine = ++playSeq;
  awaitingPlaying = performance.now();
  watch();
  note(`play() called (${why})`);
  a.play().then(
    () => note('play() resolved'),
    (e: unknown) => {
      note('play() rejected', errInfo(e));
      // Superseded by another play() (a new src), or by a pause: nothing to do.
      if (mine !== playSeq || awaitingPlaying === null) return;
      if (e instanceof DOMException && e.name === 'AbortError') {
        if (session && !reloadAndPlay('aborted')) giveUp('aborted');
        return;
      }
      if (e instanceof DOMException && e.name === 'NotAllowedError') return giveUp('not allowed'); // the browser wants a tap
      if (!reloadAndPlay('rejected')) fail(e);
    }
  );
}

/**
 * Looks in on the play() just asked for. The media events do this too (`checkStall`), but an element iOS has let go of
 * can fire none at all, and then nothing would ever notice. A backup only: a suspended page runs no timers, and the
 * wake-up events cover that.
 */
function watch(): void {
  const mine = playSeq;
  const pending = () => mine === playSeq && awaitingPlaying !== null;
  clearTimeout(watchdog);
  watchdog = setTimeout(() => {
    if (!pending()) return;
    checkStall('timer');
    if (!pending()) return; // reloaded: that play() has its own watch
    // Gives up once nothing has arrived for GIVE_UP_MS; while it is still arriving (a slow start), looks again later.
    const last = () => {
      if (!pending()) return;
      checkStall('timer'); // went quiet after a slow start: reload once, as for a stuck element
      if (!pending()) return;
      if (stalledFor(quietSince(), performance.now(), GIVE_UP_MS)) return giveUp('timer', MSG_SLOW);
      watchdog = setTimeout(look, STALL_MS);
    };
    // This timer may have slept with the web view while native played on: ask native before stopping it.
    const look = () => (onNative() ? void catchUpNative().then(last) : last());
    watchdog = setTimeout(look, GIVE_UP_MS - STALL_MS);
  }, STALL_MS);
}

/**
 * The play() asked for isn't going to play: back to paused, with a Play button to press, rather than left waiting.
 * `message` says why, for a give-up the listener didn't cause (a connection that sent nothing).
 */
function giveUp(why: string, message: string | null = null): void {
  note(`gave up (${why})`);
  clearTimeout(watchdog);
  awaitingPlaying = null;
  ownChange = false;
  if (audio && !audio.paused) audio.pause(); // its handler does the rest, when a book is loaded
  if (state.status !== 'paused' || message) set({ status: 'paused', error: message });
  updatePlaybackState('paused');
}

/** Since when play() has been waiting with nothing arriving: the later of the request and the last sign of progress. */
function quietSince(): number | null {
  if (awaitingPlaying === null) return null;
  return arrivedAt !== null && arrivedAt > awaitingPlaying ? arrivedAt : awaitingPlaying;
}

/** Reload the current track at the current position and play. False when nothing is loaded. */
function reload(why: string): boolean {
  if (!session || !track || !audio) return false;
  const here = audio.currentTime > 0 ? toBookTime(track, audio.currentTime) : state.position;
  const { track: tr, offset } = locate(session.audioTracks, here);
  note(`reload (${why})`, { to: Math.round(here) });
  set({ status: 'loading', error: null });
  load(tr, offset, true);
  return true;
}

/** `reload`, once per resume. False when it can't or already did. */
function reloadAndPlay(why: string): boolean {
  if (!session || !track || !audio) return false;
  return retry.attempt() && reload(`retry: ${why}`);
}

/** Called from events, wake-ups and the watchdog: if play() was asked for 3 s ago and nothing has played, reload (once). */
function checkStall(why: string): void {
  // Still arriving: a slow connection, not a stuck element. A reload would throw away what has come and start again.
  if (!stalledFor(quietSince(), performance.now(), STALL_MS)) return;
  // Native waits for the network itself, and may have been playing for an hour unheard: a reload would move it back.
  if (onNative()) void catchUpNative();
  else reloadAndPlay(`stalled, ${why}`);
}

/** Resume or pause the element, deciding on what it is doing rather than on what we last heard. */
function act(intent: Intent, why: string): void {
  const a = getAudio();
  note(`action ${intent} (${why})`);
  const todo = decide(intent, a.paused);
  if (todo === 'pause') return a.pause();
  // Play, from the lock screen or a headset, with the element saying it isn't paused. The system only offers Play when
  // it believes nothing is playing, and if no audio has come out for a while it is right: the element is stuck (an
  // interruption that never told the page, or a play() that never started). Load the file afresh, inside this action.
  if (todo === 'none' && intent === 'play' && session && track && stuck()) return void reload('play while stuck');
  if (todo !== 'play') return;
  // Offline, a book that streams can't carry on: say why rather than fail (a downloaded one plays from the device).
  if (session && track && !localSrc && isOffline()) {
    if (!playFromDevice('play while offline', true)) offlinePlay();
    return;
  }
  if (session && track) resume(a, why);
  else if (lastRequest) void play(lastRequest.itemId, lastRequest.from);
}

/**
 * Plays the loaded book after a pause. Runs synchronously inside the tap or the lock-screen action: iOS only lets
 * playback start there. After a long pause, or with the element broken, the file is loaded afresh rather than resumed,
 * since iOS may have dropped the stream (and, in a home-screen app, the page's hold on the audio) while it sat paused.
 */
function resume(a: PlayerAudio, why: string): void {
  const since = aliveAt ?? pausedAt; // read before anything below changes them
  takeNewerOnPlay();
  // Not `paused` any more: Play has been pressed. The button shows it, so a second tap can't land as a pause.
  set({ status: 'loading', error: null });
  if (rewindOnResume()) return; // crossed into another file: already loading it afresh
  const broken = !!a.error || a.networkState === HTMLMediaElement.NETWORK_NO_SOURCE;
  // Native keeps its own stream alive and reopens a dead file itself: reloading would only lose its place.
  if ((broken || (!onNative() && freshAfterPause(since, Date.now()))) && reload(broken ? 'no source' : 'long pause'))
    return;
  startPlay(a, why);
}

/** The element says it is playing, but no audio has come out of it for a while and no play() is still in its first moments. */
function stuck(): boolean {
  if (!audio || audio.paused || audio.ended) return false;
  if (awaitingPlaying !== null) return stalledFor(quietSince(), performance.now(), STALL_MS);
  return wentQuiet(aliveAt, Date.now());
}

/** Point the element at a track. Called synchronously from a gesture or the `ended` handler when autoplay is true. */
function load(tr: AudioTrack, offset: number, autoplay: boolean): void {
  if (!session) return;
  const a = getAudio();
  track = tr;
  ownChange = true;
  pendingOffset = offset;
  pendingAt = tr.startOffset + offset;
  aliveAt = Date.now();
  if (a.native && !localSrc && nativeBook !== session.id) {
    // The native player takes every file at once, and moves from one to the next by itself.
    nativeBook = session.id;
    accountedMs = 0;
    a.native.open({
      urls: session.audioTracks.map((t) => trackUrl(session as PlaybackSession, t.index)),
      durations: session.audioTracks.map((t) => t.duration),
      title: session.displayTitle,
      author: session.displayAuthor,
      coverUrl: coverFor(session.libraryItemId),
      skipBack: state.skipBack,
      skipForward: state.skipForward,
      rate: state.rate,
    });
  }
  a.src = localSrc?.get(tr.index) ?? trackUrl(session, tr.index);
  a.defaultPlaybackRate = a.playbackRate = state.rate; // loading a new src resets the rate to the default
  if (state.sleep) limitNative(); // native's `load` clears its limit
  if (autoplay) startPlay(a, 'load');
}

/** `move` false: native has already moved (a lock-screen skip or scrub), and only the engine's bookkeeping is left. */
function seekBook(t: number, move = true): void {
  // A move made while paused chooses where to start: no rewind on top of it. And the "fell asleep" offer has had its moment.
  pausedAt = null;
  forgetFellAsleep();
  // The listener has chosen a place: it may be sent, and a newer place on offer has had its moment too.
  placeEpoch++;
  verified = true;
  dismissHandoff(t);
  if (!session && state.restored) {
    // Nothing is loaded: move the place Play will start from.
    const r = restoredSeek(t, state.duration, state.chapters);
    movedHere = r.position;
    set(r);
    if (state.item) savePlace(state.item.id, r.position);
    // Nothing is syncing this book, so tell the server now: another device then sees the move, and it isn't a place only this tab knows.
    clearTimeout(moveTimer);
    moveTimer = setTimeout(flushMoved, MOVE_SAVE_MS);
    return;
  }
  if (!session || !audio) return;
  const target = clampSeek(t, totalDuration(session.audioTracks));
  const { track: tr, offset } = locate(session.audioTracks, target);
  if (!move) track = tr;
  else if (tr.index === track?.index) audio.currentTime = offset;
  else load(tr, offset, state.status === 'playing' || !audio.paused); // !paused: Play is pressed, not yet playing
  set({ position: target, chapterIndex: chapterIndexAt(state.chapters, target), ended: false });
  if (state.status !== 'playing') void syncIfDue();
  mediaPosition();
}

const MOVE_SAVE_MS = 500;

/** Send a move made on a session-less restored book as progress (PATCH /api/me/progress/:id). Best effort: Play still honours it. */
function flushMoved(): void {
  clearTimeout(moveTimer);
  moveTimer = undefined;
  if (movedHere === null || !state.restored || !state.item) return;
  const id = state.item.id;
  saveProgress(id, movedHere, state.duration).then(
    () => emitSaved(),
    (e: unknown) => diag.log('move not saved', errInfo(e))
  );
}

function accountPlayingTime(): number {
  const now = performance.now();
  const dt = lastMs === null ? 0 : Math.min(now - lastMs, 30_000); // a long gap means the page was suspended, not listened to
  lastMs = state.status === 'playing' ? now : null;
  accountedMs += dt;
  clock = tick(clock, dt / 1000);
  return dt;
}

/**
 * Rewinds a little when the book has been paused a while (see rewind.ts), before it plays again, so the first sync
 * after resuming already carries the new place. It isn't a jump: nothing goes in the history or the undo log. Once per
 * pause. True when the rewind crossed into another file and has already started that playing.
 */
function rewindOnResume(): boolean {
  const since = pausedAt;
  pausedAt = null;
  if (since === null || !state.rewindOnResume || !session || !track || !audio) return false;
  const from = position();
  const to = rewindTarget(from, rewindSeconds(Date.now() - since), state.chapters);
  if (to === from) return false;
  note('rewind on resume', { from: Math.round(from), to: Math.round(to) });
  set({ position: to, chapterIndex: chapterIndexAt(state.chapters, to) });
  const { track: tr, offset } = locate(session.audioTracks, to);
  if (tr.index !== track.index) {
    load(tr, offset, true);
    return true;
  }
  audio.currentTime = offset;
  mediaPosition();
  return false;
}

/**
 * Sets the volume to `level` (0..1) of the listener's own, for the sleep timer's fade; 1 puts it back.
 *
 * This is `audio.volume`, not Web Audio: routing the element through an AudioContext can stop playback in the
 * background on iOS. iOS Safari treats `volume` as read-only (the hardware buttons own it): there the setter does
 * nothing and reads still give 1, so the fade is silently skipped and the timer pauses at full volume, as before.
 */
function fadeTo(level: number): void {
  if (!audio) return;
  if (level >= 1) return restoreVolume();
  fadeFrom ??= audio.volume;
  audio.volume = Math.min(1, Math.max(0, fadeFrom * level));
}

/** Ends a sleep fade: the volume goes back to what the listener had. */
function restoreVolume(): void {
  if (fadeFrom === null || !audio) return;
  audio.volume = fadeFrom;
  fadeFrom = null;
}

/** The sleep timer is pausing the book at `stoppedAt`: offer back the place the listener was last surely awake. */
function rememberWhereAsleep(stoppedAt: number): void {
  const place = state.item && fellAsleepPlace(state.sleepFrom, state.chapters, stoppedAt);
  if (state.item && place) rememberFellAsleep({ itemId: state.item.id, ...place, stoppedAt });
}

function onTimeUpdate(): void {
  if (!session) return;
  // Native only sends `timeupdate` while playing: a Play from the lock screen that this view slept through.
  if (onNative() && (state.status === 'paused' || state.status === 'loading')) startedAway();
  if (state.status !== 'playing') return;
  aliveAt = Date.now();
  const dt = accountPlayingTime();
  if (state.sleep) {
    const pos = position();
    const r = tickSleep(state.sleep, dt, pos);
    set({ sleep: r.expired ? null : r.timer });
    if (r.expired) {
      forgetKeptSleep(); // ran out: a reload must not bring it back
      limitNative(); // nor may what is left of native's own count stop the next Play
      rememberWhereAsleep(pos);
      getAudio().pause(); // the pause handler syncs, and puts the volume back
    } else fadeTo(fadeLevel(sleepRemainingMs(r.timer, pos, state.rate)));
  }
  refresh();
  if (dueWhilePlaying(clock)) void doSync();
}

/** Native is playing and the engine hadn't heard: no rewind, no check (Play was pressed while this view slept). */
function startedAway(): void {
  note('playing while away');
  awaitingPlaying = null;
  clearTimeout(watchdog);
  pausedAt = null;
  aliveAt = Date.now();
  lastMs = performance.now();
  forgetFellAsleep();
  set({ status: 'playing', ended: false, error: null });
}

/** The sleep timer ran out: the book is stopped at `at`, and the timer is spent. */
function sleepRanOut(at: number): void {
  if (!state.sleep) return;
  set({ sleep: null });
  forgetKeptSleep();
  rememberWhereAsleep(at);
}

/**
 * The web view may have slept (the native player carries on, and its events are lost or late): read what it did, and show it.
 * Listening it did meanwhile is put on the clock from its own count, never more than it played.
 */
async function catchUpNative(): Promise<void> {
  const mine = session?.id;
  const n = await audio?.native?.catchUp();
  if (!n || !mine || session?.id !== mine) return;
  const missed = n.playedMs - accountedMs;
  if (missed > 2000) {
    clock = tick(clock, missed / 1000);
    if (state.sleep?.kind === 'minutes')
      set({ sleep: { ...state.sleep, remainingMs: state.sleep.remainingMs - missed } });
  }
  accountedMs = n.playedMs;
  if (n.status === 'waiting') arrivedAt = performance.now(); // native is still loading: a start that may yet come
  refresh(); // native's place, read just now
  if (n.status === 'playing' && (state.status === 'paused' || state.status === 'loading')) startedAway();
  else if (n.status === 'paused' && state.status === 'playing') {
    note('stopped while away');
    lastMs = null; // nothing more was listened to than the count above
    verified = false; // the place may be old news: the pause's sync asks the server before it sends
    if (n.sleepEndedAt !== null) sleepRanOut(n.sleepEndedAt);
    paused();
    void verify(); // another device may have moved on while this one slept
  }
  // Native says whether it is waiting for audio (a weak signal, or a dropped stream it is reopening) or has it.
  if (state.status === 'playing') set({ buffering: n.status === 'waiting' });
  if (state.status === 'playing') lastMs = performance.now(); // the time since the last event is in the count above
}

/** Tells the native player the sleep timer's limit, as the engine's own timer would reach it. */
function limitNative(): void {
  const s = state.sleep;
  audio?.native?.setSleep(
    !s ? {} : s.kind === 'minutes' ? { playingMs: Math.max(0, s.remainingMs) } : { atBookSeconds: s.endsAt - 0.5 }
  );
}

/** The loaded book has stopped playing: the listener paused it, or the sleep timer or the system did. */
function paused(): void {
  restoreVolume();
  // When it was last heard, where that is known: the `pause` event itself can arrive long after the audio stopped.
  pausedAt = state.status === 'playing' && aliveAt !== null ? aliveAt : Date.now();
  awaitingPlaying = null;
  clearTimeout(watchdog);
  accountPlayingTime();
  set({ status: 'paused' });
  updatePlaybackState('paused');
  refresh();
  void syncIfDue().then(emitSaved);
  // That sync carries the place just played. From here until the listener chooses a place, it isn't sent unchecked.
  verified = false;
  mediaPosition();
}

function getAudio(): PlayerAudio {
  if (audio) return audio;
  const a = makeAudio();
  audio = a;
  a.setAttribute('playsinline', '');
  a.preload = 'auto';
  a.volume = state.volume; // does nothing on iOS, where the hardware buttons own the volume
  a.muted = state.muted;
  attachAirPlay(typeof HTMLMediaElement !== 'undefined' && a instanceof HTMLMediaElement ? a : null);
  if (a.native) leaveToNative(true);

  for (const ev of ['play', 'waiting', 'stalled', 'suspend', 'emptied', 'loadstart', 'canplay', 'abort'])
    a.addEventListener(ev, () => note(`audio ${ev}`));
  installHandlers(mediaActions);

  a.addEventListener('loadstart', () => {
    ownChange = false; // any pause caused by our src change has fired by now
  });
  a.addEventListener('loadedmetadata', () => {
    if (pendingOffset > 0) a.currentTime = pendingOffset;
    pendingOffset = 0;
    pendingAt = null;
  });
  a.addEventListener('play', () => {
    if (session) updatePlaybackState('playing');
  });
  a.addEventListener('playing', () => {
    note('audio playing');
    if (!session) return;
    // Native playing with no Play of ours waiting: the lock screen or headphones, heard as it happens. It is a Play the
    // listener pressed, so it rewinds and looks for a newer place like one (`resume`); native has already started.
    if (onNative() && state.status === 'paused' && awaitingPlaying === null) {
      takeNewerOnPlay();
      rewindOnResume();
    }
    pausedAt = null;
    pendingAt = null; // playing comes after the metadata: the element's clock is right by now
    forgetFellAsleep();
    ownChange = false;
    recovering = false;
    awaitingPlaying = null;
    clearTimeout(watchdog);
    aliveAt = Date.now();
    retry.reset();
    lastMs = performance.now();
    set({ status: 'playing', ended: false, buffering: false });
    // iOS can ignore lock-screen handlers set before the element became the "now playing" one: set them all again now.
    setMetadata(state.item, state.chapters[state.chapterIndex]?.title ?? '');
    updatePlaybackState('playing');
    mediaPosition();
  });
  a.addEventListener('waiting', () => {
    if (session) accountPlayingTime();
    lastMs = null;
    if (state.status === 'playing') set({ buffering: true });
    if (session && isOffline() && playFromDevice('ran dry offline', true)) return;
    checkStall('waiting');
  });
  a.addEventListener('progress', () => {
    arrivedAt = performance.now();
  });
  a.addEventListener('stalled', () => checkStall('stalled'));
  a.addEventListener('suspend', () => checkStall('suspend'));
  a.addEventListener('pause', () => {
    note(ownChange ? 'audio pause (ours, ignored)' : 'audio pause');
    if (!session || a.ended) return;
    if (ownChange) return; // our own src change: not the listener pausing
    paused();
  });
  a.addEventListener('timeupdate', onTimeUpdate);
  // Native only. It moves from file to file by itself.
  a.addEventListener('trackchange', () => {
    const t = a.native && session?.audioTracks[a.native.fileIndex];
    if (t) track = t;
  });
  // Native's own sleep limit stopped the book; its `pause` follows (or came first) and is the pause.
  a.addEventListener('sleepEnd', () => {
    if (session && a.native) sleepRanOut(position());
  });
  // A lock-screen skip or scrub has already moved native: it is the listener choosing a place.
  a.addEventListener('remotecommand', () => {
    const r = a.native?.remote;
    if (!session || !r || !/^(skip|changePlayback)/.test(r.command)) return;
    const from = state.position;
    if (r.command.startsWith('change') && Math.abs(r.bookSeconds - from) > BIG_SEEK_SECONDS)
      recordJump(session.libraryItemId, from, { to: r.bookSeconds });
    seekBook(r.bookSeconds, false);
  });
  // Native only: events came too late to act on one by one.
  a.addEventListener('missed', () => void catchUpNative());
  a.addEventListener('seeked', mediaPosition);
  a.addEventListener('ended', () => {
    note('audio ended');
    if (!session || !track) return;
    accountPlayingTime();
    const tracks = session.audioTracks;
    const next = tracks[tracks.findIndex((t) => t.index === track?.index) + 1];
    // iOS needs src and play() inside this handler, on the same element, to carry on through a lock or background.
    if (next) return load(next, 0, true);
    restoreVolume();
    // The listener's own finish, at the end: it can't undo anyone's, so a finish elsewhere stops mattering here.
    set({ status: 'paused', position: totalDuration(tracks), ended: true, finishedElsewhere: null });
    updatePlaybackState('paused');
    const id = session.libraryItemId;
    void doSync().then(() => {
      emitSaved();
      endedListeners.forEach((cb) => cb(id));
    });
  });
  a.addEventListener('error', () => {
    note('audio error', { code: a.error?.code ?? null, message: a.error?.message ?? null });
    if (!session || !track) return;
    // A file on the device that won't play, with a server session open: stream the book instead.
    if (localSrc && !localSession) return streamInstead('local file failed');
    // Playing from the device with no server: nothing to re-open. One reload on a resume, then say it failed.
    if (localSession) {
      if (awaitingPlaying !== null && reloadAndPlay('error')) return;
      return fail(new Error(`local file failed (${a.error?.code ?? 'unknown'})`));
    }
    // Playing, or Play pressed and not yet playing (a resume whose reload failed): either way, carry on playing.
    const wasPlaying = state.status === 'playing' || awaitingPlaying !== null;
    if (isOffline() && playFromDevice('native failed offline', wasPlaying)) return;
    const notSupported = a.error?.code === 4; // MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED
    if (recovering || notSupported) {
      return fail(
        notSupported
          ? a.native
            ? new UnsupportedFormatError() // native said so: its own word, not the web view's
            : srcNotSupportedError(track.mimeType, (t) => a.canPlayType(t))
          : new TypeError()
      );
    }
    // First failure after a resume: reload the same track right here. A second one falls through to the session re-open below.
    if (awaitingPlaying !== null && reloadAndPlay('error')) return;
    // Often the server lost the session (restart). Syncing re-opens it, then carry on from where we were.
    recovering = true;
    const t = position();
    void doSync().then(() => {
      if (!session) return;
      if (isOffline() && playFromDevice('server gone', wasPlaying)) return; // the sync has just found out
      const { track: tr, offset } = locate(session.audioTracks, t);
      load(tr, offset, wasPlaying);
    });
  });
  return a;
}

if (typeof document !== 'undefined') {
  // iOS can drop Media Session handlers across a suspend, so put them back whenever the page wakes.
  const wake = (ev: string) => {
    note(ev);
    installHandlers(mediaActions);
    void catchUpNative();
    // The audio stopped while the page was asleep and the `pause` never came: catch up, so Play means play.
    if (session && audio?.paused && !audio.ended && state.status === 'playing' && !ownChange) {
      note('paused while away');
      paused();
    }
    syncPlaybackState();
    checkStall(ev);
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      note('visibilitychange hidden');
      keepPlace();
      guardWaiters.forEach((cb) => cb());
      void syncIfDue(true);
      flushMoved();
      diag.flush();
    } else wake('visibilitychange visible');
  });
  addEventListener('pagehide', () => {
    note('pagehide');
    keepPlace();
    guardWaiters.forEach((cb) => cb());
    void syncIfDue(true);
    flushMoved();
    diag.flush();
  });
  addEventListener('pageshow', (e) => wake(`pageshow${e.persisted ? ' (from cache)' : ''}`));
  document.addEventListener('freeze', () => {
    note('freeze');
    diag.flush();
  });
  document.addEventListener('resume', () => wake('resume'));
  diag.log('boot');
}

/** What `detach` let go of, for `closeDetached`. `local`: there was no server session behind it. */
interface Detached {
  s: PlaybackSession;
  p: Progress | undefined;
  local: boolean;
  /** What the server last took from this player, and when its place was last read, when the book was let go. */
  sent: { lastSent: number; lastWriteAt: number };
  checkedAt: number;
}

/** Stop using the current session: remember where it was, then silence the element. */
function detach(): Detached | null {
  const s = session;
  if (!s) return null;
  keepPlace();
  // Paused, and the place unchecked since: the close leaves the server's place alone (the pause sync already sent this
  // one), in case another device has moved on.
  // Nor does it send a place that would undo a finish another device wrote.
  const p =
    verified && !holdsFinish(s.libraryItemId, position(), s.duration)
      ? payload(clock, position(), s.duration)
      : undefined;
  const local = localSession;
  const sent = { lastSent, lastWriteAt };
  session = null;
  track = null;
  pendingAt = null;
  lastMs = null;
  pausedAt = null;
  aliveAt = null;
  awaitingPlaying = null;
  clearTimeout(watchdog);
  localSrc = null;
  deviceUrls = null;
  localSession = false;
  getAudio().pause();
  restoreVolume();
  return { s, p, local, sent, checkedAt: lastCheckedAt };
}

/** The book's files on the device fit the server session's tracks: the same files, so the same book times. */
function fits(tracks: AudioTrack[], b: LocalBook): boolean {
  return (
    tracks.length === b.item.tracks.length &&
    tracks.every((t) => {
      const saved = b.item.tracks.find((x) => x.index === t.index);
      return !!saved && b.urls.has(t.index) && Math.abs(saved.duration - t.duration) < 1;
    })
  );
}

/** The engine's session for a book played from the device with no server: its saved tracks, chapters and details. */
function sessionOnDevice(b: LocalBook): PlaybackSession {
  const audioTracks: AudioTrack[] = b.item.tracks.map((t) => ({
    index: t.index,
    startOffset: t.startOffset,
    duration: t.duration,
    contentUrl: '',
    mimeType: t.mimeType,
  }));
  return {
    id: 'local',
    libraryItemId: b.item.itemId,
    currentTime: 0,
    duration: b.item.duration || totalDuration(audioTracks),
    playMethod: 3,
    audioTracks,
    chapters: b.item.chapters,
    displayTitle: b.item.title,
    displayAuthor: b.item.author,
  };
}

/** A file on the device can't be used, and a server session is open: stream the book from where it is. */
function streamInstead(why: string): void {
  if (!session || !track || !audio || localSession || !localSrc) return;
  note(`streaming instead (${why})`);
  const wasPlaying = state.status === 'playing' || !audio.paused || awaitingPlaying !== null;
  const here = position();
  localSrc = null;
  leaveToNative(!!audio.native);
  const { track: tr, offset } = locate(session.audioTracks, here);
  load(tr, offset, wasPlaying);
}

/**
 * The connection has gone while native streams a book that is downloaded: carry on from the device's copy, through a web
 * element (native can't open its addresses). False when there is no copy, or native isn't what is playing.
 */
function playFromDevice(why: string, autoplay: boolean): boolean {
  if (!session || !deviceUrls || !onNative()) return false;
  note(`playing from the device (${why})`);
  const { track: tr, offset } = locate(session.audioTracks, position());
  localSrc = deviceUrls;
  deviceUrls = null;
  leaveToNative(false);
  if (autoplay) set({ status: 'loading', error: null });
  load(tr, offset, autoplay);
  return true;
}

/**
 * The loaded book's download was removed. With a server session it streams on from the same place. With none
 * (offline) it can't play on: it comes out of the player and goes back in paused where it was, as on a launch, so the
 * place is kept and Play says why it can't play until the connection is back.
 */
async function downloadRemoved(itemId: string): Promise<void> {
  note('download removed while loaded');
  if (!localSession) return streamInstead('download removed');
  const r = await release(itemId);
  if (r) restore(r.restorable, r.chapters);
}

/**
 * Whether the loaded local session has been checked against the server since the app came back online. Until then
 * its place isn't sent, so a newer place written elsewhere while this device was offline is offered, not overwritten.
 */
let reconciled = false;

if (typeof document !== 'undefined') {
  onDownloadsChanged(() => {
    const id = session?.libraryItemId;
    if (id && !onDevice(id)) deviceUrls = null;
    if (localSrc && id && !onDevice(id)) void downloadRemoved(id);
  });
  // Back online after listening offline: before that listening goes to the server, ask it whether another device has
  // moved the book on meanwhile (see `reconcile`). Going offline again means asking again when it is back.
  subscribeConnectivity(() => {
    if (isOffline()) reconciled = false;
  });
  setBeforeSend(reconcile);
  onListeningSynced(listeningSynced);
}

async function reconcile(): Promise<void> {
  if (!localSession || !session || reconciled || isOffline()) return;
  reconciled = true;
  note('handoff check (back online)');
  await verify();
}

/** What the server said to the listening this device sent (see localSessions.ts). */
function listeningSynced(results: SyncResult[]): void {
  const id = session?.libraryItemId;
  const ours = localSession && id ? results.filter((r) => r.libraryItemId === id && r.success) : [];
  // Lists and stats refresh, but not every ten seconds while a book plays on.
  if (results.some((r) => r.success && (r.libraryItemId !== id || state.status !== 'playing'))) emitSaved();
  const last = ours[ours.length - 1];
  if (!last) return;
  if (last.progressSynced) {
    lastSent = last.currentTime;
    lastWriteAt = Date.now();
  }
  // The server kept a newer place than this device's: offer it, or say another device was playing too.
  else void verify();
}

/** The server's last known place for a book: the cached progress (main.tsx wires it). Used when a book opens offline. */
export function setProgressLookup(fn: (itemId: string) => KnownPlace | undefined): void {
  progressLookup = fn;
}

/** Makes the player's <audio> element now rather than at the first Play, so AirPlay can offer its targets before then. */
export function prepareAudio(): void {
  getAudio();
}

export async function play(itemId: string, from?: number): Promise<void> {
  const a = getAudio();
  lastRequest = { itemId, from };
  if (session?.libraryItemId === itemId && track) {
    if (from !== undefined) seekBook(from);
    if (a.paused) resume(a, 'play()');
    return;
  }
  // Offline, only a downloaded book can open. Any other: say so and leave the player as it is (a restored book stays put).
  const offline = isOffline();
  if (offline && !onDevice(itemId)) return offlinePlay();
  // Everything up to the first await runs inside the click.
  // A restored book starts from the server's place unless the listener moved it here since (see `chooseStart`).
  const local = state.restored && state.item?.id === itemId ? movedHere : null;
  // An unmoved restored book was last heard of at `restoredAt` (ABS `lastUpdate`): that is how long it has been paused,
  // if the server still has the same place. With no time to go on, it starts exactly where it was.
  const pausedSince =
    state.restored && state.item?.id === itemId && local === null && from === undefined && restoredAt > 0
      ? { position: state.position, at: restoredAt }
      : null;
  // The listener may have set the sleep timer on this very book before pressing Play (the bedtime flow): the load
  // below must not clear it. Read here, before `set` flips `restored`; a failed open also leaves the book with no
  // session, and a retry is still the same book.
  const sameBook = state.item?.id === itemId && (state.restored || !session);
  clearTimeout(moveTimer);
  moveTimer = undefined;
  movedHere = null;
  const old = detach();
  unlock(a);
  const mine = ++token;
  set({ status: 'loading', error: null, restored: false, ended: false, handoff: null, finishedElsewhere: null });
  if (old) {
    await closeDetached(old);
    emitSaved();
  }
  // A downloaded book plays from the device: with a server session when the server can be reached (progress, stats and
  // hand-off work as for any book; only the audio comes from the device), else with none (see localSessions.ts).
  const onDisk = onDevice(itemId)
    ? localBook(itemId).catch((e: unknown) => {
        diag.log('download not readable', errInfo(e));
        return null;
      })
    : Promise.resolve(null);
  let opened: PlaybackSession | null = null;
  if (!offline) {
    if (hasUnsent(itemId)) {
      await sendListeningFirst();
      if (mine !== token) return;
    }
    try {
      // The iPhone app streams in chunks (see openSession): it starts in seconds on a weak signal. A downloaded book
      // keeps its own files' layout, so that the device's copy can take over if the connection goes.
      opened = await openSession(itemId, getMimes(a), !!a.native && !onDevice(itemId));
    } catch (e) {
      if (mine !== token) return;
      if (!isNetworkError(e) || !onDevice(itemId)) return fail(e);
      note('session not opened: playing from the device', errInfo(e));
    }
    if (mine !== token) return void (opened && closeSession(opened));
  }
  const book = await onDisk;
  if (mine !== token) return void (opened && closeSession(opened));
  if (!opened && !book) return fail(new Error('download not readable'));
  const s: PlaybackSession = opened ?? sessionOnDevice(book as LocalBook);
  const onServer = !!opened;
  if (book && onServer && !fits(s.audioTracks, book)) note('download differs from the server: streaming');
  session = s;
  localSession = !onServer;
  leaveToNative(!!a.native && onServer); // offline, a downloaded book plays in the web view and the web lock screen
  // Native streams a downloaded book from the server while it can be reached: it can't open a `blob:` address.
  const device = book && (!onServer || fits(s.audioTracks, book)) ? book.urls : null;
  localSrc = a.native && onServer ? null : device;
  deviceUrls = a.native && onServer ? device : null;
  verified = true;
  placeEpoch++;
  conflictAt = -Infinity;
  let startAt: number;
  if (onServer) {
    // The server holds the session's place, and whatever this starts from is chosen: nothing to check yet.
    lastSent = s.currentTime;
    lastWriteAt = Date.now();
    lastCheckedAt = lastWriteAt;
    startAt = chooseStart(from, local, s.currentTime);
    if (pausedSince && state.rewindOnResume && Math.abs(s.currentTime - pausedSince.position) < 1)
      startAt = rewindTarget(startAt, rewindSeconds(Date.now() - pausedSince.at), s.chapters);
  } else {
    // No server: the newest place known here, this device's own or the server's last known (see `localStart`).
    const saved = placeOf(itemId);
    const known = progressLookup(itemId);
    const st = localStart(from, local, saved, known);
    startAt = st.position;
    if (pausedSince && state.rewindOnResume && st.at && Math.abs(st.position - pausedSince.position) < 1)
      startAt = rewindTarget(startAt, rewindSeconds(Date.now() - st.at), s.chapters);
    // For the hand-off check once the server is back: the latest of the server's places this device knew of.
    lastSent = startAt;
    lastWriteAt = Math.max(saved?.updatedAt ?? 0, known?.lastUpdate ?? 0);
    reconciled = false;
    note('playing from the device, offline', { at: Math.round(startAt) });
  }
  clock = startClock(startAt);
  const cover = !onServer && book?.cover ? book.cover : coverFor(itemId);
  const item: PlayerItem = { id: itemId, title: s.displayTitle, author: s.displayAuthor, coverUrl: cover };
  const start = clampSeek(startAt, totalDuration(s.audioTracks));
  localFrom = start;
  const { track: tr, offset } = locate(s.audioTracks, start);
  set({
    item,
    chapters: s.chapters,
    duration: s.duration,
    position: start,
    chapterIndex: chapterIndexAt(s.chapters, start),
    ...carriedSleep(sameBook, s.chapters, start),
    rate: rateFor(itemId),
  });
  setMetadata(item, s.chapters[chapterIndexAt(s.chapters, start)]?.title ?? '');
  keepSleepTimer(); // another book starts with no timer, so none is kept; the same book's carried one is
  load(tr, offset, true);
}

/**
 * The sleep timer a book's load keeps. Another book starts with none. The same book (a restored one, set a timer on
 * before its first Play) keeps its timer: a minutes one unchanged, since it only counts down while playing; a chapter
 * one is worked out again for the place playback really starts at, which a rewind after a long pause or a hand-off can
 * have moved out of the chapter the timer was set in. Listening starts from `start`, so the sleep window does too.
 */
function carriedSleep(
  sameBook: boolean,
  chapters: Chapter[],
  start: number
): Pick<PlayerState, 'sleep'> & Partial<Pick<PlayerState, 'sleepFrom'>> {
  const was = state.sleep;
  if (!sameBook || !was) return { sleep: null };
  return { sleep: was.kind === 'chapter' ? sleepAtChapterEnd(chapters, start) : was, sleepFrom: start };
}

/**
 * Puts a book into the player paused where the listener left it, so the mini player is there on load. It opens no
 * session and loads no audio: the first Play does, through `play()`. Does nothing once anything is in the player.
 */
export function restore(given: Restorable, chapters: Chapter[]): void {
  if (state.status !== 'idle' || state.item) return;
  // A place left here since the server last heard (listening offline not yet sent) is the later one.
  const mine = placeOf(given.id);
  const r =
    mine && mine.updatedAt > given.updatedAt ? { ...given, position: mine.position, updatedAt: mine.updatedAt } : given;
  // Offline the server's cover can't load: a downloaded book has its own.
  const cover = (isOffline() && coverOnDevice(r.id)) || coverFor(r.id);
  const patch = restoredPatch(r, cover, chapters);
  lastRequest = { itemId: r.id }; // no `from`: Play starts from the server's place, or from a move made here
  movedHere = null;
  restoredAt = r.updatedAt;
  set({ ...patch, rate: rateFor(r.id), ...restoredSleep(r.id, chapters, patch.position) });
  setMetadata(patch.item, chapters[patch.chapterIndex]?.title ?? '');
}

/**
 * The sleep timer this device kept for the book (see sleepKept.ts), as the restored book shows it: a minutes timer with
 * the time it had left (nothing counted down while the book sat paused), an end-of-chapter one worked out for the
 * restored place (Play works it out again for where playback really starts: see `carriedSleep`). A timer kept for
 * another book, or too old, is forgotten here, so it can't come back for a later one.
 */
function restoredSleep(
  itemId: string,
  chapters: Chapter[],
  at: number
): Pick<PlayerState, 'sleep'> & Partial<Pick<PlayerState, 'sleepFrom'>> {
  const kept = keptSleep(itemId);
  if (!kept) {
    forgetKeptSleep();
    return { sleep: null };
  }
  const sleep = kept.kind === 'chapter' ? sleepAtChapterEnd(chapters, at) : kept;
  return sleep ? { sleep, sleepFrom: at } : { sleep: null };
}

/**
 * The server's progress has been fetched again (the tab woke, or got focus): if it has a later place for the restored
 * book than the snapshot, show that, so the mini player never reads as truth with another device's place behind it.
 * A place moved here is left alone.
 */
export function refreshRestored(progress: Map<string, LibraryProgress>): void {
  if (!state.restored || !state.item) return;
  const p = progress.get(state.item.id);
  const server = p && {
    id: state.item.id,
    position: p.currentTime ?? 0,
    lastUpdate: p.lastUpdate ?? 0,
    isFinished: p.isFinished,
  };
  const pos = refreshedPosition({ id: state.item.id, updatedAt: restoredAt, movedHere: movedHere !== null }, server);
  if (pos === null || !server) return;
  restoredAt = server.lastUpdate;
  const r = restoredSeek(pos, state.duration, state.chapters);
  set(r);
  setMetadata(state.item, state.chapters[r.chapterIndex]?.title ?? '');
}

export function toggle(): void {
  act('toggle', 'ui');
}

export function seek(t: number): void {
  // A big move leaves the place it came from in the book's history. Shorter ones go through usePlayerJump, which logs its own.
  if (state.item && Math.abs(t - position()) > BIG_SEEK_SECONDS) recordJump(state.item.id, position(), { to: t });
  seekBook(t);
}
export const skip = (dir: -1 | 1): void => seekBook(position() + (dir < 0 ? -state.skipBack : state.skipForward));
export const previousChapter = (): void => seekBook(previousChapterTarget(state.chapters, position()));
export function nextChapter(): void {
  const t = nextChapterTarget(state.chapters, position());
  if (t !== null) seekBook(t);
}

/** The speed a book plays at: its own, or the default. */
const rateFor = (id: string): number => bookSpeed(id) ?? state.defaultRate;

function applyRate(r: number): void {
  const a = getAudio();
  a.defaultPlaybackRate = a.playbackRate = r;
  set({ rate: r });
  mediaPosition();
}

function persist(): void {
  saveSettings({
    rate: state.defaultRate,
    skipBack: state.skipBack,
    skipForward: state.skipForward,
    rewindOnResume: state.rewindOnResume,
  });
}

/** The player's speed control: the book in the player keeps this speed (with no book, it sets the default). */
export function setRate(rate: number): void {
  const r = clampRate(rate);
  applyRate(r);
  if (state.item) return rememberBookSpeed(state.item.id, r, state.defaultRate);
  set({ defaultRate: r });
  persist();
}

/** Settings' default speed, for books with no speed of their own. The book in the player follows it if it has none. */
export function setDefaultRate(rate: number): void {
  const r = clampRate(rate);
  set({ defaultRate: r });
  persist();
  if (!state.item || bookSpeed(state.item.id) === undefined) applyRate(r);
}

/** Every book back on the default speed. Returns an Undo. */
export function resetBookSpeeds(): () => void {
  const was = forgetBookSpeeds();
  if (state.item) applyRate(state.defaultRate);
  return () => {
    putBackBookSpeeds(was);
    if (state.item) applyRate(rateFor(state.item.id));
  };
}

/** The player's volume, 0 to 1. Choosing a level above zero unmutes. Kept for this device. */
export function setVolume(level: number): void {
  const v = clampVolume(level);
  restoreVolume(); // mid-fade: the level changes under the fade, and the next tick fades from the new one
  const muted = v > 0 ? false : state.muted;
  if (audio) {
    audio.volume = v;
    audio.muted = muted;
  }
  set({ volume: v, muted });
  saveVolume(v);
}

/** Silences the player, or lets it be heard again at the level it had. */
export function setMuted(muted: boolean): void {
  if (audio) audio.muted = muted;
  set({ muted });
}

export function setSkip(back: number, forward: number): void {
  set({ skipBack: back, skipForward: forward });
  persist();
  audio?.native?.setSkip(back, forward);
}

export function setRewindOnResume(on: boolean): void {
  set({ rewindOnResume: on });
  persist();
}

export function setSleep(choice: SleepChoice): void {
  setSleepHere(choice);
  limitNative();
}

function setSleepHere(choice: SleepChoice): void {
  restoreVolume(); // changed or turned off mid-fade: the next tick fades again if it should
  if (choice === 'off') {
    set({ sleep: null });
    return forgetKeptSleep();
  }
  if (typeof choice === 'object' && 'addMinutes' in choice) {
    // More time on the running minutes timer, from where it is: its window (`sleepFrom`) is the same listening. It has
    // no row of its own length now, so `minutes` goes. With no minutes timer there is nothing to add to.
    const was = state.sleep;
    if (was?.kind !== 'minutes') return;
    set({ sleep: { kind: 'minutes', remainingMs: was.remainingMs + choice.addMinutes * 60_000 } });
    return keepSleepTimer();
  }
  set({
    sleep: choice === 'chapter' ? sleepAtChapterEnd(state.chapters, position()) : sleepInMinutes(choice.minutes),
    sleepFrom: position(),
  });
  keepSleepTimer();
}

/** Stop, forget the book and close the server session (best effort). */
export async function stop(): Promise<void> {
  token++;
  const old = detach();
  if (audio) {
    audio.removeAttribute('src');
    audio.load();
  }
  lastRequest = null;
  movedHere = null;
  clearTimeout(moveTimer);
  const { defaultRate, skipBack, skipForward, rewindOnResume, volume, muted } = state;
  set({ ...initial(), rate: defaultRate, defaultRate, skipBack, skipForward, rewindOnResume, volume, muted });
  forgetKeptSleep(); // the book is forgotten, and so is its timer (signing out stops the player first)
  updateMetadata(null, '');
  updatePlaybackState('none');
  if (old) {
    // A sync already on its way finishes first, so the close (with the final place) is the last word the server hears.
    await syncChain;
    await closeDetached(old);
    emitSaved();
  }
}

// ---- Device hand-off ----------------------------------------------------------------------------------------------

type CheckResult = 'clear' | 'offered' | 'adopted' | 'conflict' | 'finished' | 'failed' | 'stale';

/** A check that hasn't heard back by then has failed: it must never hold a playing book's syncs back for long. */
const CHECK_TIMEOUT_MS = 8000;
/** After saying another device was also playing, say it again only after this long. */
const CONFLICT_QUIET_MS = 15 * 60_000;

const noticeListeners = new Set<(n: HandoffNotice) => void>();
/** Calls back when the player took a newer place on Play, or carried on over another device's. Returns the unsubscribe. */
export function onHandoffNotice(cb: (n: HandoffNotice) => void): () => void {
  noticeListeners.add(cb);
  return () => void noticeListeners.delete(cb);
}
const notify = (n: HandoffNotice) => noticeListeners.forEach((cb) => cb(n));

function within<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('timed out')), ms)));
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

/** The element is playing, or about to: Play has been pressed and `playing` hasn't come yet. */
const playingHere = (): boolean => state.status === 'playing' || (!!audio && !audio.paused);

/** One check at a time: callers that come while one is out share its answer. */
function verify(): Promise<CheckResult> {
  checking ??= check().finally(() => {
    checking = null;
  });
  return checking;
}

/** Who wrote the server's newer place, from the book's latest sessions. Best effort: unknown on any failure. */
async function writerOf(itemId: string, place: ServerPlace): Promise<Writer> {
  try {
    return whoWrote(await within(recentSessions(itemId), CHECK_TIMEOUT_MS), place, ourDeviceId());
  } catch {
    return { name: null, sameBrowser: false };
  }
}

/**
 * Asks the server for the loaded book's place and acts on a newer one written elsewhere (see `newerElsewhere`):
 * - paused: it is offered (`handoff`), and nothing is sent;
 * - Play has been pressed since the pause (`verified` false): the player takes it, and says so for an Undo;
 * - playing on (`verified`): a conflict. This player carries on and wins at its next sync; a notice says another device
 *   was playing too, and their place goes in this visit's History.
 * A finish written elsewhere is the exception to all three (see `holdFinish`): a place is only moved, a finish is the
 * listener's record of having reached the end, and this player's next sync would undo it. While this player plays, it
 * stops sending and says so; it never takes the finish as a place to jump to, and never wins over it unasked.
 * Nothing newer while playing makes the place safe to send. A move made, or another book opened, while the question was
 * out makes the answer stale: it is dropped.
 */
async function check(): Promise<CheckResult> {
  const item = state.item;
  if (!session || !item || session.libraryItemId !== item.id) return 'stale';
  // Playing from the device offline: there is no server to ask. This place is the listener's until it is back.
  if (localSession && isOffline()) {
    if (playingHere()) verified = true;
    return 'clear';
  }
  const epoch = placeEpoch;
  const duration = session.duration;
  const still = () => placeEpoch === epoch && session?.libraryItemId === item.id;
  let server: ServerPlace | null;
  try {
    server = await within(serverPlace(item.id), CHECK_TIMEOUT_MS);
  } catch (e) {
    diag.log('handoff check failed', errInfo(e));
    if (!still()) return 'stale';
    // No way to tell. Play was pressed here, so this place goes on being sent, as it always did.
    if (playingHere()) verified = true;
    return 'failed';
  }
  if (!still()) return 'stale';
  lastCheckedAt = Date.now();
  if (finishedElsewhere(server, { position: position(), lastSent, lastWriteAt }, duration)) {
    // Not a place to offer: a finish. While this plays, say so and hold back its syncs (see `holdFinish`). Paused, nothing
    // is being sent, and Play asks again.
    if (playingHere()) {
      verified = true;
      holdFinish(item.id, server as ServerPlace);
    }
    return 'finished';
  }
  // No finish to hold back from any more: the book was started again elsewhere, or this player has caught up with its end.
  if (state.finishedElsewhere?.itemId === item.id) set({ finishedElsewhere: null });
  if (!newerElsewhere(server, { position: position(), lastSent, lastWriteAt })) {
    if (state.handoff) set({ handoff: null });
    if (playingHere()) verified = true;
    return 'clear';
  }
  const place = server as ServerPlace;
  const device = await writerOf(item.id, place);
  if (!still()) return 'stale';
  const h: Handoff = { itemId: item.id, position: place.currentTime, lastUpdate: place.lastUpdate, device };
  diag.log('handoff', { at: Math.round(h.position), here: Math.round(position()), playing: playingHere(), verified });
  if (playingHere()) {
    if (verified) {
      conflict(h);
      return 'conflict';
    }
    adopt(h);
    return 'adopted';
  }
  if (state.status !== 'paused') return 'stale';
  const cur = state.handoff;
  if (!cur || cur.position !== h.position || cur.lastUpdate !== h.lastUpdate || cur.device.name !== h.device.name)
    set({ handoff: h });
  return 'offered';
}

/** Takes another device's newer place: Play was pressed with it newer. The place left goes in History, and Undo is offered. */
function adopt(h: Handoff): void {
  const from = position();
  recordJump(h.itemId, from, { to: h.position });
  seekBook(h.position); // a chosen place now: the offer goes, and it is sent
  notify({ kind: 'adopted', itemId: h.itemId, from, to: h.position, device: h.device });
}

/**
 * Another device finished the book while this one is on it: nothing goes to the server for it until the listener says
 * so (`carryOnHere`), because the next sync would un-finish it and put it back in Continue listening at this place. The
 * listener is told, and the player stays as it is: nothing is cut off, and nothing is lost that carrying on can't undo
 * (the listening stays on the clock). Said once for each finish, however many checks find it.
 */
function holdFinish(itemId: string, server: ServerPlace): void {
  const was = state.finishedElsewhere;
  if (was?.itemId === itemId && was.lastUpdate === server.lastUpdate) return;
  diag.log('finished elsewhere', { at: Math.round(position()), playing: playingHere() });
  set({ finishedElsewhere: { itemId, device: { name: null, sameBrowser: false }, lastUpdate: server.lastUpdate } });
  void writerOf(itemId, server).then((device) => {
    const now = state.finishedElsewhere;
    if (now?.itemId !== itemId || now.lastUpdate !== server.lastUpdate) return; // carried on, or moved on, meanwhile
    set({ finishedElsewhere: { ...now, device } });
    notify({ kind: 'finished', itemId, device });
  });
}

/**
 * The listener's answer to "finished on another device": carry on from here. This player's place is sent now, and from
 * then on, as the listener's own choice: it un-finishes the book (ABS does that when a place away from the end is sent),
 * which is what starting the book again means. Does nothing when no finish is being held.
 */
export function carryOnHere(): void {
  const f = state.finishedElsewhere;
  if (!f) return;
  set({ finishedElsewhere: null });
  if (!session || session.libraryItemId !== f.itemId) return;
  note('carry on over a finish elsewhere');
  // The finish is acknowledged: the server's place as of then is verified, so the next read doesn't find it again.
  lastWriteAt = Math.max(lastWriteAt, f.lastUpdate);
  placeEpoch++;
  verified = true;
  void doSync();
}

/** Another device moved the book while this one played: this one wins. Their place stays in History, a tap away. */
function conflict(h: Handoff): void {
  recordJump(h.itemId, h.position, { device: true });
  if (Date.now() - conflictAt < CONFLICT_QUIET_MS) return;
  conflictAt = Date.now();
  notify({ kind: 'conflict', itemId: h.itemId, at: h.position, device: h.device });
}

/** A move to `t`: the newer place on offer goes. Unless `t` is that place, it stays in this visit's History. */
function dismissHandoff(t: number): void {
  const h = state.handoff;
  if (!h) return;
  if (Math.abs(t - h.position) > SAME_PLACE_S) recordJump(h.itemId, h.position, { device: true });
  set({ handoff: null });
}

/**
 * Play after a pause: a newer place on offer is taken now, inside the gesture, so the old place never plays. With no
 * offer, and nothing chosen since the pause, the server is asked while it plays; its syncs wait for the answer.
 */
function takeNewerOnPlay(): void {
  const h = state.handoff;
  if (h && h.itemId === state.item?.id) adopt(h);
  else if (!verified) void verify();
}

/**
 * Asks the server whether another device has a newer place for the loaded book: when the page wakes or gets focus, and
 * now and then while it is open (see HandoffWatch). A book with no session (restored on load) is refreshed by
 * RestoreLastBook instead.
 */
export function checkHandoff(why: string): Promise<void> {
  if (!session || (state.status !== 'paused' && state.status !== 'playing')) return Promise.resolve();
  if (why !== 'tick') note(`handoff check (${why})`);
  return verify().then(() => undefined);
}

/** What the player held for a book `release` took out of it: enough to put it back, paused, with `restore`. */
export interface Released {
  restorable: Restorable;
  chapters: Chapter[];
}

/**
 * Takes a book out of the player before its progress is changed behind the player's back (marked finished or not, or
 * reset), so nothing the player sends afterwards (a sync, the close, a restored book's move) can undo the change. The
 * place it had reaches the server first: a playing book's last sync and close, or a restored book's unsaved move. Then
 * the player is empty. Resolves with what it held, or null when the book isn't in it (nothing is touched).
 */
export async function release(itemId: string): Promise<Released | null> {
  const opening = state.status === 'loading' && lastRequest?.itemId === itemId;
  if (state.item?.id !== itemId && !opening) return null;
  const held = state.item?.id === itemId ? state.item : null;
  const out: Released | null = held && {
    restorable: {
      id: itemId,
      title: held.title,
      author: held.author,
      duration: state.duration,
      position: position(),
      updatedAt: 0,
    },
    chapters: state.chapters,
  };
  const moved = state.restored ? movedHere : null;
  const duration = state.duration;
  await stop();
  if (moved !== null)
    await saveProgress(itemId, moved, duration).catch((e: unknown) => diag.log('move not saved', errInfo(e)));
  return out;
}

const mediaActions = {
  play: () => act('play', 'lock screen'),
  pause: () => act('pause', 'lock screen'),
  skipBack: () => {
    note('action seekbackward');
    skip(-1);
  },
  skipForward: () => {
    note('action seekforward');
    skip(1);
  },
  previous: () => {
    note('action previoustrack');
    previousChapter();
  },
  next: () => {
    note('action nexttrack');
    nextChapter();
  },
  seekTo: (t: number) => {
    note('action seekto', { to: Math.round(t) });
    seek(t);
  },
};

const actions = {
  play,
  toggle,
  seek,
  skip,
  previousChapter,
  nextChapter,
  setRate,
  setDefaultRate,
  resetBookSpeeds,
  setSkip,
  setRewindOnResume,
  setVolume,
  setMuted,
  setSleep,
  stop,
};

export function usePlayer(): PlayerState & typeof actions {
  const s = useSyncExternalStore(subscribe, () => state);
  return { ...s, ...actions };
}
