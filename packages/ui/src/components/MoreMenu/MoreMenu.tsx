import { useId, useRef, useState, type ReactNode } from 'react';
import { Ellipsis } from 'lucide-react';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import styles from './MoreMenu.module.css';

export interface MoreMenuItem {
  label: string;
  onSelect: () => void;
  /** A place- or data-losing action: tonal red text. */
  danger?: boolean;
  disabled?: boolean;
  /** A glyph at the row's end, as an iOS menu draws one. Decorative: the label names the row. Shown in the
   * iOS-style menu only (`glass`, and every variant on a phone). */
  icon?: ReactNode;
}

interface Props {
  /** The button's accessible name, and the panel's: "More actions", "More for The Hobbit". */
  label: string;
  items: MoreMenuItem[];
  /** The work started by an item is still running: the button says so (aria-busy). */
  busy?: boolean;
  /**
   * `ghost` (default): the tonal circle beside a primary pill. `quiet`: no fill until hovered, in tertiary label, for a
   * tile's caption. `glass`: a liquid glass circle, for a cover's colour, opening an iOS-style menu: the frosted
   * material, full-width rows with their glyphs at the end and hairlines between them, growing out of the button. On a phone every variant opens that menu.
   */
  variant?: 'ghost' | 'quiet' | 'glass';
  className?: string;
}

/**
 * The overflow for a surface's secondary actions: a quiet round button (…) that opens a native popover of labelled
 * rows. A disclosure, not an ARIA menu, like the sleep timer's options: the rows are ordinary buttons in the tab order.
 * The popover is in the top layer, closes on Esc and outside click, returns focus to the button, and is placed under the
 * button with CSS anchor positioning, flipping to stay on screen. Choosing a row closes it, then calls `onSelect`.
 */
export function MoreMenu({ label, items, busy, variant = 'ghost', className }: Props) {
  const id = useId();
  const pop = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const phone = useMediaQuery('(max-width: 39.99em)');
  const glassMenu = variant === 'glass' || phone;
  // The menu lines up with, and grows out of, the button's edge nearer the side of the screen: a tile on the left opens
  // to the right.
  const [side, setSide] = useState<'start' | 'end'>('end');
  return (
    <span className={[styles.root, className].filter(Boolean).join(' ')}>
      <button
        ref={trigger}
        type="button"
        className={[styles.trigger, variant !== 'ghost' && styles[variant]].filter(Boolean).join(' ')}
        popoverTarget={id}
        aria-label={label}
        aria-busy={busy || undefined}
      >
        <Ellipsis size="1.3em" aria-hidden="true" />
      </button>
      <div
        id={id}
        ref={pop}
        popover="auto"
        className={[styles.pop, glassMenu && styles.popGlass].filter(Boolean).join(' ')}
        data-side={glassMenu ? side : undefined}
        onBeforeToggle={(e) => {
          const box = trigger.current?.getBoundingClientRect();
          if (e.newState === 'open' && box) setSide(box.left + box.width / 2 < window.innerWidth / 2 ? 'start' : 'end');
        }}
        role="group"
        aria-label={label}
      >
        {items.map((item) => (
          <button
            key={item.label}
            type="button"
            className={[styles.item, item.danger && styles.danger].filter(Boolean).join(' ')}
            disabled={item.disabled}
            onClick={() => {
              pop.current?.hidePopover?.();
              item.onSelect();
            }}
          >
            <span className={styles.label}>{item.label}</span>
            {glassMenu && item.icon && (
              <span className={styles.icon} aria-hidden="true">
                {item.icon}
              </span>
            )}
          </button>
        ))}
      </div>
    </span>
  );
}
