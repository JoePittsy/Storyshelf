import { Fragment, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import {
  Artwork,
  DetailList,
  EmptyState,
  ExpandableText,
  GroupRow,
  fmtLeft,
  SectionCard,
  HeroBand,
  ListRow,
  PeopleLinks,
  PillButton,
  TitleButton,
  ProgressBar,
  RowGroup,
  useMediaQuery,
} from '@joepittsy/ui';
import type { DetailItem } from '@joepittsy/ui';
import { AbsError } from '../api/auth';
import { coverUrl, useBook } from '../api/items';
import { authorPath, narratorPath, seriesPath } from '../api/libraries';
import {
  bookDetails,
  bookProgress,
  descriptionSource,
  fmtClock,
  fmtLong,
  playLabel,
  sanitiseDescription,
} from './bookHelpers';
import { usePanelColor } from '../frame/usePanelColor';
import { usePlayer } from '../player/engine';
import { useUndoableJump } from '../player/useUndoableJump';
import { useDocumentTitle } from '../frame/useDocumentTitle';
import { PageSection } from '../components/PageSection';
import { PHONE } from '../player/playerCard';
import { BackLink } from '../components/BackLink';
import { useCoverDock } from './useCoverDock';
import { BookListening } from '../components/BookListening';
import { BookBookmarks } from '../components/BookBookmarks';
import { BookNextInSeries } from '../components/UpNext';
import { BookMoreBy } from '../components/BookMoreBy';
import { BookProgressMenu } from '../components/BookProgressMenu';
import { BookDownload, useHasBookDownload } from '../components/BookDownload';
import styles from './Book.module.css';

interface Props {
  /** `fromSeconds` left out: carry on where the server (or the player) has it. */
  onPlay?: (fromSeconds?: number) => void;
  onChapter?: (startSeconds: number) => void;
}

/** More than this many narrators and the hero says "and N more"; Details has them all. */
const NARRATORS_IN_HERO = 3;

// Default handlers for stories/tests; the app wires onPlay/onChapter to the player in App.tsx.
const noop = () => undefined;

export function Book({ onPlay = noop, onChapter = noop }: Props) {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const player = usePlayer();
  const { data: item, error, isPending, refetch } = useBook(id);
  const [pageEl, setPageEl] = useState<HTMLElement | null>(null);
  const [coverEl, setCoverEl] = useState<HTMLElement | null>(null);
  const cover = item ? coverUrl(item.id, item.updatedAt) : null;
  const wash = usePanelColor(cover);
  const hasDownload = useHasBookDownload(id);
  useCoverDock(pageEl, coverEl);
  const description = useMemo(() => {
    const raw = item?.media.metadata.description;
    // A description that is only a link reads as a source, not as a wall of address.
    return raw && !descriptionSource(raw) ? sanitiseDescription(raw) : '';
  }, [item]);
  const source = useMemo(() => {
    const raw = item?.media.metadata.description;
    return raw ? descriptionSource(raw) : null;
  }, [item]);
  const phone = useMediaQuery(PHONE);
  const jump = useUndoableJump(onChapter);
  useDocumentTitle(item?.media.metadata.title);

  if (isPending)
    return (
      <main className={styles.page}>
        <BackLink />
        <div className={`skeleton ${styles.loading}`} role="status" aria-label="Loading" />
      </main>
    );

  if (!item) {
    const missing = error instanceof AbsError && error.status === 404;
    return (
      <main className={styles.page}>
        <BackLink />
        <EmptyState
          className={styles.state}
          title={missing ? "This book isn't in your library" : "Couldn't load this book"}
          action={
            missing ? (
              <Link to="/">Back to your library</Link>
            ) : (
              <PillButton variant="primary" onClick={() => void refetch()}>
                Try again
              </PillButton>
            )
          }
        >
          {missing ? undefined : 'Check your connection and try again. If it keeps happening, the server may be down.'}
        </EmptyState>
      </main>
    );
  }

  const { metadata: m, duration, chapters } = item.media;
  const p = item.userMediaProgress;
  // The book in the player moves under us: its position, chapter and progress are the player's, not the last fetch.
  const now = bookProgress(item, player);
  const chapterIdx = now.chapterIndex;
  const started = now.currentTime > 0 && !now.isFinished;
  // The button resumes from where the player is, not from the last fetch.
  const resume = now.live ? { currentTime: now.currentTime, isFinished: now.isFinished } : p;
  // While this book is the one playing, the primary action pauses it rather than offering a no-op "Resume".
  const playingHere = player.item?.id === item.id && player.status === 'playing';
  // The action says what it will do and how much book is left, so one tap is enough to decide.
  const left = duration > 0 && !now.isFinished && started ? fmtLeft((duration - now.currentTime) * 1000) : '';
  const label = playingHere ? 'Pause' : [playLabel(resume), left].filter(Boolean).join(' · ');

  const status = now.isFinished
    ? 'Finished'
    : started
      ? [
          // The chapter, then the time left only when the button doesn't carry it (while it reads Pause): never twice.
          chapterIdx >= 0 && `Chapter ${chapterIdx + 1} of ${chapters.length}`,
          (playingHere || !left) && duration > 0 && fmtLeft((duration - now.currentTime) * 1000),
        ]
          .filter(Boolean)
          .join(' · ')
      : 'Not started';
  // Names link to their pages. An author is opened by id; a narrator is only a name, so it travels in the URL.
  const authors = m.authors.length > 0 && (
    <PeopleLinks
      people={m.authors.map((a) => a.name).join(', ')}
      onOpenPerson={(name) => {
        const author = m.authors.find((a) => a.name === name);
        if (author) void navigate(`/author/${encodeURIComponent(author.id)}`);
      }}
      hrefFor={(name) => {
        const author = m.authors.find((a) => a.name === name);
        return author ? authorPath(author.id) : undefined;
      }}
    />
  );
  const openNarrator = (name: string) => void navigate(narratorPath(name));
  const narratorHref = (name: string) => narratorPath(name);
  const heroNarrators = m.narrators.slice(0, NARRATORS_IN_HERO);
  const moreNarrators = m.narrators.length - heroNarrators.length;
  const series = m.series.length > 0 && (
    <>
      {m.series.map((s, i) => (
        <Fragment key={s.id}>
          {i > 0 && ', '}
          <TitleButton title={s.name} href={seriesPath(s.id)} onOpen={() => void navigate(seriesPath(s.id))} />
          {s.sequence && ` #${s.sequence}`}
        </Fragment>
      ))}
    </>
  );
  const meta = [m.publishedYear, duration > 0 && `${fmtLong(duration)} long`].filter(Boolean).join(' · ');
  const details: DetailItem[] = bookDetails(item).map((d) =>
    d.label === 'Narrators'
      ? {
          label: d.label,
          value: <PeopleLinks people={m.narrators.join(', ')} onOpenPerson={openNarrator} hrefFor={narratorHref} />,
        }
      : d.label === 'Series' && series
        ? { label: d.label, value: series }
        : d
  );
  if (authors) details.unshift({ label: m.authors.length > 1 ? 'Authors' : 'Author', value: authors });
  // Where a description that is only a link points: a fact about the book, so it sits with the others.
  if (source)
    details.push({
      label: 'Source',
      value: (
        <a className={styles.source} href={source.href} target="_blank" rel="noopener noreferrer">
          {source.host}
        </a>
      ),
    });

  return (
    <main className={styles.page} ref={setPageEl}>
      <BackLink />
      <HeroBand
        art={
          // useCoverDock's --dock-t minimises and fades it on the wide layout; it keeps its space in the hero.
          <div ref={setCoverEl} className={styles.hero}>
            <Artwork src={cover} fit="contain" placeholderClassName={styles.ph} lazy={false} />
          </div>
        }
        title={m.title}
        wash={wash}
        action={hasDownload && <BookDownload itemId={item.id} title={m.title} />}
      >
        {m.subtitle && <p className={styles.sub}>{m.subtitle}</p>}
        {/* A line each when there is room; on a phone each group runs on as one line (who, then what), so the
            action stays on the first screen. */}
        {(authors || m.narrators.length > 0) && (
          <div className={styles.run}>
            {authors && <p className={styles.line}>{authors}</p>}
            {m.narrators.length > 0 && (
              <p className={styles.line}>
                Narrated by{' '}
                <PeopleLinks people={heroNarrators.join(', ')} onOpenPerson={openNarrator} hrefFor={narratorHref} />
                {moreNarrators > 0 && ` and ${moreNarrators} more`}
              </p>
            )}
          </div>
        )}
        {(series || meta) && (
          <div className={styles.run}>
            {series && <p className={styles.line}>{series}</p>}
            {meta && <p className={styles.line}>{meta}</p>}
          </div>
        )}
        <div className={styles.progress}>
          <ProgressBar value={now.isFinished ? 1 : now.progress} label={`Progress through ${m.title}`} />
          {status && <p className={styles.line}>{status}</p>}
        </div>
        <div className={styles.actions}>
          <PillButton
            variant="primary"
            icon={playingHere ? 'pause' : 'play'}
            className={styles.action}
            onClick={() => (playingHere ? player.toggle() : onPlay(playLabel(resume) === 'Resume' ? undefined : 0))}
          >
            {label}
          </PillButton>
          <BookProgressMenu
            itemId={item.id}
            isFinished={now.isFinished}
            hasProgress={started || now.isFinished}
            canHide={started && !p?.hideFromContinueListening}
          />
        </div>
      </HeroBand>

      <div className={styles.body}>
        {/* Reading order is the visual order: the chapters straight after the hero, then about, listening and details. */}
        <div className={styles.main}>
          <BookNextInSeries bookId={item.id} finished={now.isFinished} />
          {chapters.length > 0 && (
            <PageSection title="Chapters" rows>
              <ul className={styles.chapters}>
                {chapters.map((c, i) => (
                  <ListRow
                    key={c.id}
                    // The number is a column of its own: hidden from assistive tech so a name isn't read as "101 - …".
                    lead={<span aria-hidden="true">{i + 1}</span>}
                    title={c.title}
                    aside={fmtClock(c.start)}
                    asideWideOnly
                    trailing={fmtClock(c.end - c.start, false)}
                    current={i === chapterIdx}
                    onClick={() => jump(c.start, `Chapter ${i + 1}`, started ? now.currentTime : null)}
                  />
                ))}
              </ul>
            </PageSection>
          )}

          {description && (
            <PageSection title="About this book">
              <ExpandableText>
                <div dangerouslySetInnerHTML={{ __html: description }} />
              </ExpandableText>
            </PageSection>
          )}

          <BookBookmarks item={item} onOpen={(b) => jump(b.time, b.title, started ? now.currentTime : null)} />
          <BookListening item={item} />
          <BookMoreBy book={item} progress={now.progress} isFinished={now.isFinished} />
        </div>
        {details.length > 0 && !phone && (
          <SectionCard className={styles.side} title="Details">
            {/* Wide only. The slot's height grows with the dock progress; the frame inside is always full size. */}
            <div className={styles.slot}>
              <div className={styles.docked} aria-hidden="true">
                <Artwork src={cover} fit="contain" placeholderClassName={styles.ph} lazy={false} />
              </div>
            </div>
            <DetailList items={details} />
          </SectionCard>
        )}
        {details.length > 0 && phone && (
          <RowGroup title="Details" prominent>
            {details.map((d) => (
              <GroupRow key={d.label} label={d.label} value={d.value} />
            ))}
          </RowGroup>
        )}
      </div>
    </main>
  );
}
