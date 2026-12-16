// The two things the test page can play through: a plain <audio> element, and the native player. Neither touches the
// app's real player (player/engine.ts) or sends progress to the server.
import { trackUrl, type PlaybackSession } from '../player/session';
import { NativePlayer } from './plugin';

export interface Place {
  index: number;
  seconds: number;
  playing: boolean;
}

export interface Engine {
  play(): void;
  pause(): void;
  /** A place in file `index` (a position in `session.audioTracks`). */
  goto(index: number, seconds: number): void;
  setRate(rate: number): void;
  stop(): void;
}

export interface EngineStart {
  session: PlaybackSession;
  startAt: { index: number; seconds: number };
  rate: number;
  skipBack: number;
  skipForward: number;
  coverUrl: string;
  /** Called with whatever changed. */
  onPlace(p: Partial<Place>): void;
  /** One line for the page's log. Never given an address. */
  log(line: string): void;
  /** The lock screen's skip buttons on the web engine; the native player does them itself. */
  skip(seconds: number): void;
}

export function webEngine(o: EngineStart): Engine {
  const tracks = o.session.audioTracks;
  const el = new Audio();
  let index = o.startAt.index;
  let wasPlaying = false;
  const open = (i: number, seconds: number) => {
    index = i;
    el.src = trackUrl(o.session, tracks[i]?.index ?? i);
    el.defaultPlaybackRate = el.playbackRate = o.rate;
    el.addEventListener('loadedmetadata', () => (el.currentTime = seconds), { once: true });
    o.onPlace({ index: i, seconds });
    if (wasPlaying) void el.play().catch((e: unknown) => o.log(`play failed: ${(e as Error).name}`));
  };
  const say = (name: string) => () => {
    o.log(name);
    if (name === 'playing') wasPlaying = true;
    if (name === 'pause') wasPlaying = false;
    if (name === 'playing' || name === 'pause') o.onPlace({ playing: name === 'playing' });
  };
  for (const name of ['playing', 'pause', 'waiting', 'error']) el.addEventListener(name, say(name));
  el.addEventListener('timeupdate', () => o.onPlace({ index, seconds: el.currentTime }));
  el.addEventListener('ended', () => {
    o.log('ended');
    if (index + 1 < tracks.length) open(index + 1, 0);
    else o.onPlace({ playing: false });
  });
  open(index, o.startAt.seconds);

  const m = navigator.mediaSession;
  if (m) {
    m.metadata = new MediaMetadata({
      title: o.session.displayTitle,
      artist: o.session.displayAuthor,
      artwork: [{ src: o.coverUrl, sizes: '600x600', type: 'image/webp' }],
    });
    const handlers: [MediaSessionAction, () => void][] = [
      ['play', () => void el.play()],
      ['pause', () => el.pause()],
      ['seekbackward', () => o.skip(-o.skipBack)],
      ['seekforward', () => o.skip(o.skipForward)],
    ];
    for (const [action, h] of handlers) m.setActionHandler(action, h);
  }
  return {
    play: () => void el.play().catch((e: unknown) => o.log(`play failed: ${(e as Error).name}`)),
    pause: () => el.pause(),
    goto: (i, seconds) => {
      if (i === index) el.currentTime = seconds;
      else open(i, seconds);
    },
    setRate: (r) => (el.defaultPlaybackRate = el.playbackRate = r),
    stop: () => {
      el.pause();
      el.removeAttribute('src');
      el.load();
      if (m) {
        m.metadata = null;
        for (const a of ['play', 'pause', 'seekbackward', 'seekforward'] as const) m.setActionHandler(a, null);
      }
    },
  };
}

const EVENTS = [
  'play',
  'playing',
  'pause',
  'waiting',
  'trackchange',
  'ended',
  'error',
  'remoteCommand',
  'interruption',
];

/** Loads the files into the native player. Resolves once it has them, with a function that removes the listeners. */
export async function nativeEngine(o: EngineStart): Promise<Engine & { detach(): void }> {
  const handles = await Promise.all([
    NativePlayer.addListener('timeupdate', (d) => o.onPlace({ index: Number(d.index), seconds: Number(d.seconds) })),
    ...EVENTS.map((name) =>
      NativePlayer.addListener(name, (d) => {
        // Logged as it reaches JavaScript: while the phone is locked it may not arrive, which is the point.
        o.log(`${name} ${JSON.stringify(d)}`);
        if (name === 'playing') o.onPlace({ playing: true });
        if (name === 'pause' || name === 'ended') o.onPlace({ playing: false });
        if (name === 'trackchange') o.onPlace({ index: Number(d.index) });
      })
    ),
  ]);
  await NativePlayer.load({
    urls: o.session.audioTracks.map((t) => trackUrl(o.session, t.index)),
    durations: o.session.audioTracks.map((t) => t.duration),
    startAt: o.startAt,
    title: o.session.displayTitle,
    author: o.session.displayAuthor,
    coverUrl: o.coverUrl,
    skipBack: o.skipBack,
    skipForward: o.skipForward,
    rate: o.rate,
  });
  o.onPlace({ index: o.startAt.index, seconds: o.startAt.seconds });
  const fail = (what: string) => (e: unknown) => o.log(`${what} failed: ${(e as Error).message}`);
  return {
    play: () => void NativePlayer.play().catch(fail('play')),
    pause: () => void NativePlayer.pause().catch(fail('pause')),
    goto: (index, seconds) => void NativePlayer.seek({ index, seconds }).catch(fail('seek')),
    setRate: (rate) => void NativePlayer.setRate({ rate }).catch(fail('setRate')),
    stop: () => void NativePlayer.stop().catch(fail('stop')),
    detach: () => handles.forEach((h) => void h.remove()),
  };
}
