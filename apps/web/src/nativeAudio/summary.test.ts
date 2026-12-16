import { describe as suite, expect, it } from 'vitest';
import { describe, summarise, type Beat } from './summary';

const beat = (sec: number, extra: Partial<Beat> = {}): Beat => ({
  t: sec * 1000,
  playing: true,
  hidden: true,
  ...extra,
});

suite('summarise', () => {
  it('counts a steady run of beats as code running the whole time', () => {
    const beats = [0, 5, 10, 15, 20].map((s) => beat(s));
    const g = summarise(beats).playing;
    expect(g.hiddenSeconds).toBe(20); // the last beat has no next one
    expect(g.ranSeconds).toBe(20);
    expect(g.longestGap).toBe(5);
  });

  it('does not count a long gap as running, and reports the longest', () => {
    const beats = [beat(0), beat(5), beat(65), beat(70, { hidden: false }), beat(75, { hidden: false })];
    const g = summarise(beats).playing;
    expect(g.hiddenSeconds).toBe(70);
    expect(g.ranSeconds).toBe(10);
    expect(g.longestGap).toBe(60);
  });

  it('keeps playing and paused apart', () => {
    const beats = [
      beat(0),
      beat(5),
      beat(10, { playing: false }),
      beat(300, { playing: false }),
      beat(305, { hidden: false }),
    ];
    const s = summarise(beats);
    expect(s.playing.hiddenSeconds).toBe(10);
    expect(s.paused.hiddenSeconds).toBe(295);
    expect(s.paused.ranSeconds).toBe(5); // only the last 5 s had beats coming
    expect(s.paused.longestGap).toBe(290);
  });

  it('ignores the time before the page was opened again', () => {
    const g = summarise([beat(0), beat(5), beat(4000, { start: true }), beat(4005)]).playing;
    expect(g.hiddenSeconds).toBe(10); // 0 to 5 and 4000 to 4005; not the 3995 s between
    expect(g.longestGap).toBe(5);
  });

  it('counts server requests made while hidden', () => {
    const beats = [
      beat(0, { net: 'ok' }),
      beat(5, { net: 'fail' }),
      beat(10, { net: 'ok' }),
      beat(15, { hidden: false, net: 'ok' }),
    ];
    const g = summarise(beats).playing;
    expect([g.netOk, g.netFailed]).toEqual([2, 1]);
  });

  it('does not depend on the order beats were stored in', () => {
    expect(summarise([beat(10), beat(0), beat(5)]).playing.hiddenSeconds).toBe(10);
  });
});

suite('describe', () => {
  it('reads as a plain sentence', () => {
    const g = { hiddenSeconds: 600, ranSeconds: 590, longestGap: 12, netOk: 0, netFailed: 0 };
    expect(describe(g)).toBe('Web code ran for 590 of 600 s while locked; longest gap 12 s.');
  });
  it('says so when there is no locked time', () => {
    expect(describe(summarise([]).paused)).toBe('No locked time recorded.');
  });
});
