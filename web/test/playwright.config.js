// Checks for the travel web app. Run through ./verify.sh (it also runs the static checks first).
// Projects: phone (390x844, touch) dark and desktop (1280x800) light by default; FULL=1 adds the other two.
const { defineConfig, devices } = require('@playwright/test');
const PORT = process.env.PORT || 8873;
const phone = { ...devices['iPhone 13'], browserName: 'chromium', /* iPhone size and touch, Chromium engine */ viewport: { width: 390, height: 844 }, locale: 'de-CH' };
const desk = { viewport: { width: 1280, height: 800 }, locale: 'de-CH' };
const projects = [
  { name: 'phone-dark', use: { ...phone, colorScheme: 'dark' } },
  { name: 'desktop-light', use: { ...desk, colorScheme: 'light' } },
];
if (process.env.FULL) projects.push({ name: 'phone-light', use: { ...phone, colorScheme: 'light' } }, { name: 'desktop-dark', use: { ...desk, colorScheme: 'dark' } });
module.exports = defineConfig({
  testDir: 'specs',
  outputDir: 'test-results/out',
  timeout: 90000,
  workers: 2,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  expect: { toHaveScreenshot: { maxDiffPixelRatio: 0.01, animations: 'disabled' } },
  snapshotPathTemplate: '{testDir}/__screens__/{projectName}/{arg}{ext}',
  use: {
    baseURL: `http://127.0.0.1:${PORT}/`,
    /* full Chromium in headless mode (no separate headless-shell download); PW_CHROMIUM = path of a Chromium already on the machine */
    ...(process.env.PW_CHROMIUM ? {} : { channel: 'chromium' }),
    launchOptions: { args: ['--use-mock-keychain', '--password-store=basic'], ...(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {}) },
    screenshot: 'only-on-failure', trace: 'retain-on-failure',
  },
  projects,
  webServer: { command: 'sh serve.sh', url: `http://127.0.0.1:${PORT}/`, reuseExistingServer: false, timeout: 600000, env: { PORT: String(PORT) } },
});
