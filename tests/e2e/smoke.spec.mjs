// Browser smoke tests: sign-in reaches the app, and both SlicerWeb channels start and load a
// volume. They need a running stack (see playwright.config.mjs), not mocks.
import { test, expect } from '@playwright/test';

const USER = process.env.E2E_USER || '';
const PASSWORD = process.env.E2E_PASSWORD || '';

/**
 * Failed requests that are known and harmless. SlicerWeb's latest build requests `xr/log`
 * (WebXR logging), which static hosting doesn't serve: neither nginx here nor GitHub Pages.
 */
const KNOWN_FAILED_REQUESTS = [/\/slicerweb\/[a-z]+\/xr\/log$/];

/**
 * Errors the page throws or logs, and requests that fail; a smoke test fails on any of them.
 * A failed request is recorded by URL (the console's "Failed to load resource" has none).
 */
function collectErrors(page) {
    const errors = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
        if (msg.type() === 'error' && !msg.text().startsWith('Failed to load resource')) {
            errors.push(`console: ${msg.text()}`);
        }
    });
    page.on('response', (res) => {
        if (res.status() >= 400 && !KNOWN_FAILED_REQUESTS.some((re) => re.test(res.url()))) {
            errors.push(`HTTP ${res.status()}: ${res.request().method()} ${res.url()}`);
        }
    });
    return errors;
}

test.describe('sign-in', () => {
    test.skip(!USER || !PASSWORD, 'set E2E_USER and E2E_PASSWORD to an approved account');

    test('signs in through Keycloak and lands in the app', async ({ page, baseURL }) => {
        await page.goto('/api/auth/login/start?returnTo=%2F');

        // Keycloak's sign-in page, served by nginx at /sso/.
        await expect(page).toHaveURL(/\/sso\//);
        await page.locator('#username').fill(USER);
        await page.locator('#password').fill(PASSWORD);
        await page.locator('#kc-login').click();

        await page.waitForURL((url) => url.origin === new URL(baseURL).origin && !url.pathname.startsWith('/sso'));
        // The side menu (the compact menu's copy of these buttons is hidden at desktop width).
        const nav = page.getByRole('navigation', { name: 'Section navigation' });
        await expect(nav.getByRole('button', { name: 'My Cases' })).toBeVisible();
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

        const me = await page.request.get('/api/auth/me');
        expect(me.ok()).toBeTruthy();
        const body = await me.json();
        expect(body.accessPending).toBe(false);
        expect(String(body.user?.email).toLowerCase()).toBe(USER.toLowerCase());
    });
});

/** A 4×4×4 uint8 volume, the smallest file Slicer reads as an image. */
function tinyNrrd() {
    const header = [
        'NRRD0004', 'type: uint8', 'dimension: 3', 'sizes: 4 4 4',
        'space: left-posterior-superior', 'space directions: (1,0,0) (0,1,0) (0,0,1)',
        'space origin: (0,0,0)', 'encoding: raw', '', '',
    ].join('\n');
    return [...Buffer.from(header, 'ascii'), ...Array.from({ length: 64 }, (_, i) => i * 4)];
}

for (const channel of ['stable', 'latest']) {
    test(`SlicerWeb ${channel} starts and loads a volume`, async ({ page }) => {
        const errors = collectErrors(page);

        const res = await page.goto(`/slicerweb/${channel}/`);
        expect(res?.status()).toBe(200);
        // Pyodide needs SharedArrayBuffer, which needs cross-origin isolation (nginx headers).
        expect(res?.headers()['cross-origin-opener-policy']).toBe('same-origin');
        expect(res?.headers()['cross-origin-embedder-policy']).toBe('require-corp');
        expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(true);

        // The same readiness check SlicerHub uses before it hands SlicerWeb a file (cases-page.js).
        await page.waitForFunction(() => window.slicerWeb?.store?.status === 'ready', null, { timeout: 5 * 60_000 });
        await page.waitForTimeout(1000); // 'ready' comes before session restore; let it settle

        const nodeIds = await page.evaluate(async (bytes) => {
            const slicer = window.slicerWeb;
            const written = await slicer.writeFiles([new File([new Uint8Array(bytes)], 'smoke.nrrd')]);
            const paths = Array.isArray(written) ? written : [written];
            return slicer.bridge.callYielding('loadFiles', [paths]);
        }, tinyNrrd());

        expect(Array.isArray(nodeIds) && nodeIds.length > 0, `loadFiles returned ${JSON.stringify(nodeIds)}`).toBe(true);
        expect(errors, errors.join('\n')).toEqual([]);
    });
}
