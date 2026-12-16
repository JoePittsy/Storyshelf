// @vitest-environment jsdom
// The engine (player/engine.ts) on the iPhone app's native player: createNativeAudio (nativeAudio/nativeElement.ts),
// wired in with setAudioFactory (player/audioElement.ts), over a FakeNativePlayer that behaves as the Swift plugin does
// (nativeAudio/fakeNativePlayer.ts). The book and the fake server are in nativeTestKit.ts: three files whose ABS `index`
// is 2, 5 and 9 (list positions 0, 1, 2) and four chapters, starting at 450 (file B, 50 s in).
//
// The tests drive the engine's own exports (play, toggle, seek, skip, setRate...), the fake player (a lock-screen
// command, time passing, the web view sleeping) and document events. They read the engine's state and what the server
// is sent. Only where no such outcome exists (that nothing was reloaded) do they read the fake's call record.
//
// Cases where the web view slept (JavaScript did not run while the phone was locked, and the events were lost) are
// named "the web view slept".
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Rig } from './nativeTestKit';
import type { HandoffNotice } from './engine';

vi.mock('./session', async (orig) =>
  (await import('./nativeTestKit')).sessionModule(await orig<typeof import('./session')>())
);
vi.mock('./handoffServer', async () => (await import('./nativeTestKit')).handoffServerModule());

let rig: Rig;
let notices: HandoffNotice[];

async function fresh(options: Parameters<typeof import('./nativeTestKit').boot>[0] = {}) {
  vi.resetModules();
  rig = await (await import('./nativeTestKit')).boot(options);
  notices = [];
  rig.engine.onHandoffNotice((n) => notices.push(n));
}
beforeEach(() => fresh());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

const TEN_MINUTES = 10 * 60_000;
const ONE_HOUR = 60 * 60_000;
/** The engine's book position, to the second. */
const at = () => Math.round(rig.snapshot().position);
const lastSent = () => rig.world.sent[rig.world.sent.length - 1];
const status = () => rig.snapshot().status;

/** Plays from the server's place (450) until it is playing natively, and checks that it is. */
async function playing(from?: number) {
  await rig.start(from);
  expect(
    status(),
    'precondition: Play opens the book, and the engine reports `playing` once the native player is'
  ).toBe('playing');
}
/** Plays 10 s (460), the listener pauses in the app, and `ms` pass with the phone locked. */
async function pausedFor(ms: number) {
  await playing();
  await rig.listen(10);
  rig.engine.toggle();
  await rig.settle();
  expect(status(), 'precondition: the listener paused').toBe('paused');
  expect(at(), 'precondition: paused at 460').toBe(460);
  rig.pass(ms);
}

const ORDERS = ['act-first'] as const;

// ---- REQ-1, REQ-2 ------------------------------------------------------------------------------------------------

describe('REQ-1: "Play on the lock screen resumes after a 10-minute locked pause"', () => {
  // Given a book paused for 10 minutes with the phone locked, when the native player starts playing because of a
  // lock-screen Play, `engine` (player/engine.ts) shows `playing` at the place it was paused, and JavaScript neither
  // reloads the file nor pauses it. Rewinding is off here so that "the place" is exact; REQ-8 covers the rewind.
  for (const remoteOrder of ORDERS) {
    it(`a native play begun by a lock-screen Play leaves the engine playing at the paused place, with the file not reloaded (${remoteOrder})`, async () => {
      await fresh({ remoteOrder });
      rig.engine.setRewindOnResume(false);
      await pausedFor(TEN_MINUTES);

      rig.native.remote('play');
      await rig.settle();

      expect(status(), 'Expected the engine to show `playing` after a lock-screen Play').toBe('playing');
      expect(at(), 'Expected the engine to stay at the paused place, 460').toBe(460);
      expect(rig.native.playing, 'Expected the sound to be coming out: JavaScript must not have paused it').toBe(true);
      expect(rig.native.loads, 'Expected the file not to be reloaded by JavaScript (one `load`, at Play)').toHaveLength(
        1
      );
      await rig.listen(5);
      expect(at(), 'Expected the place to carry on from 460 once playing').toBe(465);
    });
  }

  it('the web view slept through the lock-screen Play: on its first native event it shows `playing` at the true place', async () => {
    rig.engine.setRewindOnResume(false);
    await pausedFor(TEN_MINUTES);
    rig.native.sleepJs();

    rig.native.remote('play');
    await rig.listen(3); // 463, none of it heard
    rig.native.wakeJs();
    await rig.listen(1); // the first `timeupdate` the web view hears: 464

    expect(status(), 'Expected `playing` once a native `timeupdate` shows the book is playing').toBe('playing');
    expect(at(), 'Expected the engine to show the true place, 464').toBe(464);
    expect(rig.native.loads, 'Expected no reload by JavaScript').toHaveLength(1);
  });

  it('the web view slept and the stream had died meanwhile: native reopens the file, and the engine shows `playing` at the place', async () => {
    rig.engine.setRewindOnResume(false);
    await pausedFor(TEN_MINUTES);
    rig.native.sleepJs();
    rig.native.killStream(); // the `error` is lost with the sleeping web view

    rig.native.remote('play'); // the Swift reopens the file at the place it had
    await rig.listen(1); // 461
    rig.native.wakeJs();
    await rig.listen(1); // 462

    expect(status(), 'Expected `playing` after native reopened the dead file itself').toBe('playing');
    expect(at(), 'Expected the engine at the true place, 462').toBe(462);
    expect(rig.native.loads, 'Expected no reload by JavaScript: native reopened the file').toHaveLength(1);
  });
});

describe('REQ-2: "The same from headphones (togglePlayPause)"', () => {
  for (const remoteOrder of ORDERS) {
    it(`a headphone press on a paused book leaves the engine playing at the paused place, with the file not reloaded (${remoteOrder})`, async () => {
      await fresh({ remoteOrder });
      rig.engine.setRewindOnResume(false);
      await pausedFor(TEN_MINUTES);

      rig.native.remote('togglePlayPause');
      await rig.settle();

      expect(status(), 'Expected `playing` after a headphone press on a paused book').toBe('playing');
      expect(at(), 'Expected the engine to stay at the paused place, 460').toBe(460);
      expect(rig.native.playing, 'Expected the sound to be coming out: JavaScript must not have paused it').toBe(true);
      expect(rig.native.loads, 'Expected no reload by JavaScript').toHaveLength(1);
    });
  }

  it('a headphone press on a playing book leaves the engine paused at the place, sent to the server, with no second pause from JavaScript', async () => {
    await playing();
    await rig.listen(10);

    rig.native.remote('togglePlayPause');
    await rig.settle();

    expect(status(), 'Expected `paused` after a headphone press on a playing book').toBe('paused');
    expect(at(), 'Expected the paused place, 460').toBe(460);
    expect(lastSent(), 'Expected the pause to send the place 460 to the server').toBe(460);
    expect(rig.native.callsOf('pause'), 'Expected JavaScript not to pause what native already paused').toHaveLength(0);
  });
});

// ---- REQ-3 -------------------------------------------------------------------------------------------------------

describe('REQ-3: "A book split across files carries on into the next file"', () => {
  // The native player moves to the next file by itself. `engine` keeps the book position, chapter and the place it
  // sends right. Native's `index` is the position in the file list; ABS's track `index` here is 2, 5 and 9.

  it('Play gives the native player the files in order, as addresses of this session, and starts it at its list position', async () => {
    await playing();
    const load = rig.native.loads[0];
    expect(load.urls, 'Expected one address per file, in list order (ABS indexes 2, 5, 9)').toEqual(
      [2, 5, 9].map((i) => `https://abs.example.com/s/s1/t/${i}`)
    );
    expect(load.durations, 'Expected each file’s length, in list order').toEqual([400, 600, 300]);
    expect(load.startAt, 'Expected the start 450 as file B (list position 1), 50 s in, not ABS index 5').toEqual({
      index: 1,
      seconds: 50,
    });
  });

  for (const [from, what] of [
    [395, 'first file into the second'],
    [995, 'second file into the third'],
  ] as const) {
    it(`native moving on from the ${what} on its own: the engine's place carries on without a jump, and the sent place is right`, async () => {
      await playing(from);
      for (let s = 1; s <= 10; s++) {
        await rig.listen(1);
        expect(
          Math.abs(rig.snapshot().position - (from + s)),
          `Expected the position near ${from + s} ${s} s after ${from}, crossing the file boundary (a jump means JavaScript restarted a file)`
        ).toBeLessThanOrEqual(1);
      }
      expect(status(), 'Expected the engine still `playing` after the file change').toBe('playing');

      rig.engine.toggle(); // a pause sends the place
      await rig.settle();
      expect(
        Math.abs(lastSent() - (from + 10)),
        `Expected the place sent to the server near ${from + 10}`
      ).toBeLessThanOrEqual(1);
      expect(rig.native.loads, 'Expected no reload by JavaScript at the file change').toHaveLength(1);
    });
  }

  it('the web view slept while native moved on one file: on waking, the position, chapter and sent place are those of the second file', async () => {
    await playing(395);
    rig.native.sleepJs();
    await rig.listen(15); // 410, in file B
    rig.native.wakeJs();
    await rig.listen(1); // 411

    expect(at(), 'Expected the position 411, not the 11 s into file B that native reports').toBe(411);
    expect(rig.snapshot().chapterIndex, 'Expected chapter Two (index 1), which holds 411').toBe(1);
    rig.engine.toggle();
    await rig.settle();
    expect(lastSent(), 'Expected the place sent after waking to be 411').toBe(411);
  });

  it('the web view slept while native moved on two files: on waking, the position, chapter and sent place are those of the third file', async () => {
    await playing(395);
    rig.native.sleepJs();
    await rig.listen(5 + 600 + 20); // through the rest of A and all of B: 20 s into C, book 1020
    rig.native.wakeJs();
    await rig.listen(1); // 1021

    expect(at(), 'Expected the position 1021 (file C is list position 2, ABS index 9)').toBe(1021);
    expect(rig.snapshot().chapterIndex, 'Expected chapter Three (index 2), which holds 1021').toBe(2);
    expect(status(), 'Expected the engine `playing`').toBe('playing');
    rig.engine.toggle();
    await rig.settle();
    expect(lastSent(), 'Expected the place sent after waking to be 1021').toBe(1021);
  });
});

// ---- REQ-4 -------------------------------------------------------------------------------------------------------

describe('REQ-4: place saving, and catching up on waking', () => {
  // "The place is sent to the server about every 30 s or better while native events arrive. If none arrived for a
  // while (JavaScript slept), then on waking the engine reads getState, shows the true place and sends it, without
  // counting more listened time than really played where that can be known. Waking must not send the old place first.
  // If another device wrote a newer place meanwhile, the existing hand-off rules still apply."
  const total = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

  it('while native events arrive, the place is sent at least every 30 s', async () => {
    await playing();
    await rig.listen(65);
    expect(rig.world.sent.length, 'Expected at least two syncs in 65 s of playing').toBeGreaterThanOrEqual(2);
    expect(
      515 - lastSent(),
      'Expected the last place sent to be within 30 s of where the book is (515)'
    ).toBeLessThanOrEqual(30);
  });

  it('the web view slept while playing: its first native event shows the true place, and the old place is never sent after waking', async () => {
    await playing();
    await rig.listen(5); // 455
    rig.native.sleepJs();
    await rig.listen(120); // 575, none of it heard
    const before = rig.world.sent.length;
    rig.native.wakeJs();
    await rig.listen(1); // 576

    expect(at(), 'Expected the true place, 576').toBe(576);
    rig.engine.toggle();
    await rig.settle();
    const after = rig.world.sent.slice(before);
    expect(after.length, 'Expected waking and pausing to send the place').toBeGreaterThan(0);
    expect(
      Math.min(...after),
      'Expected nothing sent after waking to be older than the true place (575)'
    ).toBeGreaterThanOrEqual(575);
    expect(lastSent(), 'Expected the last place sent to be the true one, 576').toBe(576);
    expect(total(rig.world.listened), 'Expected no more listened time than played (126 s)').toBeLessThanOrEqual(126);
  });

  it('the web view slept while playing and woke with no native event yet: it reads the native state, shows the true place and sends it', async () => {
    await playing();
    await rig.listen(5); // 455
    rig.native.sleepJs();
    await rig.listen(120); // 575
    const before = rig.world.sent.length;
    rig.native.wakeJs();
    await rig.wake(); // the page comes to the front: no `timeupdate` has been heard

    expect(at(), 'Expected the true place, 575, from `getState`, before any native event').toBe(575);
    expect(status(), 'Expected `playing`: native is playing').toBe('playing');
    rig.engine.toggle();
    await rig.settle();
    const after = rig.world.sent.slice(before);
    expect(
      Math.min(...after),
      'Expected nothing sent after waking to be older than the true place (575)'
    ).toBeGreaterThanOrEqual(575);
    expect(total(rig.world.listened), 'Expected no more listened time than played (125 s)').toBeLessThanOrEqual(125);
  });

  it('the web view slept through a pause and ten minutes: on waking it shows `paused` at the place and counts none of the ten minutes as listened', async () => {
    await playing();
    await rig.listen(30); // 480
    rig.native.sleepJs();
    rig.native.remote('pause');
    rig.pass(TEN_MINUTES);
    rig.native.wakeJs();
    await rig.wake();

    expect(status(), 'Expected `paused`: native paused while the web view slept').toBe('paused');
    expect(at(), 'Expected the place the book was paused at, 480').toBe(480);
    expect(total(rig.world.listened), 'Expected no more listened time than the 30 s played').toBeLessThanOrEqual(30);
  });

  it('the web view slept through a pause, and another device wrote a newer place meanwhile: waking offers it and sends nothing', async () => {
    await playing();
    await rig.listen(30); // 480
    const sentBefore = [...rig.world.sent];
    rig.native.sleepJs();
    rig.native.remote('pause');
    rig.pass(ONE_HOUR);
    rig.elsewhere(900);
    rig.native.wakeJs();
    await rig.wake();

    expect(rig.snapshot().handoff, 'Expected the other device’s place 900 to be offered').toMatchObject({
      position: 900,
    });
    expect(rig.world.sent, 'Expected this player’s old place not to be sent over the newer one').toEqual(sentBefore);
    expect(Math.round(rig.world.server?.currentTime ?? 0), 'Expected the server to keep 900').toBe(900);
  });

  it('the web view slept through a lock-screen Play, and another device wrote a newer place: the old place is not sent first', async () => {
    await pausedFor(2 * ONE_HOUR); // paused at 460, and the pause was sent
    const before = rig.world.sent.length;
    rig.native.sleepJs();
    rig.native.remote('play');
    await rig.listen(5);
    rig.elsewhere(900);
    rig.native.wakeJs();
    await rig.wake();
    await rig.listen(12);

    const after = rig.world.sent.slice(before);
    expect(after.length, 'Expected the engine to send something once playing again').toBeGreaterThan(0);
    expect(
      Math.min(...after),
      'Expected nothing older than the other device’s place (900) after waking'
    ).toBeGreaterThanOrEqual(899);
    expect(
      rig.world.server?.currentTime,
      'Expected the server to hold the newer place or later'
    ).toBeGreaterThanOrEqual(899);
  });
});

// ---- REQ-8 -------------------------------------------------------------------------------------------------------

describe('REQ-8: existing behaviour survives on the native player', () => {
  it('two quick skips forward, made before native has answered the first, move the place twice', async () => {
    await playing();
    await rig.listen(10); // 460

    rig.engine.skip(1);
    rig.engine.skip(1); // no await between: the engine must not read a place the first has not yet moved
    await rig.settle();

    expect(at(), 'Expected 460 + 30 + 30 = 520 in the engine').toBe(520);
    expect(Math.round(rig.native.place().bookSeconds), 'Expected native to be at 520 too').toBe(520);
  });

  it('two quick skips back while paused move the place twice, and the server is sent the final place', async () => {
    await playing();
    await rig.listen(30); // 480
    rig.engine.toggle();
    await rig.settle();

    rig.engine.skip(-1);
    rig.engine.skip(-1);
    await rig.settle();

    expect(at(), 'Expected 480 - 30 - 30 = 420 in the engine').toBe(420);
    expect(Math.round(rig.native.place().bookSeconds), 'Expected native at 420 too').toBe(420);
    expect(lastSent(), 'Expected the final place 420 to be sent').toBe(420);
    expect(rig.native.playing, 'Expected skipping while paused not to start the sound').toBe(false);
  });

  it('a seek into another file while playing carries on playing there, and the engine shows that place', async () => {
    await playing();
    await rig.listen(10);

    rig.engine.seek(1100); // file C (list position 2, ABS index 9), 100 s in
    await rig.settle();

    expect(status(), 'Expected `playing` after a seek into another file while playing').toBe('playing');
    expect(at(), 'Expected the engine at 1100').toBe(1100);
    expect(rig.native.place(), 'Expected native in list position 2 (ABS index 9), 100 s in').toMatchObject({
      index: 2,
      seconds: 100,
    });
    expect(rig.native.playing, 'Expected the sound to carry on').toBe(true);
    await rig.listen(5);
    expect(rig.snapshot().chapterIndex, 'Expected chapter Four (index 3), which holds 1105').toBe(3);
  });

  it('a seek into another file while paused stays paused there, and the new place is sent', async () => {
    await playing();
    await rig.listen(10);
    rig.engine.toggle();
    await rig.settle();

    rig.engine.seek(1100);
    await rig.settle();

    expect(status(), 'Expected the book to stay `paused`').toBe('paused');
    expect(at(), 'Expected the engine at 1100').toBe(1100);
    expect(rig.native.place(), 'Expected native in list position 2, 100 s in').toMatchObject({
      index: 2,
      seconds: 100,
    });
    expect(rig.native.playing, 'Expected no sound').toBe(false);
    expect(lastSent(), 'Expected the new place 1100 to be sent').toBe(1100);
  });

  it('a speed chosen while playing applies to the native player and survives the move to the next file', async () => {
    await playing(395);
    rig.engine.setRate(2);
    await rig.settle();
    expect(rig.native.rate, 'Expected native to play at 2x').toBe(2);

    await rig.listen(10); // 395 + 20 = 415, past the end of file A
    expect(at(), 'Expected 415 after 10 s at 2x across the file boundary').toBe(415);
    expect(rig.native.rate, 'Expected the speed to survive the file change').toBe(2);
  });

  it('a speed chosen while playing survives a seek into another file', async () => {
    await playing();
    rig.engine.setRate(1.5);
    rig.engine.seek(1100);
    await rig.settle();

    await rig.listen(10);
    expect(at(), 'Expected 1100 + 15 after 10 s at 1.5x in the other file').toBe(1115);
    expect(rig.native.rate, 'Expected 1.5x to survive the seek').toBe(1.5);
  });

  it('a book’s default speed is the speed the native player starts at', async () => {
    rig.engine.setDefaultRate(1.3); // speeds come in tenths: the player rounds 1.25 to 1.3
    await playing();
    expect(rig.native.rate, 'Expected native to start at the default speed 1.3').toBe(1.3);
  });

  it('after a 10-minute pause, in-app Play rewinds 15 s once: the engine, native and the server agree on 445', async () => {
    await pausedFor(TEN_MINUTES);

    rig.engine.toggle();
    await rig.settle();

    expect(at(), 'Expected 460 - 15 = 445, rewound once').toBe(445);
    expect(Math.round(rig.native.place().bookSeconds), 'Expected native at 445').toBe(445);
    expect(status(), 'Expected `playing`').toBe('playing');
    await rig.listen(5);
    expect(at(), 'Expected 450 after 5 s: no second rewind').toBe(450);
  });

  for (const remoteOrder of ORDERS) {
    it(`after a 10-minute pause, lock-screen Play rewinds 15 s once, with the web view awake (${remoteOrder})`, async () => {
      await fresh({ remoteOrder });
      await pausedFor(TEN_MINUTES);

      rig.native.remote('play');
      await rig.settle();

      expect(at(), 'Expected 460 - 15 = 445, rewound once').toBe(445);
      expect(Math.round(rig.native.place().bookSeconds), 'Expected native at 445').toBe(445);
      expect(status(), 'Expected `playing`').toBe('playing');
      await rig.listen(5);
      expect(at(), 'Expected 450 after 5 s: no second rewind').toBe(450);
    });
  }

  it('a lock-screen skip while paused is the listener choosing a place: it is sent, and a newer place elsewhere is not offered over it', async () => {
    await pausedFor(ONE_HOUR);
    rig.elsewhere(900);

    rig.native.remote('skipForward');
    await rig.settle();

    expect(at(), 'Expected the engine at 460 + 30 = 490').toBe(490);
    expect(lastSent(), 'Expected 490 to be sent without first asking whether another device is ahead').toBe(490);
    expect(rig.snapshot().handoff, 'Expected no offer of the other device’s place').toBeNull();
    expect(Math.round(rig.world.server?.currentTime ?? 0), 'Expected the server to hold 490').toBe(490);
  });

  it('a lock-screen scrub into another file while paused is the listener choosing a place: it is sent', async () => {
    await pausedFor(ONE_HOUR);
    rig.elsewhere(900);

    rig.native.remote('changePlaybackPosition', 1100);
    await rig.settle();

    expect(at(), 'Expected the engine at 1100').toBe(1100);
    expect(lastSent(), 'Expected 1100 to be sent').toBe(1100);
    expect(rig.snapshot().handoff, 'Expected no offer of the other device’s place').toBeNull();
  });

  it('a lock-screen Play after a long pause checks for a newer place from another device, and takes it instead of sending this one', async () => {
    await pausedFor(2 * ONE_HOUR);
    rig.elsewhere(900);
    const before = rig.world.sent.length;

    rig.native.remote('play');
    await rig.settle(120);
    await rig.listen(12);

    expect(at(), 'Expected the engine on the other device’s place (900) plus 12 s').toBeGreaterThanOrEqual(900);
    expect(notices, 'Expected the player to say it took the other device’s place').toEqual([
      expect.objectContaining({ kind: 'adopted', itemId: 'li_1', to: 900 }),
    ]);
    const after = rig.world.sent.slice(before);
    expect(after.length, 'Expected a sync once playing').toBeGreaterThan(0);
    expect(Math.min(...after), 'Expected only places from 900 on to be sent').toBeGreaterThanOrEqual(900);
  });
});

// ---- REQ-10 ------------------------------------------------------------------------------------------------------

describe('REQ-10: "If the server loses the playback session (the native player reports error), the engine re-opens it and carries on from the same place"', () => {
  it('while playing: the book is loaded again from the new session’s addresses, at the same place, and plays', async () => {
    await playing();
    await rig.listen(10); // 460

    rig.loseSession('s1');
    await rig.settle(120);

    expect(status(), 'Expected the engine to carry on playing after re-opening the session').toBe('playing');
    expect(rig.native.loadedUrls(), 'Expected native to be loaded with the re-opened session’s addresses').toEqual(
      [2, 5, 9].map((i) => `https://abs.example.com/s/s1b/t/${i}`)
    );
    expect(Math.round(rig.native.place().bookSeconds), 'Expected native at the same place, 460').toBe(460);
    expect(rig.native.playing, 'Expected sound').toBe(true);
    expect(at(), 'Expected the engine at 460').toBe(460);
  });

  it('while paused, the web view awake: Play plays from the same place on the re-opened session', async () => {
    await pausedFor(TEN_MINUTES);
    rig.loseSession('s1'); // the `error` reaches the web view
    await rig.settle(120);

    rig.engine.toggle();
    await rig.settle(120);

    expect(status(), 'Expected `playing`').toBe('playing');
    expect(rig.native.loadedUrls()?.[1], 'Expected native to be loaded with the re-opened session’s addresses').toBe(
      'https://abs.example.com/s/s1b/t/5'
    );
    expect(at(), 'Expected 460 - 15 = 445 (the rewind, once)').toBe(445);
    expect(rig.native.playing, 'Expected sound').toBe(true);
  });

  it('the web view slept while the server lost the session: Play on waking re-opens it and plays from the same place', async () => {
    await pausedFor(TEN_MINUTES);
    rig.native.sleepJs();
    rig.loseSession('s1'); // the `error` is lost
    rig.native.wakeJs();

    rig.engine.toggle();
    await rig.settle(200);

    expect(status(), 'Expected `playing`').toBe('playing');
    expect(rig.native.loadedUrls()?.[1], 'Expected native to be loaded with the re-opened session’s addresses').toBe(
      'https://abs.example.com/s/s1b/t/5'
    );
    expect(at(), 'Expected 445 (460 less the 15 s rewind)').toBe(445);
    expect(rig.native.playing, 'Expected sound').toBe(true);
  });
});
