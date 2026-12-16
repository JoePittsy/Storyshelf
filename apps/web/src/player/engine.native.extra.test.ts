// @vitest-environment jsdom
// What the native contract decides beyond the first test files: the end of the book, `playedMs` as the count of listened
// time after the web view slept, the place a lock-screen command reports, and a sleep limit that falls on a file's end.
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
const lastSent = () => rig.world.sent[rig.world.sent.length - 1];

describe('the end of the book on native', () => {
  it('native ends the book once: the engine shows it ended and paused at the end, sends the end, and says so', async () => {
    const finished: string[] = [];
    rig.engine.onBookEnded((id) => finished.push(id));
    await rig.start(1295);

    await rig.listen(10);

    expect(status(), 'Expected `paused` once the book ended').toBe('paused');
    expect(rig.snapshot().ended, 'Expected the book marked ended').toBe(true);
    expect(at(), 'Expected the place at the very end, 1300').toBe(1300);
    expect(lastSent(), 'Expected the end, 1300, to be sent').toBe(1300);
    expect(finished, 'Expected one end-of-book notice').toEqual(['li_1']);
    expect(rig.native.loads, 'Expected no reload by JavaScript').toHaveLength(1);
  });
});

describe('playedMs counts listened time the web view slept through', () => {
  it('native counts real playing time since load, and a new load starts again', async () => {
    await rig.start();
    await rig.listen(7);
    expect((await rig.native.getState()).playedMs, 'Expected 7 s played').toBe(7000);

    await rig.native.load({ ...rig.native.loads[0] });
    expect((await rig.native.getState()).playedMs, 'Expected the count to start again at a load').toBe(0);
  });

  it('after 100 s asleep while playing, the engine counts those 100 s as listened (not the 30 s a gap is capped at)', async () => {
    await rig.start();
    await rig.listen(5);
    rig.native.sleepJs();
    await rig.listen(100);
    rig.native.wakeJs();
    await rig.wake();
    rig.engine.toggle();
    await rig.settle();

    const listened = rig.world.listened.reduce((a, b) => a + b, 0);
    expect(listened, 'Expected about 105 s listened').toBeGreaterThanOrEqual(104);
    expect(listened, 'Expected no more than the 105 s played').toBeLessThanOrEqual(105);
  });
});

describe('a lock-screen command reports the place after it', () => {
  it('a skip is announced after it has been made, with the target place', async () => {
    await rig.start();
    await rig.listen(10); // 460
    const heard: Record<string, unknown>[] = [];
    await rig.native.addListener('remoteCommand', (d) => heard.push(d));

    rig.native.remote('skipForward');
    await rig.settle();

    expect(
      heard,
      'Expected the command with the place it moved to: file B (position 1), 90 s in, book 490'
    ).toMatchObject([{ command: 'skipForward', index: 1, seconds: 90, bookSeconds: 490 }]);
  });

  it('a lock-screen scrub into another file while playing: the engine is there, still playing, and the file is not reloaded', async () => {
    await rig.start();
    await rig.listen(10);

    rig.native.remote('changePlaybackPosition', 1100);
    await rig.settle();
    await rig.listen(2);

    expect(at(), 'Expected 1102 after 2 more seconds').toBe(1102);
    expect(rig.snapshot().chapterIndex, 'Expected chapter Four').toBe(3);
    expect(status(), 'Expected `playing`').toBe('playing');
    expect(rig.native.loads, 'Expected no reload by JavaScript').toHaveLength(1);
  });
});

describe('a sleep limit that falls at the end of a file', () => {
  it('an end-of-chapter timer on the last chapter stops the book at its end without it counting as the end of the book', async () => {
    await rig.start(1290);
    rig.engine.setSleep('chapter'); // chapter Four ends at 1300, the end of file C
    await rig.settle();

    await rig.listen(12);

    expect(status(), 'Expected `paused`').toBe('paused');
    expect(rig.snapshot().sleep, 'Expected the timer cleared').toBeNull();
    expect(at(), 'Expected the book stopped at 1300').toBe(1300);
    expect(rig.snapshot().ended, 'Expected the timer’s stop not to be called the end of the book').toBe(false);
  });

  it('native stopping at the end of file B: the engine is paused there, and Play carries on into file C', async () => {
    await rig.start(995);
    await rig.native.setSleep({ atBookSeconds: 1000 }); // a limit the engine itself did not set
    await rig.listen(8);
    expect(status(), 'Expected `paused` at the end of file B').toBe('paused');
    expect(at(), 'Expected 1000').toBe(1000);

    rig.engine.toggle();
    await rig.settle();
    await rig.listen(3);

    expect(status(), 'Expected `playing`').toBe('playing');
    expect(at(), 'Expected 1003, in file C').toBe(1003);
  });
});
