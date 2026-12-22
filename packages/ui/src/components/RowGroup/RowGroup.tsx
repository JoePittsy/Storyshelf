import { useId, type ReactNode } from 'react';
import { ArrowUpRight, ChevronRight } from 'lucide-react';
import styles from './RowGroup.module.css';

interface GroupProps {
  /** Small heading above the group (h2). */
  title?: string;
  /** The heading at section-title size, for a group that is a section of a page rather than of a settings list. */
  prominent?: boolean;
  /** Muted explanation under the group: what its rows do. */
  footer?: ReactNode;
  className?: string;
  /** Rows: GroupRow, SwitchRow, a Select with `variant="row"`, or a list of ListRow or ActivityRow. */
  children: ReactNode;
}

/** iOS's inset grouped list: full-width rows on one rounded surface with hairlines between, for settings and filters. */
export function RowGroup({ title, prominent, footer, className, children }: GroupProps) {
  const id = useId();
  return (
    <section className={[styles.section, className].filter(Boolean).join(' ')} aria-labelledby={title ? id : undefined}>
      {title && (
        <h2 id={id} className={prominent ? `${styles.title} ${styles.prominent}` : styles.title}>
          {title}
        </h2>
      )}
      <div className={styles.group}>{children}</div>
      {footer != null && <div className={styles.footer}>{footer}</div>}
    </section>
  );
}

interface RowProps {
  label: ReactNode;
  /** The row's current value, at its end in secondary label. */
  value?: ReactNode;
  /** Before the label, e.g. an avatar. */
  lead?: ReactNode;
  /** Makes the row a link. With `onNavigate` a plain click stays in the app; without it, it opens in a new tab. */
  href?: string;
  onNavigate?: (href: string) => void;
  /** Makes the row a button: an action, not a place. */
  onClick?: () => void;
  danger?: boolean;
  disabled?: boolean;
  busy?: boolean;
}

/** One row of a RowGroup: a name and its value, a link to another screen, or an action. */
export function GroupRow({ label, value, lead, href, onNavigate, onClick, danger, disabled, busy }: RowProps) {
  const body = (
    <>
      {lead}
      <span className={styles.label}>{label}</span>
      {value != null && <span className={styles.value}>{value}</span>}
    </>
  );
  const cls = [styles.row, (href || onClick) && styles.tap, danger && styles.danger].filter(Boolean).join(' ');
  if (href)
    return (
      <a
        className={cls}
        href={href}
        {...(onNavigate ? {} : { target: '_blank', rel: 'noreferrer' })}
        onClick={(e) => {
          if (!onNavigate || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          onNavigate(href);
        }}
      >
        {body}
        {onNavigate ? (
          <ChevronRight className={styles.glyph} size="1.1em" aria-hidden="true" />
        ) : (
          <ArrowUpRight className={styles.glyph} size="1.1em" aria-hidden="true" />
        )}
      </a>
    );
  if (onClick)
    return (
      <button type="button" className={cls} onClick={onClick} disabled={disabled} aria-busy={busy || undefined}>
        {body}
      </button>
    );
  return <div className={cls}>{body}</div>;
}

interface SwitchProps {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}

/** A RowGroup row that is on or off. The whole row toggles it. */
export function SwitchRow({ label, checked, onChange }: SwitchProps) {
  return (
    <label className={`${styles.row} ${styles.tap}`}>
      <span className={styles.label}>{label}</span>
      <input
        type="checkbox"
        role="switch"
        className={styles.switch}
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
    </label>
  );
}
