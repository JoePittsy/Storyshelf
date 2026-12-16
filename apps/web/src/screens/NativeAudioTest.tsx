import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { DetailList, PillButton, SectionCard, Select } from '@joepittsy/ui';
import { absFetch } from '../api/auth';
import { useInProgress } from '../api/history';
import { coverUrl } from '../api/items';
import { nativeEngine, webEngine, type Engine, type EngineStart, type Place } from '../nativeAudio/engines';
import { NativePlayer, hasNativePlayer } from '../nativeAudio/plugin';
import { BEAT_MS, describe, summarise, type Beat } from '../nativeAudio/summary';
import { stop as stopPlayer } from '../player/engine';
import { supportedMimeTypes } from '../player/mime';
import { closeSession, openSession, type PlaybackSession } from '../player/session';
import { loadSettings } from '../player/settings';
import { clampSeek, locate, toBookTime, totalDuration } from '../player/timeline';
import styles from './NativeAudioTest.module.css';

const BEATS_KEY = 'storyshelf.nativeAudioTest.beats';
const LOG_KEY = 'storyshelf.nativeAudioTest.log';
const MAX_BEATS = 1500;
const MAX_LOG = 300;
const RATES = [0.8, 1, 1.2, 1.5, 2];

function readList<T>(key: string): T[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(raw) ? (raw as T[]) : [];
  } catch {
    return [];
  }
}
function writeList(key: string, list: unknown[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    // Storage blocked: this page's log is lost, nothing else is.
  }
}
const addLog = (line: string): void =>
  writeList(LOG_KEY, [...readList<string>(LOG_KEY), `${new Date().toISOString()} ${line}`].slice(-MAX_LOG));

/** Nothing that works like a credential or names the user leaves this page: addresses are cut out of the report. */
const scrub = (text: string): string => text.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[address]');
const clock = (s: number): string => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

interface Active {
  session: PlaybackSession;
  engine: Engine & { detach?: () => void };
  kind: 'web' | 'native';
}

/**
 * /debug/native-audio: tries the native player inside the iPhone app against a plain <audio> element, and records
 * whether this page's JavaScript keeps running while the phone is locked. Not in the nav: linked from /debug.
 */
export function NativeAudioTest() {
  const native = hasNativePlayer();
  const inProgress = useInProgress();
  const [bookId, setBookId] = useState('');
  const [kind, setKind] = useState<'web' | 'native'>('web');
  const [rate, setRate] = useState(() => loadSettings().rate);
  const [active, setActive] = useState<Active | null>(null);
  const [place, setPlace] = useState<Place>({ index: 0, seconds: 0, playing: false });
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState(() => summarise(readList<Beat>(BEATS_KEY)));
  const [logText, setLogText] = useState(() => readList<string>(LOG_KEY).join('\n'));
  const activeRef = useRef<Active | null>(null);
  const placeRef = useRef(place);
  const playingRef = useRef(false);

  const book = bookId || inProgress.data?.[0]?.id || '';
  const item = inProgress.data?.find((i) => i.id === book);
  const settings = loadSettings();

  const log = (line: string) => {
    addLog(line);
    setLogText(readList<string>(LOG_KEY).join('\n'));
  };

  // The heartbeat: wall-clock time, kept the moment it is taken, so a suspended page shows as a gap. Hidden beats
  // also make one harmless GET to the server, since saving progress while locked depends on that working.
  useEffect(() => {
    let first = true;
    const beat = () => {
      const b: Beat = { t: Date.now(), playing: playingRef.current, hidden: document.visibilityState === 'hidden' };
      if (first) b.start = true;
      first = false;
      writeList(BEATS_KEY, [...readList<Beat>(BEATS_KEY), b].slice(-MAX_BEATS));
      if (!b.hidden) return;
      void absFetch('/api/me')
        .then(
          () => 'ok' as const,
          () => 'fail' as const
        )
        .then((net) => {
          writeList(
            BEATS_KEY,
            readList<Beat>(BEATS_KEY).map((x) => (x.t === b.t ? { ...x, net } : x))
          );
        });
    };
    beat();
    const id = setInterval(() => {
      beat();
      setSummary(summarise(readList<Beat>(BEATS_KEY)));
    }, BEAT_MS);
    document.addEventListener('visibilitychange', beat);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', beat);
    };
  }, []);

  const shutDown = (a: Active) => {
    a.engine.stop();
    a.engine.detach?.();
    void closeSession(a.session); // no position: this page never writes the user's progress
    activeRef.current = null;
    playingRef.current = false;
  };

  // Leaving the page, or closing it, closes the session.
  useEffect(() => {
    const leave = () => {
      if (activeRef.current) shutDown(activeRef.current);
    };
    addEventListener('pagehide', leave);
    return () => {
      removeEventListener('pagehide', leave);
      leave();
    };
  }, []);

  const onPlace = (p: Partial<Place>) => {
    placeRef.current = { ...placeRef.current, ...p };
    if (p.playing !== undefined) playingRef.current = p.playing;
    setPlace(placeRef.current);
  };

  const skip = (seconds: number) => {
    const a = activeRef.current;
    const track = a?.session.audioTracks[placeRef.current.index];
    if (!a || !track) return;
    const tracks = a.session.audioTracks;
    const target = clampSeek(toBookTime(track, placeRef.current.seconds) + seconds, totalDuration(tracks));
    const at = locate(tracks, target);
    a.engine.goto(tracks.indexOf(at.track), at.offset);
  };

  const start = async () => {
    if (!item || activeRef.current) return;
    setBusy(true);
    setNote('');
    let session: PlaybackSession | null = null;
    try {
      await stopPlayer(); // it hears the same native player: this test's places would be saved as its book's
      session = await openSession(item.id, supportedMimeTypes(new Audio()));
      const at = locate(session.audioTracks, session.currentTime);
      const input: EngineStart = {
        session,
        startAt: { index: session.audioTracks.indexOf(at.track), seconds: at.offset },
        rate,
        skipBack: settings.skipBack,
        skipForward: settings.skipForward,
        coverUrl: coverUrl(item.id, item.updatedAt, 600),
        onPlace,
        log,
        skip,
      };
      placeRef.current = { index: input.startAt.index, seconds: input.startAt.seconds, playing: false };
      setPlace(placeRef.current);
      const engine = kind === 'native' ? await nativeEngine(input) : webEngine(input);
      activeRef.current = { session, engine, kind };
      setActive(activeRef.current);
      log(`started ${kind} engine, ${session.audioTracks.length} files`);
    } catch (e) {
      if (session) void closeSession(session);
      setNote(`Couldn't start: ${(e as Error).name}`);
    } finally {
      setBusy(false);
    }
  };

  const stop = () => {
    if (activeRef.current) shutDown(activeRef.current);
    setActive(null);
    log('stopped');
  };

  const jumpNearEnd = () => {
    const d = active?.session.audioTracks[place.index]?.duration ?? 0;
    active?.engine.goto(place.index, Math.max(0, d - 20));
  };

  const copyReport = async () => {
    let nativeLog = 'Not the iPhone app.';
    let build = '';
    if (native) {
      try {
        const n = await NativePlayer.getNativeLog();
        nativeLog = n.entries.join('\n');
        build = `iPhone app ${n.build}, iOS ${n.ios}`;
      } catch (e) {
        nativeLog = `Couldn't read it: ${(e as Error).message}`;
      }
    }
    const s = summarise(readList<Beat>(BEATS_KEY));
    const ios = /OS (\d+(?:_\d+)*)/.exec(navigator.userAgent)?.[1]?.replaceAll('_', '.') ?? 'not an iPhone';
    const text = [
      'Storyshelf native audio test',
      `Web build ${__APP_VERSION__} (${__APP_COMMIT__ || 'no commit'}); iOS ${ios}; ${build || 'browser'}`,
      '',
      'While playing: ' + describe(s.playing),
      'While paused: ' + describe(s.paused),
      '',
      'Page log:',
      readList<string>(LOG_KEY).join('\n'),
      '',
      'Native log:',
      nativeLog,
    ].join('\n');
    try {
      await navigator.clipboard.writeText(scrub(text));
      setNote('Copied the report.');
    } catch {
      setNote("Couldn't copy. Clear the log or try again.");
    }
  };

  const tracks = active?.session.audioTracks ?? [];
  const items = [
    { label: 'Engine', value: active ? (active.kind === 'native' ? 'Native' : 'Web audio') : 'none open' },
    { label: 'State', value: place.playing ? 'playing' : 'paused' },
    { label: 'File', value: active ? `${place.index + 1} of ${tracks.length}` : '-' },
    {
      label: 'In this file',
      value: active ? `${clock(place.seconds)} of ${clock(tracks[place.index]?.duration ?? 0)}` : '-',
    },
  ];

  return (
    <main className={styles.page}>
      <div className={styles.titleRow}>
        <h1 className={styles.title}>Native audio test</h1>
        <Link to="/debug" className={styles.link}>
          Player log
        </Link>
      </div>
      <p className={styles.warn}>
        This page never saves your place. It opens a play session and closes it without a position, so your real
        progress is not touched.
      </p>
      {!native && (
        <p className={styles.note}>
          The native player is only available in the iPhone app. Here you can still try the web audio engine.
        </p>
      )}
      <SectionCard title="Book and engine">
        <div className={styles.form}>
          <Select
            label={`Book${inProgress.isPending ? ' (loading…)' : ''}`}
            value={book}
            onChange={setBookId}
            disabled={!!active}
            options={(inProgress.data ?? []).map((i) => ({ value: i.id, label: i.media.metadata.title }))}
          />
          <Select
            label="Engine"
            value={kind}
            onChange={(v) => setKind(v as 'web' | 'native')}
            disabled={!!active}
            options={[{ value: 'web', label: 'Web audio' }, ...(native ? [{ value: 'native', label: 'Native' }] : [])]}
          />
        </div>
        {inProgress.error && (
          <p className={styles.note}>Couldn&apos;t load books: {(inProgress.error as Error).name}</p>
        )}
        <div className={styles.bar}>
          <PillButton variant="primary" disabled={!item || busy || !!active} onClick={() => void start()}>
            Open session and load
          </PillButton>
          <PillButton disabled={!active} onClick={stop}>
            Stop and close session
          </PillButton>
        </div>
      </SectionCard>
      <SectionCard title="Controls">
        <DetailList items={items} />
        <div className={styles.bar}>
          <PillButton variant="primary" disabled={!active} onClick={() => active?.engine.play()}>
            Play
          </PillButton>
          <PillButton disabled={!active} onClick={() => active?.engine.pause()}>
            Pause
          </PillButton>
          <PillButton disabled={!active} onClick={() => skip(-settings.skipBack)}>
            Back {settings.skipBack} s
          </PillButton>
          <PillButton disabled={!active} onClick={() => skip(settings.skipForward)}>
            Forward {settings.skipForward} s
          </PillButton>
          <PillButton disabled={!active} onClick={jumpNearEnd}>
            Jump to 20 s before the end of this file
          </PillButton>
        </div>
        <div className={styles.form}>
          <Select
            label="Speed"
            value={String(rate)}
            onChange={(v) => {
              setRate(Number(v));
              active?.engine.setRate(Number(v));
            }}
            options={RATES.map((r) => ({ value: String(r), label: `${r}x` }))}
          />
        </div>
      </SectionCard>
      <SectionCard title="Did the web code keep running?">
        <p className={styles.note}>
          A beat is kept every {BEAT_MS / 1000} s with the clock time. A gap while the page is hidden (phone locked)
          means the page was suspended. While hidden, each beat also asks the server one harmless question.
        </p>
        <p className={styles.mono}>While playing: {describe(summary.playing)}</p>
        <p className={styles.mono}>While paused: {describe(summary.paused)}</p>
        <div className={styles.bar}>
          <PillButton variant="primary" onClick={() => void copyReport()}>
            Copy report
          </PillButton>
          <PillButton onClick={() => setSummary(summarise(readList<Beat>(BEATS_KEY)))}>Update summary</PillButton>
          <PillButton
            onClick={() => {
              writeList(BEATS_KEY, []);
              writeList(LOG_KEY, []);
              setSummary(summarise([]));
              setLogText('');
              setNote('Cleared.');
            }}
          >
            Clear beats and log
          </PillButton>
        </div>
        <p className={styles.note} role="status">
          {note}
        </p>
      </SectionCard>
      <SectionCard title="Test script">
        <ol className={styles.steps}>
          <li>
            Web audio baseline: choose Web audio, open the session, Play, then Pause. Lock the phone for 10 minutes.
            Press Play on the lock screen. Note whether it resumes. Stop.
          </li>
          <li>
            Native, from the lock screen: choose Native, open the session, Play, then Pause. Lock for 10 minutes. Press
            Play on the lock screen. It should restart at the same place.
          </li>
          <li>Native, from the headphones: the same, but press the headphone play button.</li>
          <li>
            Native, playing locked: Play, then lock for 10 minutes and leave it playing. Press skip on the lock screen
            and check the distance.
          </li>
          <li>
            File change: press the jump button, lock the phone at once and wait a minute. The next file should carry on.
          </li>
          <li>Unlock, come back to this page and press Copy report. Paste it to the owner.</li>
        </ol>
      </SectionCard>
      <SectionCard title="Page log">
        <pre className={styles.log}>{logText || 'Nothing yet.'}</pre>
      </SectionCard>
    </main>
  );
}
