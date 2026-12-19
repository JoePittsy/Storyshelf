// The iPhone app's haptics: loaded with `import()` from main.tsx and only inside the app, so the web's bundle never
// carries the plugin. Respects the system: iOS itself drops these when the user has turned System Haptics off.
import { Haptics, ImpactStyle } from '@capacitor/haptics';
import { setHaptics } from './haptics';

export function installHaptics(): void {
  setHaptics((kind) => {
    if (kind === 'tick') void Haptics.selectionChanged().catch(() => undefined);
    else
      void Haptics.impact({ style: kind === 'thud' ? ImpactStyle.Medium : ImpactStyle.Light }).catch(() => undefined);
  });
}
