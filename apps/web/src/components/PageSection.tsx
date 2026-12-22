import type { ReactNode } from 'react';
import { RowGroup, SectionCard, useMediaQuery } from '@joepittsy/ui';
import { PHONE } from '../player/playerCard';
import styles from './PageSection.module.css';

interface Props {
  title: string;
  /** The children are rows that run edge to edge on a phone. Otherwise they are padded as words. */
  rows?: boolean;
  className?: string;
  children: ReactNode;
}

/** A section of a book's page: a card on a wide screen; on a phone, a heading over an iOS grouped list. */
export function PageSection({ title, rows, className, children }: Props) {
  if (!useMediaQuery(PHONE))
    return (
      <SectionCard title={title} className={className}>
        {children}
      </SectionCard>
    );
  return (
    <RowGroup title={title} prominent>
      {rows ? children : <div className={[styles.words, className].filter(Boolean).join(' ')}>{children}</div>}
    </RowGroup>
  );
}
