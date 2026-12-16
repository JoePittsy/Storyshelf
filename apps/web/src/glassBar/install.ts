// The iPhone app's start-up for the native tab bar. Loaded with `import()` from main.tsx and only inside the app. An app
// build or iOS version without the bar rejects `isAvailable`, which counts as "not available": the web UI stays.
import { setGlassBar } from './state';
import { GlassBar } from './plugin';

export async function installGlassBar(): Promise<void> {
  const { available } = await GlassBar.isAvailable().catch(() => ({ available: false }));
  if (available) setGlassBar(GlassBar);
}
