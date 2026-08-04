import { defineConfig, devices } from '@playwright/test';

/**
 * Runs against a DEPLOYED instance (no local server spun up). Point it at the
 * live URL — or a preview/staging URL — via BASE_URL.
 */
const baseURL = (process.env.BASE_URL ?? 'https://frontend-hfkugjasma-el.a.run.app').replace(/\/+$/, '');

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  timeout: 30_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
