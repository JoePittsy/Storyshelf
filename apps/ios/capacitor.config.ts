import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'uk.co.joepitts.storyshelf',
  appName: 'Storyshelf',
  // The web app's production build (pnpm --filter @storyshelf/web build).
  webDir: '../web/dist',
  ios: { packageManager: 'SPM' },
};

export default config;
