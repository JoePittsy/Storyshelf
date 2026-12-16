/** One JavaScript heartbeat, recorded with the wall clock so a suspended page shows up as a gap. */
export interface Beat {
  /** ms since the epoch. */
  t: number;
  playing: boolean;
  /** The page was hidden (the phone locked, or another app in front). */
  hidden: boolean;
  /** First beat after the page opened: the time before it is not a gap. */
  start?: boolean;
  /** Result of the harmless GET made on this beat while hidden. */
  net?: 'ok' | 'fail';
}

export interface Group {
  /** Seconds spent hidden (from each hidden beat to the next). */
  hiddenSeconds: number;
  /** Of those, the seconds in which beats kept coming (no gap of more than twice the interval). */
  ranSeconds: number;
  longestGap: number;
  netOk: number;
  netFailed: number;
}

export interface Summary {
  playing: Group;
  paused: Group;
}

export const BEAT_MS = 5000;

const empty = (): Group => ({ hiddenSeconds: 0, ranSeconds: 0, longestGap: 0, netOk: 0, netFailed: 0 });

/** Time with the page hidden, split by whether the book was playing, and how much of it the page's code ran. */
export function summarise(beats: Beat[], interval = BEAT_MS): Summary {
  const out: Summary = { playing: empty(), paused: empty() };
  const sorted = [...beats].sort((a, b) => a.t - b.t);
  sorted.forEach((a, i) => {
    const g = a.playing ? out.playing : out.paused;
    if (a.hidden && a.net) g[a.net === 'ok' ? 'netOk' : 'netFailed']++;
    const b = sorted[i + 1];
    if (!a.hidden || !b || b.start) return;
    const gap = (b.t - a.t) / 1000;
    g.hiddenSeconds += gap;
    if (gap <= (2 * interval) / 1000) g.ranSeconds += gap;
    g.longestGap = Math.max(g.longestGap, gap);
  });
  return out;
}

export function describe(g: Group): string {
  if (g.hiddenSeconds === 0) return 'No locked time recorded.';
  const r = Math.round;
  const net =
    g.netOk + g.netFailed > 0 ? ` Server requests from locked: ${g.netOk} worked, ${g.netFailed} failed.` : '';
  return `Web code ran for ${r(g.ranSeconds)} of ${r(g.hiddenSeconds)} s while locked; longest gap ${r(g.longestGap)} s.${net}`;
}
