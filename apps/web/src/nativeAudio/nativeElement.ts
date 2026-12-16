// A stand-in for the engine's <audio> element, backed by the native player (NativePlayerPlugin). The engine keeps
// driving "an element"; this turns that into plugin calls and the plugin's events into element events. It keeps the
// last place native reported (moved at once by a seek of ours) so the engine can read it synchronously.
//
// A downloaded book played offline has `blob:` addresses native can't open: those go to a real web element held beside.
// Only types come from ./plugin, so this file never pulls @capacitor/core in by itself.
import type { NativeHooks, PlayerAudio } from '../player/audioElement';
import type { NativePlayerPlugin } from './plugin';

type Data = Record<string, unknown>;
type OpenArgs = Parameters<NativeHooks['open']>[0];

const EVENTS = [
  'play',
  'playing',
  'pause',
  'waiting',
  'timeupdate',
  'ended',
  'error',
  'sleepEnd',
  'trackchange',
  'remoteCommand',
  'interruption',
];
// An event older than this was held up while the web view slept. Acting on it would rewind a Play pressed long ago, or
// send an old place: native's state is read once instead.
const LATE_MS = 3000;
const MEDIA_ERR_NETWORK = 2;
const MEDIA_ERR_SRC_NOT_SUPPORTED = 4;
// AVFoundation's "can't read or decode this file" codes (file format not recognised, no decoder, not supported, parse).
const UNSUPPORTED = new Set([-11828, -11833, -11838, -11853]);

export function createNativeAudio(plugin: NativePlayerPlugin): PlayerAudio {
  const handlers = new Map<string, (() => void)[]>();
  const relayed = new Set<string>();
  let web: HTMLAudioElement | null = null;
  let useWeb = false;
  let book: OpenArgs | null = null;
  let starts: number[] = [];
  let loaded = false; // plugin.load has been sent for `book`
  let armed = false; // `src` names one of the book's files
  let opening = false;
  let file = 0;
  let sec = 0;
  let paused = true;
  let ended = false;
  let error: PlayerAudio['error'] = null;
  let rate = 1;
  let volume = 1;
  let muted = false;
  let remote: NativeHooks['remote'] = null;
  let missed = false; // a late event has asked for a catch-up that hasn't finished yet
  let movedAt = 0; // ms since the epoch: our last move. A place native sent before it is the old one.
  const quiet = () => undefined;

  const fire = (ev: string) =>
    handlers
      .get(ev)
      ?.slice()
      .forEach((cb) => cb());
  const webEl = (): HTMLAudioElement => {
    if (!web) {
      web = new Audio();
      for (const ev of handlers.keys()) relay(ev);
    }
    return web;
  };
  const relay = (ev: string) => {
    if (!web || relayed.has(ev)) return;
    relayed.add(ev);
    web.addEventListener(ev, () => useWeb && fire(ev));
  };
  const goWeb = () => {
    if (useWeb) return;
    useWeb = true;
    if (loaded) void plugin.stop().catch(quiet);
    loaded = armed = false;
    const w = webEl();
    w.setAttribute('playsinline', '');
    w.preload = 'auto';
    w.volume = volume;
    w.muted = muted;
  };
  /** The place native reported (or the target of a seek made here). */
  const take = (d: { index?: unknown; seconds?: unknown; at?: unknown }) => {
    if (typeof d.at === 'number' && d.at < movedAt) return;
    if (typeof d.index === 'number' && d.index !== file) {
      file = d.index;
      sec = 0;
      fire('trackchange');
    }
    if (typeof d.seconds === 'number') sec = d.seconds;
  };
  const openFile = (i: number) => {
    file = i;
    sec = 0;
    movedAt = Date.now();
    ended = false;
    error = null;
    armed = true;
    opening = true; // the engine sets `currentTime` in `loadedmetadata`: that is the place to start at
    fire('loadstart');
    fire('loadedmetadata');
    opening = false;
    const call = loaded
      ? plugin.seek({ index: i, seconds: sec })
      : plugin.load({ ...(book as OpenArgs), startAt: { index: i, seconds: sec } });
    loaded = true;
    call.catch(quiet);
  };

  const on = (name: string, data: Data) => {
    if (useWeb) return;
    // The end of the book is the end however late it is heard.
    if (name !== 'ended' && Date.now() - Number(data.at) > LATE_MS) {
      if (!missed) {
        missed = true;
        fire('missed');
      }
      return;
    }
    if (name === 'play' || name === 'playing') paused = false;
    if (name === 'pause' || name === 'ended' || name === 'error') paused = true;
    if (name === 'ended') ended = true;
    if (name === 'error') {
      const unsupported = data.domain === 'AVFoundationErrorDomain' && UNSUPPORTED.has(Number(data.code));
      error = {
        code: unsupported ? MEDIA_ERR_SRC_NOT_SUPPORTED : MEDIA_ERR_NETWORK,
        message: `${String(data.domain)} ${String(data.code)}`,
      };
    }
    if (name === 'timeupdate') paused = false; // only sent while playing
    if (name === 'remoteCommand') {
      take(data);
      remote = { command: String(data.command), bookSeconds: Number(data.bookSeconds) };
      return fire('remotecommand');
    }
    take(data);
    if (name !== 'trackchange') fire(name); // `take` has said it, when the file really changed
  };
  for (const name of EVENTS) void plugin.addListener(name, (d) => on(name, d)).catch(quiet);

  const native: NativeHooks = {
    open(b) {
      useWeb = false;
      web?.pause();
      book = b;
      starts = b.durations.map((_, i) => b.durations.slice(0, i).reduce((x, y) => x + y, 0));
      rate = b.rate;
      loaded = armed = false;
      paused = true;
    },
    get bookSeconds() {
      return useWeb || !book ? undefined : (starts[file] ?? 0) + sec;
    },
    get fileIndex() {
      return file;
    },
    get remote() {
      return remote;
    },
    async catchUp() {
      try {
        if (useWeb || !loaded) return null;
        const s = await plugin.getState();
        if (!s.loaded) return null;
        take(s);
        paused = s.status === 'paused';
        return { status: s.status, playedMs: s.playedMs, sleepEndedAt: s.sleepEndedAt };
      } catch {
        return null;
      } finally {
        missed = false;
      }
    },
    setSleep(limit) {
      if (loaded) void plugin.setSleep(limit).catch(quiet);
    },
    setSkip(back, forward) {
      if (loaded) void plugin.setSkip({ back, forward }).catch(quiet);
    },
  };

  return {
    native,
    get paused() {
      return useWeb ? webEl().paused : paused;
    },
    get ended() {
      return useWeb ? webEl().ended : ended;
    },
    get error() {
      return useWeb ? webEl().error : error;
    },
    get readyState() {
      return useWeb ? webEl().readyState : 4;
    },
    get networkState() {
      return useWeb ? webEl().networkState : 1;
    },
    get currentTime() {
      return useWeb ? webEl().currentTime : sec;
    },
    set currentTime(v) {
      if (useWeb) webEl().currentTime = v;
      else if (armed) {
        sec = v;
        movedAt = Date.now();
        ended = false;
        if (!opening) void plugin.seek({ index: file, seconds: v }).catch(quiet);
      }
    },
    get src() {
      return useWeb ? webEl().src : armed ? (book?.urls[file] ?? '') : '';
    },
    set src(url) {
      const i = book?.urls.indexOf(url) ?? -1;
      if (i >= 0) {
        if (useWeb) web?.pause();
        useWeb = false;
        openFile(i);
      } else if (url.startsWith('blob:')) {
        goWeb();
        webEl().src = url;
      } else if (useWeb) webEl().src = url;
      else {
        // The web player's silent unlock clip: nothing to play, but the book before it must not be left on the lock screen.
        if (loaded) void plugin.stop().catch(quiet);
        loaded = armed = false;
        paused = true;
      }
    },
    get volume() {
      return volume;
    },
    set volume(v) {
      volume = v;
      if (useWeb) webEl().volume = v;
      else if (loaded) void plugin.setVolume({ volume: v }).catch(quiet);
    },
    get muted() {
      return muted;
    },
    set muted(m) {
      muted = m;
      if (useWeb) webEl().muted = m;
    },
    get defaultPlaybackRate() {
      return rate;
    },
    set defaultPlaybackRate(r) {
      if (useWeb) webEl().defaultPlaybackRate = r;
    },
    get playbackRate() {
      return rate;
    },
    set playbackRate(r) {
      rate = r;
      if (useWeb) webEl().playbackRate = r;
      else if (loaded) void plugin.setRate({ rate: r }).catch(quiet);
    },
    preload: 'auto',
    setAttribute: (n, v) => web?.setAttribute(n, v),
    removeAttribute(n) {
      if (n !== 'src') return web?.removeAttribute(n);
      web?.removeAttribute('src');
      if (loaded) void plugin.stop().catch(quiet);
      loaded = armed = false;
      paused = true;
    },
    addEventListener(type, cb) {
      handlers.set(type, [...(handlers.get(type) ?? []), cb]);
      relay(type);
    },
    canPlayType: (t) => webEl().canPlayType(t),
    play() {
      if (useWeb) return webEl().play();
      if (!armed) return Promise.resolve();
      paused = false;
      ended = false;
      return plugin.play();
    },
    pause() {
      if (useWeb) return webEl().pause();
      if (!armed || paused) return;
      paused = true;
      void plugin.pause().catch(quiet);
    },
    load() {
      if (useWeb) webEl().load();
    },
  };
}
