import { useRef } from 'react';
import { useGlassBarInUse } from '../glassBar/state';
import { useTitleCollapse } from './useTitleCollapse';
import bar from '../components/BackLink.module.css';
import styles from './LargeTitle.module.css';

/**
 * A section's title (Library, History, Settings). In the iPhone app, where the native tab bar names the sections, it is
 * an iOS large title: big and bold at the top of the page, then small in the middle of a frosted bar once it has
 * scrolled under. Elsewhere the section tabs already say where you are, so it is for screen readers only.
 */
export function LargeTitle({ children }: { children: string }) {
  const glass = useGlassBarInUse();
  if (!glass) return <h1 className={styles.srOnly}>{children}</h1>;
  return <Collapsing>{children}</Collapsing>;
}

/** Its own component, so the title is watched from when the bar is drawn: the native bar can turn up after the page. */
function Collapsing({ children }: { children: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const { scrolled, collapsed } = useTitleCollapse(ref);
  return (
    <>
      <div
        ref={ref}
        className={bar.bar}
        data-scrolled={scrolled ? '' : undefined}
        data-collapsed={collapsed ? '' : undefined}
      >
        <span />
        <span className={bar.title} aria-hidden="true">
          {children}
        </span>
      </div>
      <h1 className={styles.large}>{children}</h1>
    </>
  );
}
