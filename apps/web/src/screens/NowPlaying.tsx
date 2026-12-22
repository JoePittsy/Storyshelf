import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';
import { BookOpen, Car, History } from 'lucide-react';
import {
  Artwork,
  GrabSheet,
  IconButton,
  IconTray,
  ExpandableText,
  ListRow,
  MoreMenu,
  PeopleLinks,
  PillButton,
  PlaybackRemaining,
  PlaybackTime,
  SectionCard,
  SeekBar,
  SkipButton,
  SleepTimerControl,
  SpeedControl,
  VolumeControl,
  StepperRow,
  TrayButton,
  TransportButtons,
  useDominantColor,
  useMediaQuery,
} from '@joepittsy/ui';
import { useBook } from '../api/items';
import { authorPath, narratorPath } from '../api/libraries';
import { usePlayer } from '../player/engine';
import { canSetVolume } from '../player/volume';
import { ProgressModeControl } from '../player/ProgressModeControl';
import { ProgressModeTabs } from '../player/ProgressModeTabs';
import { chapterRowText } from '../player/chapterRow';
import { ModeAnnouncer } from '../player/ModeAnnouncer';
import { useModeTap, useProgress } from '../player/progressMode';
import { ChaptersSheet } from '../player/ChaptersSheet';
import { HistorySheet } from '../player/HistorySheet';
import { BookmarksSheet } from '../player/BookmarksSheet';
import { PlayerOffer } from '../player/PlayerOffer';
import { pageTitle } from '../frame/useDocumentTitle';
import { haptic } from '../haptics/haptics';
import { sleepRemainingMs } from '../player/sleep';
import { usePlayerJump } from '../player/useUndoableJump';
import { useRestoreSettled } from '../player/restoreStatus';
import { ShortcutsDialog } from '../frame/ShortcutsDialog';
import { NowPlayingEnd } from '../components/UpNext';
import { BookDownload } from '../components/BookDownload';
import { AirPlayControl } from '../player/AirPlayControl';
import { fmtClock, sanitiseDescription } from './bookHelpers';
import styles from './NowPlaying.module.css';

/** Wide enough for two columns and a permanent chapter list; below this it is one column with a Sheet. */
const WIDE = '(width >= 60em)';
/** A phone: the player is a full-height sheet you can pull down. The same breakpoint the ui components use for touch sizing. */
const PHONE = '(width < 40em)';
/** A phone on its side (NowPlaying.module.css lays the player out for it). */
const PHONE_SIDEWAYS = '(height < 500px) and (width >= 40em) and (width < 60em)';

/**
 * The chapter list for wide screens, a column as tall as the chapters, so the page scrolls it (the player beside it
 * stays put). The current chapter is brought into view when the screen opens, and again as the book moves on.
 */
function ChapterList() {
  const p = usePlayer();
  const { jumpTo } = usePlayerJump();
  const box = useRef<HTMLUListElement>(null);
  const first = useRef(true);
  useEffect(() => {
    const row = box.current?.querySelector<HTMLElement>('[aria-current="true"]')?.parentElement;
    if (!row) return;
    const wasFirst = first.current;
    first.current = false;
    const r = row.getBoundingClientRect();
    const visible = r.top >= 0 && r.bottom <= window.innerHeight;
    if (visible) return;
    // Opening the screen centres the chapter you are in; afterwards the page only moves as far as it must.
    row.scrollIntoView({ block: wasFirst ? 'center' : 'nearest', behavior: wasFirst ? 'auto' : 'smooth' });
  }, [p.chapterIndex]);
  return (
    <SectionCard title="Chapters" sub={`${p.chapters.length} chapters`} className={styles.side}>
      <ul ref={box} className={styles.chapterList}>
        {p.chapters.map((c, i) => (
          <ListRow
            key={c.id}
            // The number is a column of its own: hidden from assistive tech so a name isn't read as "101 - …".
            lead={<span aria-hidden="true">{i + 1}</span>}
            title={c.title}
            aside={fmtClock(c.start)}
            trailing={fmtClock(c.end - c.start, false)}
            current={i === p.chapterIndex}
            onClick={() => jumpTo(c.start, `Chapter ${i + 1}`)}
          />
        ))}
      </ul>
    </SectionCard>
  );
}

/** The full-screen player, a route inside the frame so the browser's back button closes it. */
export function NowPlaying() {
  const p = usePlayer();
  const navigate = useNavigate();
  const hasHistory = useLocation().key !== 'default';
  const wide = useMediaQuery(WIDE);
  const phone = useMediaQuery(PHONE);
  const sideways = useMediaQuery(PHONE_SIDEWAYS);
  // The shortcuts are for a keyboard; a touch screen has nothing to press them with.
  const touch = useMediaQuery('(pointer: coarse), (hover: none)');
  const restoreSettled = useRestoreSettled();
  const bar = useRef<HTMLDivElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const [sheet, setSheet] = useState<'chapters' | 'history' | 'bookmarks' | null>(null);
  const [shortcuts, setShortcuts] = useState(false);
  // Where a scrubbing finger is (ms into the bar's window), so the times follow it before the seek lands.
  const [scrubMs, setScrubMs] = useState<number | null>(null);
  // The player only knows the author's name; the book (cached from the book page) has their ids.
  const meta = useBook(p.item?.id ?? '').data?.media.metadata;
  const authors = meta?.authors;
  const narrators = meta?.narrators;
  const rawDescription = meta?.description;
  const description = useMemo(() => (rawDescription ? sanitiseDescription(rawDescription) : ''), [rawDescription]);

  // The cover's colour washes the page ground, as on the book page (frame/Frame.module.css reads these).
  const wash = useDominantColor(p.item?.coverUrl ?? null);
  useEffect(() => {
    // On a phone the sheet paints its own wash (one even fade down from the top edge), so the page ground stays plain.
    if (!wash || phone) return;
    const root = document.documentElement.style;
    root.setProperty('--panel-color', wash);
    root.setProperty('--panel-on', '1');
    return () => {
      root.removeProperty('--panel-color');
      root.removeProperty('--panel-on');
    };
  }, [wash, phone]);

  // Toasts sit above whatever is pinned to the bottom edge: the Close bar on a wide page, and on a phone the whole control
  // stack (so the Undo toast covers the cover art and title, never the chapter row or Play).
  useEffect(() => {
    const el = phone ? controls.current : bar.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const root = document.documentElement.style;
    const set = () => {
      // offsetTop, not the bounding box: the sheet is still sliding in (a transform) when this first runs.
      if (phone) root.setProperty('--toast-lift', `${Math.max(0, window.innerHeight - el.offsetTop)}px`);
      else root.setProperty('--toast-lift', getComputedStyle(el).position === 'fixed' ? `${el.offsetHeight}px` : '0px');
    };
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    window.addEventListener('resize', set);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', set);
      root.removeProperty('--toast-lift');
    };
  }, [phone]);

  // On a phone the player is a card over the page it was opened from (player/playerCard.tsx). The page stays mounted
  // under it, so the card brings its own title, takes focus while it's up and gives both back when it goes.
  const itemTitle = p.item?.title;
  const card = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!phone) return;
    const before = document.title;
    document.title = pageTitle(itemTitle ? `Now playing: ${itemTitle}` : 'Now playing');
    return () => {
      document.title = before;
    };
  }, [phone, itemTitle]);
  // Whatever opened the card (the mini player, a play button) gets focus back when it goes. Read while rendering, before
  // the page under the card turns inert.
  const [opener] = useState(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null));
  useLayoutEffect(() => {
    if (!phone) return;
    card.current?.focus({ preventScroll: true });
    const root = document.documentElement;
    return () => {
      root.style.removeProperty('--card-pull');
      delete root.dataset.cardDrag;
      // Once the page is no longer inert, and only if nothing else took focus meanwhile.
      requestAnimationFrame(() => {
        const lost = !document.activeElement || document.activeElement === document.body;
        if (lost && opener?.isConnected) opener.focus({ preventScroll: true });
      });
    };
  }, [phone, opener]);

  const { previousChapter, nextChapter } = usePlayerJump();

  const { window: w } = useProgress();
  const { flash, onTap } = useModeTap();
  // A tick under the finger at each chapter mark a scrub crosses, as iOS ticks through a picker's values.
  const crossed = scrubMs === null ? null : (w.markers?.filter((m) => m.at <= scrubMs).length ?? 0);
  const lastCrossed = useRef<number | null>(null);
  useEffect(() => {
    if (crossed !== null && lastCrossed.current !== null && crossed !== lastCrossed.current) haptic('tick');
    lastCrossed.current = crossed;
  }, [crossed]);
  if (!p.item) {
    // A reload lands here before the last book has been put back: wait for that to settle, then go only if there is nothing to show.
    if (!restoreSettled)
      return (
        <main className={styles.page} aria-busy="true">
          <div className={styles.player} role="status" aria-label="Loading">
            <div className={`skeleton ${styles.art}`} />
            <div className={`skeleton ${styles.skeletonTitle}`} />
            <div className={`skeleton ${styles.skeletonControls}`} />
          </div>
        </main>
      );
    return <Navigate to="/" replace />;
  }
  const rel = Math.max(0, p.position - w.start) * 1000;
  const span = (w.end - w.start) * 1000;
  const chapter = p.chapters[p.chapterIndex];
  const hasChapters = p.chapters.length > 0;
  const playing = p.status === 'playing';
  // On a phone the card has already slid away (GrabSheet) by the time this runs; on a wide screen the page just goes.
  const close = () => void (hasHistory ? navigate(-1) : navigate('/'));
  const toCar = () => void navigate('/car');
  // The page under the card comes forward as the card is pulled down (frame/Frame.module.css reads these).
  const pull = (fraction: number, dragging: boolean) => {
    const root = document.documentElement;
    root.style.setProperty('--card-pull', String(fraction));
    if (dragging) root.dataset.cardDrag = '';
    else delete root.dataset.cardDrag;
  };
  const bookHref = `/book/${p.item.id}`;
  const done = p.duration > 0 ? Math.min(100, Math.floor((p.position / p.duration) * 100)) : null;
  const row = chapter ? chapterRowText(chapter.title, p.chapterIndex, p.chapters.length) : null;

  const seekBar = (
    <SeekBar
      position={rel}
      duration={span}
      onSeek={(ms) => p.seek(ms / 1000 + w.start)}
      readOnly={!w.seekable}
      valueText={w.label}
      label={`Progress through ${p.item.title}`}
      markers={w.markers}
      onTap={onTap}
      flash={flash}
      bold={phone}
      onScrub={setScrubMs}
    />
  );
  // Position on the left, what is left on the right: both clocks, in the current mode's window.
  // While a finger scrubs, they show where it is, brighter and a step larger.
  const shownMs = scrubMs ?? rel;
  // Waiting for audio on a weak signal: said between the clocks (and to a screen reader), while the book carries on by itself.
  const buffering = p.buffering && scrubMs === null;
  const times = (
    <div className={`${styles.times}${scrubMs !== null ? ' ' + styles.scrubbing : ''}`}>
      {w.label && scrubMs === null ? (
        <span className={styles.label}>{w.label}</span>
      ) : (
        <>
          <PlaybackTime ms={shownMs} />
          <PlaybackRemaining position={shownMs} duration={span} format="clock" />
        </>
      )}
      <span className={styles.buffering} role="status">
        {buffering ? 'Buffering…' : ''}
      </span>
    </div>
  );
  // A tap you can feel (in the iPhone app) on the controls that act at once.
  const felt = (act: () => void) => () => {
    haptic('tap');
    act();
  };
  // A chapter timer carries its time left, which the phone tray shows: "End of chapter" is too wide for a tray cell.
  const sleepValue =
    p.sleep?.kind === 'minutes'
      ? p.sleep
      : p.sleep
        ? ({ kind: 'chapter', remainingMs: sleepRemainingMs(p.sleep, p.position, p.rate) } as const)
        : null;
  const historySheet = <HistorySheet open={sheet === 'history'} onClose={() => setSheet(null)} />;
  const bookmarksSheet = <BookmarksSheet open={sheet === 'bookmarks'} onClose={() => setSheet(null)} />;

  if (phone)
    return (
      <main
        className={styles.sheetRoot}
        ref={card}
        tabIndex={-1}
        aria-label="Now playing"
        style={wash ? ({ '--wash': wash } as CSSProperties) : undefined}
      >
        <GrabSheet
          onDismiss={close}
          onPull={pull}
          settle="transform var(--dur-sheet) var(--ease-sheet), border-radius var(--dur-sheet) var(--ease-sheet)"
          closeLabel="Close player"
          end={<BookDownload itemId={p.item.id} title={p.item.title} quiet />}
          className={styles.sheet}
        >
          {/* The cover itself, blurred to fill the sheet behind everything: the colour comes from the book. */}
          <div className={styles.ambient} aria-hidden="true">
            {p.item.coverUrl && <img src={p.item.coverUrl} alt="" decoding="async" />}
          </div>
          <div className={styles.phoneArt}>
            {/* At rest (paused or loading) the cover eases back a little, and springs forward again on Play. */}
            <div className={styles.cover} data-resting={playing ? undefined : ''}>
              <Artwork src={p.item.coverUrl} fit="contain" lazy={false} placeholderClassName={styles.ph} />
              {done !== null && (
                <span className={styles.badge} role="img" aria-label={`${done}% listened`}>
                  {done}%
                </span>
              )}
            </div>
          </div>

          <header className={styles.phoneHead}>
            <div className={styles.words}>
              <h1 className={styles.phoneTitle}>{p.item.title}</h1>
              <p className={styles.byline}>
                <span className={styles.author}>
                  {authors?.length ? (
                    <PeopleLinks
                      people={authors.map((a) => a.name).join(', ')}
                      onOpenPerson={(name) => {
                        const a = authors.find((x) => x.name === name);
                        if (a) void navigate(authorPath(a.id));
                      }}
                      hrefFor={(name) => {
                        const a = authors.find((x) => x.name === name);
                        return a ? authorPath(a.id) : undefined;
                      }}
                    />
                  ) : (
                    p.item.author
                  )}
                </span>
                {/* Wraps onto a second line, and is clipped, unless it fits beside the author. */}
                {!!narrators?.length && <span className={styles.narrator}>Narrated by {narrators.join(', ')}</span>}
              </p>
            </div>
            <MoreMenu
              variant="glass"
              label={`More for ${p.item.title}`}
              items={[
                { label: 'Go to book', icon: <BookOpen size="1.1em" />, onSelect: () => void navigate(bookHref) },
                { label: 'Listening history', icon: <History size="1.1em" />, onSelect: () => setSheet('history') },
                { label: 'Car mode', icon: <Car size="1.1em" />, onSelect: toCar },
              ]}
            />
          </header>
          <NowPlayingEnd className={styles.upNext} />
          <PlayerOffer variant="inline" className={styles.offer} />

          <div className={styles.phoneControls} ref={controls}>
            <ProgressModeTabs className={styles.tabs} />
            {row && (
              <StepperRow
                title={row.title}
                count={row.count ?? undefined}
                hint={row.hint}
                onOpen={() => setSheet('chapters')}
                onPrevious={felt(previousChapter)}
                onNext={felt(nextChapter)}
                previousLabel="Previous chapter"
                nextLabel="Next chapter"
                nextDisabled={p.chapterIndex >= p.chapters.length - 1}
              />
            )}
            <div className={styles.seek}>
              {seekBar}
              <ModeAnnouncer text={flash} />
              {times}
            </div>
            <TransportButtons
              size="xl"
              variant="bare"
              ends={false}
              className={styles.transport}
              playing={playing}
              onPlayPause={felt(p.toggle)}
              disabled={p.status === 'loading'}
              beforePlay={
                <SkipButton direction="back" size="lg" seconds={p.skipBack} onClick={felt(() => p.skip(-1))} />
              }
              afterPlay={
                <SkipButton direction="forward" size="lg" seconds={p.skipForward} onClick={felt(() => p.skip(1))} />
              }
            />
            <IconTray label="Player options" variant="bare">
              <SpeedControl value={p.rate} onChange={p.setRate} fixedDecimal />
              <SleepTimerControl
                value={sleepValue}
                onChange={p.setSleep}
                chapterOptionDisabled={!hasChapters}
                compact
              />
              {hasChapters && <TrayButton icon="chapters" label="Chapters" onClick={() => setSheet('chapters')} />}
              <TrayButton icon="bookmarks" label="Bookmarks" onClick={() => setSheet('bookmarks')} />
              <AirPlayControl />
            </IconTray>
          </div>
        </GrabSheet>
        <ChaptersSheet open={sheet === 'chapters'} onClose={() => setSheet(null)} />
        {historySheet}
        {bookmarksSheet}
      </main>
    );

  return (
    <main className={`${styles.page} ${wide && !hasChapters && !description ? styles.solo : ''}`}>
      <div className={styles.bar} ref={bar}>
        <PillButton onClick={close}>Close</PillButton>
        <span className={styles.barEnd}>
          <BookDownload itemId={p.item.id} title={p.item.title} quiet />
          <IconButton icon="car" label="Car mode" shortcut={touch ? undefined : 'C'} onClick={toCar} />
          <AirPlayControl />
          {/* The car button's twin, named and with its key in the tooltip; it opens the same list as ? does. */}
          {!touch && (
            <IconButton icon="keyboard" label="Keyboard shortcuts" shortcut="?" onClick={() => setShortcuts(true)} />
          )}
        </span>
      </div>

      <div className={styles.player}>
        <div className={styles.art}>
          <Artwork src={p.item.coverUrl} fit="contain" lazy={false} placeholderClassName={styles.ph} />
        </div>

        <div className={styles.info}>
          <header className={styles.head}>
            <h1 className={styles.title}>{p.item.title}</h1>
            <p className={styles.line}>
              {authors?.length ? (
                <PeopleLinks
                  people={authors.map((a) => a.name).join(', ')}
                  onOpenPerson={(name) => {
                    const a = authors.find((x) => x.name === name);
                    if (a) void navigate(authorPath(a.id));
                  }}
                  hrefFor={(name) => {
                    const a = authors.find((x) => x.name === name);
                    return a ? authorPath(a.id) : undefined;
                  }}
                />
              ) : (
                p.item.author
              )}
            </p>
            {!!narrators?.length && (
              <p className={styles.line}>
                Narrated by{' '}
                <PeopleLinks
                  people={narrators.join(', ')}
                  onOpenPerson={(name) => void navigate(narratorPath(name))}
                  hrefFor={(name) => narratorPath(name)}
                />
              </p>
            )}
            {/* One line, the words of the phone's chapter row: "Part I · 1 of 3", or just "Chapter 6". */}
            {row && (
              <p className={styles.chapter}>
                {row.title}
                {row.count && <span className={styles.chapterCount}> · {row.count}</span>}
              </p>
            )}
          </header>
          <NowPlayingEnd className={styles.upNext} />
          <PlayerOffer variant="inline" className={styles.offer} />

          <div className={styles.controls}>
            <div className={styles.seek}>
              {/* Touch and narrow: a tap on the bar steps through the modes; this stays for a screen reader and keyboard. */}
              <ProgressModeControl className={`${styles.mode} ${styles.modeControl}`} />
              {seekBar}
              <ModeAnnouncer text={flash} />
              {times}
            </div>

            <TransportButtons
              size="lg"
              className={styles.transport}
              playing={playing}
              onPlayPause={p.toggle}
              onPrevious={previousChapter}
              onNext={nextChapter}
              previousDisabled={!hasChapters}
              nextDisabled={!hasChapters}
              previousLabel="Previous chapter"
              nextLabel="Next chapter"
              disabled={p.status === 'loading'}
              beforePlay={<SkipButton direction="back" seconds={p.skipBack} onClick={() => p.skip(-1)} />}
              afterPlay={<SkipButton direction="forward" seconds={p.skipForward} onClick={() => p.skip(1)} />}
            />

            <div className={styles.options}>
              <SpeedControl value={p.rate} onChange={p.setRate} fixedDecimal />
              {/* Not on iOS, where only the hardware buttons set the volume. The phone layout leaves it to them too. */}
              {canSetVolume() && !sideways && (
                <VolumeControl value={p.volume} muted={p.muted} onChange={p.setVolume} onMutedChange={p.setMuted} />
              )}
              <SleepTimerControl value={sleepValue} onChange={p.setSleep} chapterOptionDisabled={!hasChapters} />
              <PillButton onClick={() => setSheet('bookmarks')}>Bookmarks</PillButton>
              <PillButton onClick={() => setSheet('history')}>History</PillButton>
              {hasChapters && !wide && <PillButton onClick={() => setSheet('chapters')}>Chapters</PillButton>}
            </div>
          </div>
        </div>
      </div>

      {hasChapters && wide && <ChapterList />}
      {/* A book without chapters has nothing for the second column but its description. */}
      {!hasChapters && wide && description && (
        <SectionCard title="About this book" className={styles.side}>
          <ExpandableText lines={14}>
            <div dangerouslySetInnerHTML={{ __html: description }} />
          </ExpandableText>
        </SectionCard>
      )}
      {!wide && <ChaptersSheet open={sheet === 'chapters'} onClose={() => setSheet(null)} />}

      {historySheet}
      {bookmarksSheet}
      {shortcuts && <ShortcutsDialog onClose={() => setShortcuts(false)} />}
    </main>
  );
}
