import { useId } from 'react';
import { ChevronDown, ChevronsUpDown } from 'lucide-react';
import styles from './Select.module.css';

export interface SelectOption {
  value: string;
  label: string;
}

interface Props {
  label: string;
  /** Keep the label for assistive tech only. */
  hideLabel?: boolean;
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  disabled?: boolean;
  className?: string;
  /**
   * field: a labelled form field. menu: a compact pill showing just the choice, as an iOS pop-up button (Sort on a
   * phone); the label is still its accessible name, visually hidden.
   */
  variant?: 'field' | 'menu';
}

/** A styled native select: the browser's own keyboard handling and mobile picker, with a label and chevron. */
export function Select({ label, hideLabel, value, onChange, options, disabled, className, variant = 'field' }: Props) {
  const menu = variant === 'menu';
  const id = useId();
  return (
    <div className={[styles.field, menu && styles.menu, className].filter(Boolean).join(' ')}>
      <label htmlFor={id} className={hideLabel || menu ? styles.hidden : styles.label}>
        {label}
      </label>
      <div className={styles.wrap}>
        <select
          id={id}
          className={styles.select}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        >
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        {menu ? (
          <ChevronsUpDown className={styles.chevron} aria-hidden="true" size="1em" />
        ) : (
          <ChevronDown className={styles.chevron} aria-hidden="true" size="1.1em" />
        )}
      </div>
    </div>
  );
}
