// @vitest-environment jsdom
// REQ-7 (Assumed): "The web app is unchanged: with no factory set, the engine uses `new Audio()`". The seam is
// player/audioElement.ts: `makeAudio()` gives the engine its element, `new Audio()` unless `setAudioFactory` says
// otherwise (the iPhone app does, with the native player).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class FakeAudio {}
let kit: typeof import('./nativeTestKit');
let seam: typeof import('./audioElement');

beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal('Audio', FakeAudio);
  kit = await import('./nativeTestKit');
  seam = await kit.loadAudioElement();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('REQ-7: the audio element seam (player/audioElement.ts)', () => {
  it('with no factory set, makeAudio() gives a new `Audio()` each time', async () => {
    const { makeAudio } = seam;

    const first = makeAudio();
    const second = makeAudio();

    expect(first, 'Expected makeAudio() to build the browser’s own `Audio` by default').toBeInstanceOf(FakeAudio);
    expect(second, 'Expected a new element for each call').not.toBe(first);
  });

  it('setAudioFactory makes makeAudio() give what the factory makes, one call to the factory each time', async () => {
    const { makeAudio, setAudioFactory } = seam;
    const make = vi.fn(() => new kit.FakeWebAudio());
    setAudioFactory(make);

    const first = makeAudio();
    const second = makeAudio();

    expect(first, 'Expected the factory’s element').toBeInstanceOf(kit.FakeWebAudio);
    expect(second, 'Expected a call to the factory for each makeAudio()').not.toBe(first);
    expect(make, 'Expected the factory called once for each makeAudio()').toHaveBeenCalledTimes(2);
  });

  it('the engine takes its audio element from makeAudio(), not from `new Audio()`', async () => {
    const { setAudioFactory } = seam;
    const { FakeWebAudio } = kit;
    const engine = await import('./engine');
    FakeWebAudio.last = null;
    setAudioFactory(() => new FakeWebAudio());

    engine.prepareAudio();

    expect(FakeWebAudio.last, 'Expected the engine to build its element through the factory').toBeInstanceOf(
      FakeWebAudio
    );
  });
});
