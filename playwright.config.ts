import { defineConfig, devices } from '@playwright/test';

/**
 * Playwright configuration for E2E testing
 * Tests both dev mode and static export mode
 *
 * The port comes from E2E_PORT (default 3000). It is used for the base URL
 * and the web server URL, and passed to the web server as PORT.
 */
const PORT = process.env.E2E_PORT || '3000';
const BASE_URL = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: [['list'], ['html', { open: 'never' }]],

  use: {
    baseURL: BASE_URL,
    trace: 'on-first-retry',
  },

  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],

  // Run web server before starting tests
  webServer: {
    command: process.env.TEST_MODE === 'static'
      ? 'npm run serve:static'
      : 'npm run dev',
    url: BASE_URL,
    env: { PORT },
    // Static mode always starts its own server, so it never tests a dev
    // server (or another app) that is already on the port. If the port is
    // busy, Playwright stops with an error: pick another E2E_PORT.
    reuseExistingServer: !process.env.CI && process.env.TEST_MODE !== 'static',
    timeout: 120 * 1000,
  },
});
