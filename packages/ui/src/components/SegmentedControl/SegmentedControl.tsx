import { Fragment, useId, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import styles from './SegmentedControl.module.css';

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
  /** Not selectable. */
  disabled?: boolean;
  /** Why it is disabled: shown as a tooltip and read out as the option's description. */
  reason?: string;
}

interface Props<T extends string> {
  /** Accessible name of the group. */
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: SegmentOption<T>[];
  /**
   * `pill` (default) joins the options in a rounded track with the chosen one filled; `underline` is plain text with a
   * line under the chosen one; `glass` is the pill in liquid glass, for sitting on a cover's colour.
   */
  variant?: 'pill' | 'underline' | 'glass';
  className?: string;
}

/**
 * A small radio group drawn as joined segments. One tab stop (the selected segment); the arrow keys move to
 * the next enabled one and select it. A disabled option stays visible and says why.
 */
export function SegmentedControl<T extends string>({
  label,
  value,
  onChange,
  options,
  variant = 'pill',
  className,
}: Props<T>) {
  const id = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  // Glass: one lens that slides to the chosen option, as iOS's segmented control moves its thumb. Measured from the
  // chosen button, and again whenever the group changes size (a font loading, an option arriving).
  const glass = variant === 'glass';
  const group = useRef<HTMLDivElement>(null);
  const [lens, setLens] = useState<{ x: number; w: number } | null>(null);
  const chosen = options.findIndex((o) => o.value === value);
  useLayoutEffect(() => {
    const box = group.current;
    if (!glass || !box) return;
    const measure = () => {
      const b = refs.current[chosen];
      setLens(b && b.offsetWidth > 0 ? { x: b.offsetLeft, w: b.offsetWidth } : null);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    return () => ro.disconnect();
  }, [glass, chosen, options.length]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const dir =
      e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!dir) return;
    e.preventDefault();
    const from = options.findIndex((o) => o.value === value);
    for (let step = 1; step <= options.length; step++) {
      const i = (((from + dir * step) % options.length) + options.length) % options.length;
      const o = options[i];
      if (o && !o.disabled) {
        onChange(o.value);
        refs.current[i]?.focus();
        return;
      }
    }
  };

  return (
    <div
      role="radiogroup"
      aria-label={label}
      ref={group}
      className={[styles.group, variant !== 'pill' && styles[variant], className].filter(Boolean).join(' ')}
      data-lens={glass && lens ? '' : undefined}
      onKeyDown={onKeyDown}
    >
      {glass && lens && (
        <span
          className={styles.lens}
          style={{ transform: `translateX(${lens.x}px)`, width: lens.w }}
          aria-hidden="true"
        />
      )}
      {options.map((o, i) => (
        <Fragment key={o.value}>
          <button
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            className={styles.seg}
            aria-checked={o.value === value}
            tabIndex={o.value === value ? 0 : -1}
            disabled={o.disabled}
            title={o.disabled ? o.reason : undefined}
            aria-describedby={o.disabled && o.reason ? `${id}-${o.value}` : undefined}
            onClick={() => onChange(o.value)}
          >
            {o.label}
          </button>
          {/* Outside the button, so the reason describes the option and never becomes part of its name. */}
          {o.disabled && o.reason && (
            <span id={`${id}-${o.value}`} className={styles.srOnly}>
              {o.reason}
            </span>
          )}
        </Fragment>
      ))}
    </div>
  );
}
