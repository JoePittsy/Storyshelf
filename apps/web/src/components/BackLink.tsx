import { useRef, type MouseEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { ChevronLeft } from 'lucide-react';
import { backLabel, usePreviousPlace } from '../frame/routeTrail';
import { useTitleCollapse } from '../frame/useTitleCollapse';
import { markBack } from '../frame/navTransition';
import styles from './BackLink.module.css';

/**
 * Back to where the listener came from, named for it ("Authors", "The Tale of Peter Rabbit"), as they left it (query string and all)
 * when there is history, else the library.
 *
 * On a phone it is the page's navigation bar, as iOS draws one: pinned to the top, "‹ Authors" at the start, frosting
 * once the page scrolls under it, and showing the page's title small in the middle once its large title has gone under.
 */
export function BackLink() {
  const navigate = useNavigate();
  const hasHistory = useLocation().key !== 'default';
  const from = usePreviousPlace();
  const label = backLabel(hasHistory ? from?.path : null, from?.title);
  const bar = useRef<HTMLDivElement>(null);
  const { scrolled, collapsed, title } = useTitleCollapse(bar);
  const onClick = (e: MouseEvent) => {
    if (!hasHistory) return;
    e.preventDefault();
    // Slides back as iOS's Back does (frame/navTransition.ts).
    markBack();
    void navigate(-1);
  };
  return (
    <div
      ref={bar}
      className={styles.bar}
      data-scrolled={scrolled ? '' : undefined}
      data-collapsed={collapsed ? '' : undefined}
    >
      <Link to="/" className={styles.back} aria-label={`Back to ${label}`} onClick={onClick}>
        <span className={styles.arrow} aria-hidden="true">
          ←
        </span>
        <ChevronLeft className={styles.chevron} aria-hidden="true" size="1.55em" strokeWidth={2.4} />
        <span className={styles.label}>{label}</span>
      </Link>
      {/* The page's own h1 names it for assistive tech; this is only its echo. */}
      <span className={styles.title} aria-hidden="true">
        {title}
      </span>
    </div>
  );
}
