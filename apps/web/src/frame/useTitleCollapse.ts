import { useEffect, useState, type RefObject } from 'react';

/**
 * For an iOS navigation bar: whether the page has scrolled at all (the bar frosts), and whether the page's large title
 * has gone under the bar (the bar shows the title small, centred). The title is the first h1 in the bar's <main>,
 * watched as the page changes, since a screen's heading often arrives with its data.
 */
export function useTitleCollapse(bar: RefObject<HTMLElement | null>): {
  scrolled: boolean;
  collapsed: boolean;
  title: string;
} {
  const [scrolled, setScrolled] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [title, setTitle] = useState('');

  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 2);
    const frame = requestAnimationFrame(on);
    window.addEventListener('scroll', on, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', on);
    };
  }, []);

  useEffect(() => {
    const el = bar.current;
    const main = el?.closest('main');
    if (!el || !main || typeof IntersectionObserver === 'undefined') return;
    let io: IntersectionObserver | null = null;
    let watched: HTMLElement | null = null;
    const attach = () => {
      const h = main.querySelector<HTMLElement>('h1');
      setTitle(h?.textContent?.trim() ?? '');
      if (h === watched) return;
      io?.disconnect();
      watched = h;
      if (!h) return setCollapsed(false);
      io = new IntersectionObserver(
        ([e]) => setCollapsed(!e.isIntersecting && e.boundingClientRect.top < el.getBoundingClientRect().bottom),
        // The heading counts as gone once its last line is under the bar.
        { rootMargin: `-${Math.round(el.getBoundingClientRect().bottom)}px 0px 0px 0px` }
      );
      io.observe(h);
    };
    const frame = requestAnimationFrame(attach);
    const mo = new MutationObserver(attach);
    mo.observe(main, { childList: true, subtree: true, characterData: true });
    return () => {
      cancelAnimationFrame(frame);
      mo.disconnect();
      io?.disconnect();
    };
  }, [bar]);

  return { scrolled, collapsed, title };
}
