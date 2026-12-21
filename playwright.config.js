const { defineConfig, devices } = require('@playwright/test');
const localBrowser = process.env.SMPLFIX_E2E_CHANNEL ? { channel: process.env.SMPLFIX_E2E_CHANNEL } : {};

module.exports = defineConfig({
  testDir: './e2e',
  timeout: 45_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: process.env.E2E_BASE_URL || 'http://127.0.0.1:10000',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure'
  },
  projects: [
    { name: 'desktop-chromium', use: { ...devices['Desktop Chrome'], ...localBrowser } },
    { name: 'mobile-chromium', use: { ...devices['Pixel 7'], ...localBrowser } }
  ]
});
