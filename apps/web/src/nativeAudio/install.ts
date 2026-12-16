// The iPhone app's start-up: the engine's audio element becomes the native player. Loaded with `import()` from main.tsx
// and only inside the app, so the web's main bundle carries neither this nor @capacitor/core.
import { setAudioFactory } from '../player/audioElement';
import { createNativeAudio } from './nativeElement';
import { NativePlayer } from './plugin';

export function installNativeAudio(): void {
  setAudioFactory(() => createNativeAudio(NativePlayer));
}
