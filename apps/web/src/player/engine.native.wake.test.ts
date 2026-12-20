// @vitest-environment jsdom
// The web view sleeping at an awkward moment, or hearing the native player late. Whatever it missed, waking must never
// move the book, stop it, or send an old place first.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Rig } from './nativeTestKit';

vi.mock('./session', async (orig) =>
  (await import('./nativeTestKit')).sessionModule(await orig<typeof import('./session')>())
);
vi.mock('./handoffServer', async () => (await import('./nativeTestKit')).handoffServerModule());

let rig: Rig;
beforeEach(async () => {
  vi.resetModules();
  rig = await (await import('./nativeTestKit')).boot();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

const at = () => Math.round(rig.snapshot().position);
const status = () => rig.snapshot().status;

/** A lock-screen Play and 20 minutes of listening, all slept through. */
async function sleepThroughPlay(events: 'lost' | 'queue') {
  await rig.start();
  await rig.listen(50); // 500
  rig.engine.toggle();
  await rig.settle();
  rig.native.sleepJs(events);
  rig.pass(10 * 60_000);
  rig.native.remote('play');
  await rig.listen(300); // 800
  rig.world.sent.length = 0;
  rig.native.wakeJs();
  await rig.settle();
  await rig.wake();
}

describe('waking', () => {
  it('Play is pressed and the web view sleeps before hearing it start: waking does not move the book back', async () => {
    await rig.start();
    await rig.listen(50); // 500
    rig.engine.toggle();
    await rig.settle();
    rig.native.sleepJs();
    rig.engine.toggle(); // Play, then straight to sleep
    await rig.settle();
    await rig.listen(300);
    rig.native.wakeJs();
    await rig.wake();
    await rig.listen(2);

    expect(at(), 'Expected 802, where the native player is').toBe(802);
    expect(status(), 'Expected `playing`').toBe('playing');
  });

  it.each(['lost', 'queue'] as const)(
    'events %s while asleep: a lock-screen Play heard late does not rewind, and the old place is not sent first',
    async (events) => {
      const asked = () => rig.native.callsOf('getState').length;
      await sleepThroughPlay(events);
      expect(asked(), 'Expected the native player asked once or twice, not once per late event').toBeLessThanOrEqual(2);
      await rig.listen(40);

      expect(at(), 'Expected 840').toBe(840);
      expect(status(), 'Expected `playing`').toBe('playing');
      expect(rig.world.sent[0], 'Expected nothing older than 800 to be sent').toBeGreaterThanOrEqual(800);
    }
  );

  it('the end of the book, heard late, still counts as the end', async () => {
    const finished: string[] = [];
    rig.engine.onBookEnded((id) => finished.push(id));
    await rig.start(1200);
    rig.native.sleepJs('queue');
    await rig.listen(120);
    rig.native.wakeJs();
    await rig.settle();
    await rig.wake();

    expect(rig.snapshot().ended, 'Expected the book marked ended').toBe(true);
    expect(at(), 'Expected the very end').toBe(1300);
    expect(finished, 'Expected one end-of-book notice').toEqual(['li_1']);
  });

  it('waking while the native player is buffering is not a pause', async () => {
    await rig.start();
    await rig.listen(10);
    rig.native.status = 'waiting';
    await rig.wake();

    expect(status(), 'Expected still `playing`').toBe('playing');
  });
});

describe('a place on its way when the listener moves', () => {
  it('an event sent before a skip does not undo it: two quick skips move twice', async () => {
    await rig.start();
    await rig.listen(10); // 460
    rig.native.sleepJs('queue');
    await rig.listen(1); // 461, on its way
    rig.world.now += 500;
    rig.engine.skip(1);
    rig.native.wakeJs(); // the old place lands between the two presses
    rig.engine.skip(1);
    await rig.settle();

    expect(at(), 'Expected 460 and two skips of 30').toBe(520);
  });
});

describe('what the native player is left holding', () => {
  it('the web timer runs out first: the native limit goes too, so Play afterwards is not cut short', async () => {
    await rig.start();
    rig.engine.setSleep({ minutes: 1 });
    await rig.settle();
    await rig.listen(20);
    rig.pass(29_000); // the web clock runs ahead of what the native player counts
    await rig.listen(1);
    rig.pass(29_000);
    await rig.listen(1);
    expect(status(), 'Expected the timer to have stopped the book').toBe('paused');

    rig.engine.toggle();
    await rig.settle();
    await rig.listen(60);

    expect(status(), 'Expected still `playing`').toBe('playing');
  });

  it('another book fails to open: the lock screen cannot start the one before it', async () => {
    await rig.start();
    const session = await import('./session');
    vi.mocked(session.openSession).mockRejectedValueOnce(new Error('no'));
    await rig.engine.play('li_2');
    await rig.settle();
    rig.native.remote('play');

    expect(rig.native.playing, 'Expected silence').toBe(false);
  });

  it('a big lock-screen scrub leaves the place it came from in History', async () => {
    const log = await import('./jumpLog');
    const spy = vi.spyOn(log, 'recordJump');
    await rig.start();
    await rig.listen(10);
    rig.native.remote('changePlaybackPosition', 1100);
    await rig.settle();

    expect(spy).toHaveBeenCalledWith('li_1', 460, { to: 1100 });
  });
});

describe('buffering', () => {
  const buffering = () => rig.snapshot().buffering;

  it('says so while the native player waits for audio, and stops once it plays again', async () => {
    await rig.start();
    await rig.listen(10);
    rig.native.stall(true);
    await rig.settle();

    expect(buffering(), 'Expected buffering while native waits').toBe(true);
    expect(status(), 'Expected still `playing`').toBe('playing');

    rig.native.stall(false);
    await rig.settle();
    expect(buffering(), 'Expected buffering over once native plays').toBe(false);
  });

  it('a pause ends it', async () => {
    await rig.start();
    await rig.listen(10);
    rig.native.stall(true);
    await rig.settle();
    rig.engine.toggle();
    await rig.settle();

    expect(status(), 'Expected `paused`').toBe('paused');
    expect(buffering(), 'Expected no buffering once paused').toBe(false);
  });

  it('waking while native waits for audio shows buffering', async () => {
    await rig.start();
    await rig.listen(10);
    rig.native.status = 'waiting';
    await rig.wake();

    expect(buffering(), 'Expected buffering after waking').toBe(true);
  });
});

describe('streaming', () => {
  it('a book that isn’t downloaded is streamed in chunks, which start in seconds on a weak signal', async () => {
    await rig.start();
    const api = await import('./session');
    expect(vi.mocked(api.openSession).mock.calls.at(-1)?.[2], 'Expected chunked true').toBe(true);
  });
});
