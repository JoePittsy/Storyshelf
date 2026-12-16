// @vitest-environment jsdom
// REQ-5: the sleep timer on the native player. "The sleep timer stops the book while locked." JavaScript keeps its own
// countdown and fade; the Swift gets the same limit (`setSleep`) and pauses the book itself, so it works with
// JavaScript asleep. The engine (player/engine.ts) must hand the native player the limit, keep it right as the timer
// changes, and show the book stopped when it learns that the native player stopped it. The book, the fake server and
// the fake native player are as in engine.native.test.ts; the book starts at 450 and plays at 1 s per second.
//
// Cases where the web view slept (JavaScript did not run, and the events were lost) are named "the web view slept".
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { Rig } from './nativeTestKit';

vi.mock('./session', async (orig) =>
  (await import('./nativeTestKit')).sessionModule(await orig<typeof import('./session')>())
);
vi.mock('./handoffServer', async () => (await import('./nativeTestKit')).handoffServerModule());

let rig: Rig;

async function fresh(options: Parameters<typeof import('./nativeTestKit').boot>[0] = {}) {
  vi.resetModules();
  rig = await (await import('./nativeTestKit')).boot(options);
}
beforeEach(() => fresh());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

const at = () => Math.round(rig.snapshot().position);
const status = () => rig.snapshot().status;
/** The "you fell asleep here" offer as the player would show it for a book paused at `position`. */
async function offer(position: number) {
  const asleep = await import('./fellAsleep');
  return renderHook(() => asleep.useFellAsleep('li_1', position, 'paused')).result.current;
}
async function playing(from?: number) {
  await rig.start(from);
  expect(status(), 'precondition: the book is playing natively').toBe('playing');
}
/** Chapter Three runs 700..1100: from 1020 an end-of-chapter timer has 80 s to run. */
const IN_CHAPTER_THREE = 1020;

describe('REQ-5: the sleep timer, with JavaScript awake', () => {
  // Given a minutes timer of 1 on a book playing from 450, the native player stops the book at 510 and the engine shows
  // it paused there with no timer, once: JavaScript does not pause what native has stopped.
  for (const sleepEventOrder of ['sleepEnd-first', 'pause-first'] as const) {
    it(`a minutes timer stops the book once, and the engine shows it paused with the timer cleared and the "fell asleep" place offered (${sleepEventOrder})`, async () => {
      await fresh({ sleepEventOrder });
      await playing();
      rig.engine.setSleep({ minutes: 1 });
      await rig.settle();

      await rig.listen(61);

      expect(status(), 'Expected `paused` once the timer ran out').toBe('paused');
      expect(rig.snapshot().sleep, 'Expected the timer cleared').toBeNull();
      expect(at(), 'Expected the book stopped at 450 + 60 = 510').toBe(510);
      expect(rig.native.playing, 'Expected no sound').toBe(false);
      expect(
        rig.native.callsOf('pause'),
        'Expected JavaScript not to pause a book native had already stopped'
      ).toHaveLength(0);
      expect(await offer(510), 'Expected the place the timer began (450) to be offered back').toMatchObject({
        itemId: 'li_1',
        target: 450,
        chapter: null,
        stoppedAt: 510,
      });
    });
  }

  it('an end-of-chapter timer stops the book at the end of the chapter, once, and the engine shows it paused with the timer cleared', async () => {
    await playing(IN_CHAPTER_THREE);
    rig.engine.setSleep('chapter'); // chapter Three ends at 1100
    await rig.settle();

    await rig.listen(85);

    expect(status(), 'Expected `paused` at the end of the chapter').toBe('paused');
    expect(rig.snapshot().sleep, 'Expected the timer cleared').toBeNull();
    expect(at(), 'Expected the book stopped at the end of chapter Three (1100)').toBeGreaterThanOrEqual(1099);
    expect(at(), 'Expected the book stopped at the end of chapter Three (1100)').toBeLessThanOrEqual(1100);
    expect(rig.native.callsOf('pause'), 'Expected no second pause from JavaScript').toHaveLength(0);
  });

  it('the fade lowers the native volume over the last seconds, and the volume is back at full once the book has stopped', async () => {
    await playing();
    rig.engine.setSleep({ minutes: 1 });
    await rig.settle();

    await rig.listen(55); // 5 s left
    expect(rig.native.volume, 'Expected a quarter of the volume with 5 s left (the web fade’s curve)').toBeCloseTo(
      0.25,
      1
    );

    await rig.listen(6);
    expect(status(), 'Expected `paused`').toBe('paused');
    expect(rig.native.volume, 'Expected the volume put back to full').toBe(1);
  });

  it('adding minutes moves the limit: the book stops 90 s after the first 30, not at the original minute', async () => {
    await playing();
    rig.engine.setSleep({ minutes: 1 });
    await rig.listen(30);
    rig.engine.setSleep({ addMinutes: 1 });
    await rig.settle();

    await rig.listen(55); // 85 s in
    expect(status(), 'Expected the book still playing 85 s in (the limit is 120 s)').toBe('playing');
    expect(rig.native.playing, 'Expected sound').toBe(true);

    await rig.listen(40); // 125 s in
    expect(status(), 'Expected `paused` once the added minute ran out').toBe('paused');
    expect(at(), 'Expected the book stopped at 450 + 120 = 570').toBe(570);
  });

  it('turning the timer off keeps the book playing past the old limit', async () => {
    await playing();
    rig.engine.setSleep({ minutes: 1 });
    await rig.listen(10);
    rig.engine.setSleep('off');
    await rig.settle();

    await rig.listen(120);

    expect(status(), 'Expected the book still playing: the timer was turned off').toBe('playing');
    expect(rig.native.playing, 'Expected sound').toBe(true);
    expect(at(), 'Expected 450 + 130 = 580').toBe(580);
  });

  it('a speed change leaves a minutes timer counting real playing time: the book stops after 60 s, however fast it plays', async () => {
    await playing();
    rig.engine.setSleep({ minutes: 1 });
    rig.engine.setRate(2);
    await rig.settle();

    await rig.listen(58);
    expect(status(), 'Expected the book still playing after 58 s').toBe('playing');

    await rig.listen(4);
    expect(status(), 'Expected `paused` after 60 s of playing').toBe('paused');
    expect(at(), 'Expected the book stopped at 450 + 60 s x 2 = 570').toBe(570);
  });

  it('a speed change leaves an end-of-chapter timer at the end of the chapter, not at the end of the same number of seconds', async () => {
    await playing(IN_CHAPTER_THREE);
    rig.engine.setSleep('chapter');
    rig.engine.setRate(2);
    await rig.settle();

    await rig.listen(39); // 1098
    expect(status(), 'Expected the book still playing at 1098').toBe('playing');

    await rig.listen(3);
    expect(status(), 'Expected `paused` at the end of the chapter').toBe('paused');
    expect(at(), 'Expected the book stopped at the end of chapter Three (1100)').toBeGreaterThanOrEqual(1099);
    expect(at(), 'Expected the book stopped at the end of chapter Three (1100)').toBeLessThanOrEqual(1101);
  });

  it('a seek back within the chapter leaves an end-of-chapter timer at the end of that chapter, across the file boundary', async () => {
    await playing(IN_CHAPTER_THREE);
    rig.engine.setSleep('chapter');
    rig.engine.seek(710); // still chapter Three, in file B
    await rig.settle();

    await rig.listen(389); // 1099, in file C
    expect(status(), 'Expected the book still playing at 1099').toBe('playing');

    await rig.listen(3);
    expect(status(), 'Expected `paused` at the end of the chapter').toBe('paused');
    expect(at(), 'Expected the book stopped at the end of chapter Three (1100)').toBeGreaterThanOrEqual(1099);
    expect(at(), 'Expected the book stopped at the end of chapter Three (1100)').toBeLessThanOrEqual(1101);
  });

  it('a paused book does not count down: after ten minutes paused, the timer still has the time it had', async () => {
    await playing();
    rig.engine.setSleep({ minutes: 1 });
    await rig.listen(30);
    rig.engine.toggle();
    await rig.settle();
    rig.pass(10 * 60_000);

    rig.engine.toggle(); // Play after a long pause: the file may be loaded afresh, which must not lose the timer
    await rig.settle(120);
    expect(status(), 'precondition: playing again').toBe('playing');

    await rig.listen(25); // 55 s of playing in all
    expect(status(), 'Expected the book still playing: 30 s of the timer are left').toBe('playing');

    await rig.listen(10);
    expect(status(), 'Expected `paused` once the 30 s left had run out').toBe('paused');
  });

  it('a timer set before Play, on a restored book, stops the book once it plays', async () => {
    rig.engine.restore(
      { id: 'li_1', title: 'The Book', author: 'An Author', duration: 1300, position: 450, updatedAt: rig.world.now },
      []
    );
    rig.engine.setSleep({ minutes: 1 });

    await playing();
    await rig.listen(61);

    expect(status(), 'Expected `paused` after the timer’s minute of playing').toBe('paused');
    expect(at(), 'Expected the book stopped at 510').toBe(510);
  });
});

describe('REQ-5: the sleep timer, with the web view asleep', () => {
  // On waking the engine reads the native state (`sleepEndedAt`) and shows what happened.

  it('the web view slept through a minutes timer: on waking the engine shows `paused` at the place, the timer cleared and the "fell asleep" place offered', async () => {
    await playing();
    rig.engine.setSleep({ minutes: 1 });
    await rig.settle();
    rig.native.sleepJs();
    await rig.listen(70); // native stopped the book at 510 after 60 s; nothing was heard

    rig.native.wakeJs();
    await rig.wake();

    expect(status(), 'Expected `paused`: native stopped the book while the web view slept').toBe('paused');
    expect(at(), 'Expected the place where the timer stopped the book, 510, not further').toBe(510);
    expect(rig.snapshot().sleep, 'Expected the timer cleared').toBeNull();
    expect(
      await offer(510),
      'Expected the place the timer began (450) to be offered back, as when JavaScript is awake'
    ).toMatchObject({
      itemId: 'li_1',
      target: 450,
      stoppedAt: 510,
    });
    expect(rig.native.callsOf('pause'), 'Expected JavaScript not to pause a book native had stopped').toHaveLength(0);
  });

  it('the web view slept through an end-of-chapter timer: on waking the engine shows `paused` at the end of the chapter, with the timer cleared', async () => {
    await playing(IN_CHAPTER_THREE);
    rig.engine.setSleep('chapter');
    await rig.settle();
    rig.native.sleepJs();
    await rig.listen(90);

    rig.native.wakeJs();
    await rig.wake();

    expect(status(), 'Expected `paused`').toBe('paused');
    expect(at(), 'Expected the book at the end of chapter Three').toBeGreaterThanOrEqual(1099);
    expect(at(), 'Expected the book to stop at the end of chapter Three').toBeLessThanOrEqual(1100);
    expect(rig.snapshot().sleep, 'Expected the timer cleared').toBeNull();
  });

  it('the web view slept through a minutes timer, and a headphone press later plays on without the old limit', async () => {
    await playing();
    rig.engine.setSleep({ minutes: 1 });
    await rig.settle();
    rig.native.sleepJs();
    await rig.listen(70);
    rig.native.wakeJs();
    await rig.wake();

    rig.native.remote('togglePlayPause');
    await rig.listen(90);

    expect(status(), 'Expected the book to play on: the timer that stopped it is spent').toBe('playing');
    expect(rig.native.playing, 'Expected sound').toBe(true);
  });
});
