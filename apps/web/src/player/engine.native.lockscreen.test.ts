// @vitest-environment jsdom
// What the lock screen shows and who drives it, on the native player: the engine (player/engine.ts) through
// createNativeAudio (nativeAudio/nativeElement.ts) and a FakeNativePlayer. The book and the fake server are in
// nativeTestKit.ts; the book starts at 450.
//
// REQ-6 (Assumed): the lock screen gets title, author, cover and the listener's own skip distances, including ones
//   changed after the book has loaded.
// REQ-9 (Assumed): nothing in the web view makes sound or claims the lock screen while the native player is in use.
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

const status = () => rig.snapshot().status;
/** Where native is, to the second. */
const native = () => Math.round(rig.native.place().bookSeconds);

describe('REQ-6: the lock screen gets title, author, cover and the listener’s skip distances', () => {
  it('the lock screen shows the book’s title, author and cover, and the listener’s own skip distances', async () => {
    rig.engine.setSkip(15, 45);

    await rig.start();

    expect(rig.native.nowPlaying, 'Expected the book’s title and author on the lock screen').toMatchObject({
      title: 'The Book',
      author: 'An Author',
    });
    expect(
      rig.native.nowPlaying?.coverUrl,
      'Expected the cover as an absolute address on the server (the native player can’t use a relative one)'
    ).toMatch(/^https:\/\/abs\.example\.com\/api\/items\/li_1\/cover/);
    await rig.listen(10); // 460
    rig.native.remote('skipForward');
    expect(native(), 'Expected the lock-screen skip forward to be the listener’s 45 s').toBe(505);
    rig.native.remote('skipBackward');
    expect(native(), 'Expected the lock-screen skip back to be the listener’s 15 s').toBe(490);
  });

  it('skip distances changed after the book has loaded reach the lock screen', async () => {
    await rig.start();
    await rig.listen(10); // 460
    expect(status(), 'precondition: playing').toBe('playing');

    rig.engine.setSkip(10, 60);
    await rig.settle();

    rig.native.remote('skipForward');
    expect(native(), 'Expected the lock-screen skip forward to be the new 60 s').toBe(520);
    rig.native.remote('skipBackward');
    expect(native(), 'Expected the lock-screen skip back to be the new 10 s').toBe(510);
  });
});

describe('REQ-9: the native player alone drives the sound and the lock screen', () => {
  // Positive form: until the book's session has opened, the native player is silent and holds nothing; then it is given
  // the book's own files and nothing else. (The web player unlocks its element with a silent clip inside the tap.)
  it('between Play and the book opening, the native player makes no sound and claims neither the audio session nor the lock screen', async () => {
    rig.engine.prepareAudio(); // the app makes the element at start-up, for AirPlay
    const open = rig.holdOpening();

    void rig.engine.play('li_1');
    await rig.settle();

    expect(rig.native.playing, 'Expected no sound before the book is open').toBe(false);
    expect(rig.native.audioSessionActive, 'Expected the audio session unclaimed before the book is open').toBe(false);
    expect(rig.native.nowPlaying, 'Expected nothing on the lock screen before the book is open').toBeNull();
    expect(rig.native.loads, 'Expected nothing loaded before the book is open (no silent clip)').toHaveLength(0);

    open();
    await rig.settle();

    expect(rig.native.playing, 'Expected sound once the book is open').toBe(true);
    expect(
      rig.native.loads.flatMap((l) => l.urls).every((u) => u.startsWith('https://abs.example.com/s/s1/t/')),
      'Expected the native player to be given only the book’s own files'
    ).toBe(true);
  });

  it('through opening, playing, a chapter change, a pause, a resume, a seek and a speed change, the web view’s own lock-screen controls are left alone', async () => {
    // The lock screen is the native player's: `navigator.mediaSession` must not be given handlers, details, a state or a
    // position, or the two would fight over it. (Not woken by a page event: older engines in this file would answer it.)
    const touched: string[] = [];
    vi.stubGlobal('navigator', {
      ...navigator,
      mediaSession: {
        setActionHandler: () => touched.push('setActionHandler'),
        setPositionState: () => touched.push('setPositionState'),
        set metadata(_: unknown) {
          touched.push('metadata');
        },
        set playbackState(_: unknown) {
          touched.push('playbackState');
        },
      },
    });
    vi.stubGlobal(
      'MediaMetadata',
      class {
        constructor() {
          touched.push('MediaMetadata');
        }
      }
    );

    await rig.start(695);
    await rig.listen(10); // into chapter Three, at 700
    rig.engine.toggle();
    await rig.settle();
    rig.engine.toggle();
    await rig.settle();
    rig.engine.seek(1100);
    rig.engine.setRate(1.5);
    await rig.listen(3);

    expect(status(), 'precondition: the book played through all of that').toBe('playing');
    expect(touched, 'Expected navigator.mediaSession to be left alone').toEqual([]);
  });
});
