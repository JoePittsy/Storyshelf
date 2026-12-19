import { useState, type ReactNode } from 'react';
import { SkipBack, Play, SkipForward } from 'lucide-react';
import styles from './TransportButtons.module.css';

interface Props {
  /** Whether it is playing now: the middle button shows Pause, otherwise Play. */
  playing: boolean;
  onPlayPause: () => void;
  /** A button with no handler is disabled. */
  onPrevious?: () => void;
  onNext?: () => void;
  /** Disables all three (nothing loaded, not signed in). */
  disabled?: boolean;
  previousDisabled?: boolean;
  nextDisabled?: boolean;
  /** Solid glyphs instead of outlines. */
  filled?: boolean;
  /** `lg` scales the whole row up for a full-screen player; `xl` makes Play the one big focal button. */
  size?: 'md' | 'lg' | 'xl';
  /**
   * `circle` (default): Play is the inverted circle. `bare`: every control is a glyph in full label colour with no
   * fill, as Apple's players draw them over a cover's colour; Play is a filled glyph, and a press dims and shrinks it.
   */
  variant?: 'circle' | 'bare';
  /** Leave out the outer Previous and Next buttons (a screen that puts chapter moves elsewhere). Default true. */
  ends?: boolean;
  /** Accessible names for the outer buttons; "Previous" and "Next" by default. */
  previousLabel?: string;
  nextLabel?: string;
  /** Extra controls between Previous and Play, and between Play and Next (e.g. skip back / forward). */
  beforePlay?: ReactNode;
  afterPlay?: ReactNode;
  className?: string;
}

/** Previous / play-pause / next. Stateless: the caller owns playback and passes what it is doing. Sized in em. */
export function TransportButtons({
  playing,
  onPlayPause,
  onPrevious,
  onNext,
  disabled = false,
  previousDisabled = false,
  nextDisabled = false,
  filled,
  size = 'md',
  variant = 'circle',
  ends = true,
  previousLabel = 'Previous',
  nextLabel = 'Next',
  beforePlay,
  afterPlay,
  className,
}: Props) {
  const bare = variant === 'bare';
  // Whether Play/Pause has changed since the button appeared: only a change pops the glyph, not the first render.
  const [shown, setShown] = useState(playing);
  const [swapped, setSwapped] = useState(false);
  if (shown !== playing) {
    setShown(playing);
    setSwapped(true);
  }
  const fill = filled ? 'currentColor' : undefined;
  const playLabel = playing ? 'Pause' : 'Play';
  return (
    <div
      className={[
        styles.transport,
        size === 'lg' ? styles.lg : size === 'xl' ? styles.xl : '',
        bare && styles.bare,
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      role="group"
      aria-label="Playback controls"
    >
      {ends && (
        <button
          type="button"
          className={styles.btn}
          disabled={disabled || previousDisabled || !onPrevious}
          onClick={onPrevious}
          title={previousLabel}
          aria-label={previousLabel}
        >
          <SkipBack size="1.15em" fill={fill} aria-hidden="true" />
        </button>
      )}
      {beforePlay}
      <button
        type="button"
        className={[styles.btn, styles.play, swapped && styles.swapped].filter(Boolean).join(' ')}
        disabled={disabled}
        onClick={onPlayPause}
        title={playLabel}
        aria-label={playLabel}
      >
        {/* Keyed by state, so after the first change a bare glyph pops in afresh each time, as an SF Symbol replaces itself. */}
        {playing ? (
          <svg key="pause" width="1em" height="1em" viewBox="0 0 14 14" fill="currentColor" aria-hidden="true">
            <rect x="2" y="1" width="4" height="12" rx="1" />
            <rect x="8" y="1" width="4" height="12" rx="1" />
          </svg>
        ) : (
          <Play key="play" size="1em" fill={bare ? 'currentColor' : fill} aria-hidden="true" />
        )}
      </button>
      {afterPlay}
      {ends && (
        <button
          type="button"
          className={styles.btn}
          disabled={disabled || nextDisabled || !onNext}
          onClick={onNext}
          title={nextLabel}
          aria-label={nextLabel}
        >
          <SkipForward size="1.15em" fill={fill} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
