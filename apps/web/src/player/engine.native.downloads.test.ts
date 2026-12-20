// @vitest-environment jsdom
// REQ-11 (Assumed): "A downloaded book streams natively when the server can be reached. Offline it plays through a web
// audio element, because the native player can't open `blob:` addresses." The engine (player/engine.ts) with a native
// player set (nativeTestKit.ts) and a downloaded book (player/localAudio.ts, mocked as in engine.local.test.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Rig } from './nativeTestKit';

vi.mock('./session', async (orig) =>
  (await import('./nativeTestKit')).sessionModule(await orig<typeof import('./session')>())
);
vi.mock('./handoffServer', async () => (await import('./nativeTestKit')).handoffServerModule());
vi.mock('./localAudio', () => ({
  onDevice: vi.fn(() => true),
  localBook: vi.fn(),
  coverOnDevice: () => 'blob:cover',
  onDownloadsChanged: () => () => undefined,
}));
vi.mock('../api/auth', async (orig) => ({
  ...(await orig<typeof import('../api/auth')>()),
  absFetch: vi.fn(),
  hasAccessToken: () => true,
}));

let rig: Rig;
let kit: typeof import('./nativeTestKit');
let connectivity: typeof import('../api/connectivity') | undefined;

/** The downloaded files of the same book: the same three files, kept on the device as object URLs. */
async function downloaded() {
  const files = [
    { index: 2, startOffset: 0, duration: 400, url: 'blob:a' },
    { index: 5, startOffset: 400, duration: 600, url: 'blob:b' },
    { index: 9, startOffset: 1000, duration: 300, url: 'blob:c' },
  ];
  const localAudio = await import('./localAudio');
  vi.mocked(localAudio.localBook).mockResolvedValue({
    item: {
      itemId: 'li_1',
      libraryId: 'lib',
      title: 'Saved Title',
      author: 'Saved Author',
      duration: 1300,
      chapters: kit.chapters,
      tracks: files.map((f) => ({
        index: f.index,
        ino: String(f.index),
        filename: `${f.index}.mp3`,
        mimeType: 'audio/mpeg',
        size: 1,
        startOffset: f.startOffset,
        duration: f.duration,
      })),
      updatedAt: 0,
    },
    urls: new Map(files.map((f) => [f.index, f.url])),
    cover: 'blob:cover',
  });
}

beforeEach(async () => {
  vi.resetModules();
  kit = await import('./nativeTestKit');
  rig = await kit.boot();
  connectivity = await import('../api/connectivity');
  await downloaded();
});
afterEach(() => {
  connectivity?.resetConnectivityForTests();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('REQ-11: a downloaded book', () => {
  it('online, it streams natively: the native player is given the server’s addresses for every file, never the device’s', async () => {
    await rig.start();

    expect(rig.native.loadedUrls(), 'Expected the server’s addresses, in list order, not `blob:` ones').toEqual(
      [2, 5, 9].map((i) => `https://abs.example.com/s/s1/t/${i}`)
    );
    expect(rig.snapshot().status, 'Expected the engine playing through the native player').toBe('playing');
    expect(rig.native.playing, 'Expected sound from the native player').toBe(true);
  });

  it('online, it opens a direct session, not a chunked one: the device’s copy can take over file for file', async () => {
    await rig.start();
    const api = await import('./session');
    expect(vi.mocked(api.openSession).mock.calls.at(-1)?.[2], 'Expected chunked false').toBe(false);
  });

  it('offline, it plays through a web audio element from the device’s files, and the native player is not used', async () => {
    connectivity?.markUnreachable();
    rig.engine.setProgressLookup(() => ({ currentTime: 450, lastUpdate: rig.world.now - 1000 }));

    await rig.start();
    const web = kit.FakeWebAudio.last;

    expect(web?.src, 'Expected a web audio element pointed at the device’s copy of file B (ABS index 5)').toBe(
      'blob:b'
    );
    web?.fire('loadstart');
    web?.fire('loadedmetadata');
    if (web) web.paused = false;
    web?.fire('playing');
    expect(rig.snapshot().status, 'Expected the engine playing through the web element').toBe('playing');
    expect(
      Math.round(rig.snapshot().position),
      'Expected the place 450, found by the web element at 50 s into file B'
    ).toBe(450);
    expect(rig.native.loads, 'Expected the native player never to be asked to open a `blob:` address').toHaveLength(0);
  });

  it('the connection goes while it is paused: Play carries on from the device’s copy at the same place', async () => {
    await rig.start();
    await rig.listen(10); // 460
    rig.engine.toggle();
    await rig.settle();
    connectivity?.markUnreachable();

    rig.engine.toggle();
    await rig.settle();

    const web = kit.FakeWebAudio.last;
    expect(web?.src, 'Expected the device’s copy of file B').toBe('blob:b');
    web?.fire('loadstart');
    web?.fire('loadedmetadata');
    expect(Math.round(web?.currentTime ?? 0), 'Expected 60 s into file B').toBe(60);
    expect(rig.native.playing, 'Expected the native player silent').toBe(false);
  });

  it('the connection goes while it plays: the native player’s failure moves it to the device’s copy', async () => {
    await rig.start();
    await rig.listen(10);
    connectivity?.markUnreachable();

    rig.native.killStream();
    await rig.settle();

    expect(kit.FakeWebAudio.last?.src, 'Expected the device’s copy of file B').toBe('blob:b');
    expect(rig.snapshot().status, 'Expected no error shown').not.toBe('error');
  });

  it('offline and paused, a move in the web element is not taken for playing', async () => {
    connectivity?.markUnreachable();
    rig.engine.setProgressLookup(() => ({ currentTime: 450, lastUpdate: rig.world.now - 1000 }));
    await rig.start();
    const web = kit.FakeWebAudio.last;
    for (const ev of ['loadstart', 'loadedmetadata', 'playing']) web?.fire(ev);
    if (web) web.paused = true;
    web?.fire('pause');

    web?.fire('timeupdate'); // what a browser sends after a seek while paused

    expect(rig.snapshot().status, 'Expected still `paused`').toBe('paused');
  });
});
