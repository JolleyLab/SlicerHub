// Browser smoke tests (e2e/) against a running stack: `npm run test:e2e` in tests/.
// Base URL: E2E_BASE_URL (default http://localhost:8000). Sign-in tests need E2E_USER and
// E2E_PASSWORD, an approved account; without them they're skipped.
import { defineConfig, devices } from '@playwright/test';

const CI = !!process.env.CI;

export default defineConfig({
    testDir: './e2e',
    // SlicerWeb starts Python (Pyodide) and Slicer in the browser: minutes on a CI runner.
    timeout: 6 * 60_000,
    expect: { timeout: 20_000 },
    retries: CI ? 1 : 0,
    workers: 1,
    forbidOnly: CI,
    reporter: CI ? [['list'], ['html', { open: 'never' }]] : 'list',
    use: {
        ...devices['Desktop Chrome'],
        baseURL: process.env.E2E_BASE_URL || 'http://localhost:8000',
        trace: 'retain-on-failure',
        screenshot: 'only-on-failure',
        // No GPU on CI runners: let Chromium render WebGL in software (SwiftShader).
        launchOptions: { args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] },
    },
});
