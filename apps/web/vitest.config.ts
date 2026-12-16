import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Separate from vite.config.ts so tests do not need ABS_URL.
export default defineConfig({
  plugins: [react()],
  // Fixed build stamps, so a test can name them.
  define: { __APP_VERSION__: JSON.stringify('9.9.9'), __APP_COMMIT__: JSON.stringify('abc1234') },
  resolve: { conditions: ['@joepittsy/source'] },
  // Node-environment tests of pure helpers reach the design system's formatters from source too.
  ssr: { resolve: { conditions: ['@joepittsy/source'] } },
  // jsdom screen tests take a few seconds each when the suite runs in parallel; the 5s default flakes.
  test: {
    environment: 'node',
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    testTimeout: 15_000,
    hookTimeout: 30_000, // a first `import('./engine')` in beforeEach is slow on a cold or busy machine
    setupFiles: ['src/test-setup.ts'],
  },
});
