import type { RefObject } from 'react';
import { useDragDismiss } from '../../hooks/useDragDismiss';
import { useMediaQuery } from '../../hooks/useMediaQuery';

/** The slider keeps its own touches; a pull that starts on a button still closes the sheet. */
const OWN_TOUCH = 'input';

/**
 * Pull down to close, for a popover that is a bottom sheet on a phone (.popSheet in SpeedControl.module.css). The
 * popover stays in the page when closed, so what the pull left on it is cleared once it has gone.
 */
export function usePopSheet(pop: RefObject<HTMLDivElement | null>): void {
  const phone = useMediaQuery('(max-width: 39.99em)');
  const reduced = useMediaQuery('(prefers-reduced-motion: reduce)');
  useDragDismiss(pop, {
    enabled: phone && !reduced,
    ownTouch: OWN_TOUCH,
    scroller: pop,
    settle: 'transform var(--dur-sheet) var(--ease-sheet)',
    onPull: (fraction) => pop.current?.style.setProperty('--pull', String(fraction)),
    onDismiss: () => {
      const el = pop.current;
      if (!el) return;
      el.hidePopover?.();
      requestAnimationFrame(() => {
        el.style.transition = '';
        el.style.transform = '';
        el.style.removeProperty('--pull');
      });
    },
  });
}
