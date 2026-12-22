// The text size chosen in iOS Settings (Display & Brightness, or Accessibility). Web pages don't follow it by
// themselves, but WebKit sets the system font `-apple-system-body` at that size: 17px as shipped. Measured here, it
// becomes --text-scale, which --page-scale multiplies by (@joepittsy/ui global.css), so everything sized in em follows.

/** The body size iOS ships with. */
const SHIPPED = 17;
/** Past this the layouts run out of room on a phone, as headings and covers grow with the text. */
export const MAX_TEXT_SCALE = 1.5;
const MIN_TEXT_SCALE = 0.85;

/** The scale for a measured body size. Anything unreadable is 1. */
export function textScale(bodyPx: number): number {
  if (!Number.isFinite(bodyPx) || bodyPx <= 0) return 1;
  return Math.round(Math.min(MAX_TEXT_SCALE, Math.max(MIN_TEXT_SCALE, bodyPx / SHIPPED)) * 1000) / 1000;
}

function measure(): number {
  const probe = document.createElement('span');
  probe.style.cssText = 'position:absolute;visibility:hidden;font:-apple-system-body';
  document.body.append(probe);
  const px = parseFloat(getComputedStyle(probe).fontSize);
  probe.remove();
  return px;
}

/** Follows iOS's text size, now and whenever the app comes back to the front (it is changed in Settings or Control Centre). */
export function followTextSize(): void {
  // iPhone and iPad only: a Mac's system body is 13px at its ordinary size.
  if (!globalThis.CSS?.supports?.('-webkit-touch-callout', 'none')) return;
  const apply = () => document.documentElement.style.setProperty('--text-scale', String(textScale(measure())));
  apply();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') apply();
  });
  addEventListener('focus', apply);
}
