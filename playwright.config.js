import { defineConfig, devices } from '@playwright/test';

/**
 * Playwright end-to-end smoke suite.
 *
 * The suite is fully hermetic: the Supabase URL/key below point at a fake
 * project, and every network call to it is stubbed inside the tests
 * (see e2e/smoke.spec.js), so no .env file or real backend is needed.
 */
const e2ePort = process.env.E2E_PORT || '8090';
// house-preview.spec.js builds and serves dist/ here. The dev server on
// e2ePort stays the rest of the suite. 8091 is only this preview.
const previewPort = '8091';
const previewOrigin = `http://127.0.0.1:${previewPort}`;
const e2eEnv = {
  VITE_SUPABASE_URL: 'https://testproject.supabase.co',
  VITE_SUPABASE_ANON_KEY: 'test-anon-key',
  // A DSN or PostHog key in .env must not bake into this build: the preview
  // suite stubs Supabase and expects no third-party traffic.
  VITE_SENTRY_DSN: '',
  VITE_POSTHOG_KEY: '',
};

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: 'list',
  use: {
    baseURL: `http://127.0.0.1:${e2ePort}`,
    trace: 'off',
    // The app honors this via <MotionConfig reducedMotion="user">, so parallel
    // workers run without the continuous Framer Motion animations — lighter CPU
    // and a smaller animation-timing surface for the auto-waiting assertions.
    // It has to sit in contextOptions: a bare `use.reducedMotion` is not a
    // Playwright Test option and was silently ignored, so for a long time the
    // suite ran with motion on while this comment said otherwise. Specs that
    // need motion opt back in with contextOptions or page.emulateMedia.
    contextOptions: { reducedMotion: 'reduce' },
  },
  projects: [
    {
      name: 'chromium',
      testIgnore: ['**/house-preview.spec.js', '**/load-smoke.spec.js'],
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'desktop',
      testMatch: ['**/house-preview.spec.js', '**/load-smoke.spec.js'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 800 },
        baseURL: previewOrigin,
      },
    },
    {
      name: 'mobile',
      testMatch: ['**/house-preview.spec.js', '**/load-smoke.spec.js'],
      use: {
        ...devices['Pixel 5'],
        viewport: { width: 390, height: 844 },
        baseURL: previewOrigin,
      },
    },
  ],
  webServer: [
    {
      // Port 8090 on IPv4 by default (override with E2E_PORT) — the repo's default dev port (8080) may be in use.
      //
      // E2E_PREVIEW=1 serves a prebuilt dist/ via `vite preview` instead of the
      // dev server, so the suite also exercises the minified production bundle
      // (a prod-only break — chunking, minification, a stale CSP — is otherwise
      // invisible: dev-server e2e never runs the build output). The build must be
      // done first with the VITE_ vars below baked in; `vite preview` reads those
      // baked values, so the env block here only affects the dev-server path.
      command: process.env.E2E_PREVIEW
        ? `npx vite preview --host 127.0.0.1 --port ${e2ePort}`
        : `npx vite --host 127.0.0.1 --port ${e2ePort}`,
      url: `http://127.0.0.1:${e2ePort}`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: e2eEnv,
    },
    {
      // house-preview.spec.js. Production bundle, so the service worker
      // registers and the offline page is the one the shell serves.
      command: `npx vite build && npx vite preview --host 127.0.0.1 --port ${previewPort} --strictPort`,
      url: previewOrigin,
      reuseExistingServer: !process.env.CI,
      timeout: 180_000,
      env: e2eEnv,
    },
  ],
});
