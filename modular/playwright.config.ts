import { defineConfig } from '@playwright/test';

export default defineConfig({
  timeout: 15_000,
  expect: { timeout: 5_000 },
  // The fake server's request log is shared: one test at a time.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: 'list',
  projects: [
    {
      name: 'browser',
      testDir: './tests/browser',
      use: { baseURL: 'http://127.0.0.1:4517', browserName: 'chromium' },
    },
    {
      // Against this workspace's Countly (countly-up --with-ingestor).
      name: 'e2e',
      testDir: './tests/e2e',
      timeout: 60_000,
      use: { baseURL: 'http://127.0.0.1:4517', browserName: 'chromium' },
    },
  ],
  webServer: {
    command: 'node tests/server.mjs',
    url: 'http://127.0.0.1:4517/tests/pages/index.html',
    reuseExistingServer: false,
  },
});
