import test from 'node:test';
import assert from 'node:assert/strict';
import { isSignInPopup, SIGN_IN_POPUP_NAME } from '../../../dev/services/keycloakPopup.js';

// A failed sign-in in the sign-in popup reports back to its page; any other window shows the
// error itself (and may restart the sign-in), even if a script opened it.

const page = (origin) => ({ location: { origin } });
const crossOrigin = { get location() { throw new Error('cross-origin'); } };

test('a window with a popup name is the sign-in popup', () => {
    assert.equal(isSignInPopup({ name: `${SIGN_IN_POPUP_NAME}-k3x9`, opener: null, ...page('https://hub') }), true);
});

test('a window opened by a SlicerHub page is the popup even if its name was cleared (cross-site hop)', () => {
    assert.equal(isSignInPopup({ name: '', opener: page('https://hub'), ...page('https://hub') }), true);
});

test('a SlicerHub tab opened by another site, or not opened by a script, is not', () => {
    assert.equal(isSignInPopup({ name: '', opener: crossOrigin, ...page('https://hub') }), false);
    assert.equal(isSignInPopup({ name: '', opener: page('https://elsewhere'), ...page('https://hub') }), false);
    assert.equal(isSignInPopup({ name: '', opener: null, ...page('https://hub') }), false);
});

// ── Blocked popups and "Continue in this tab" ──────────────────────────────
const {
    openKeycloakPopup, takeInTabResult, dropInTabStep, showSignInPopup, cancelSignInPopup,
} = await import('../../../dev/services/keycloakPopup.js');

/** Stand-in for the browser's window (Node has none) for the length of one test. */
function useWindow(t, win) {
    globalThis.window = win;
    t.after(() => { delete globalThis.window; });
}

/** `openResult`: what window.open returns, or a function of the window name. */
function fakeWindow(openResult) {
    const win = {
        names: [],
        open: (_url, name) => {
            win.names.push(name);
            return typeof openResult === 'function' ? openResult(name) : openResult;
        },
        addEventListener() {},
        removeEventListener() {},
        location: { origin: 'https://hub' },
    };
    return win;
}

/** A popup that records being focused and closed. */
function fakePopup() {
    const popup = { closed: false, focused: 0, focus() { popup.focused += 1; }, close() { popup.closed = true; } };
    return popup;
}

test('each popup gets its own name, so it never loads into an existing window', (t) => {
    const win = fakeWindow(() => fakePopup());
    useWindow(t, win);
    openKeycloakPopup();
    openKeycloakPopup();
    cancelSignInPopup();
    assert.equal(win.names.length, 2);
    assert.ok(win.names.every((n) => n.startsWith(`${SIGN_IN_POPUP_NAME}-`)));
    assert.notEqual(win.names[0], win.names[1]);
});

test('the popup is brought to the front when it opens, and again on request', (t) => {
    const popup = fakePopup();
    useWindow(t, fakeWindow(popup));
    openKeycloakPopup();
    assert.equal(popup.focused, 1);
    showSignInPopup();
    assert.equal(popup.focused, 2);
    cancelSignInPopup();
});

test('cancelling closes the popup and stops waiting', async (t) => {
    const popup = fakePopup();
    useWindow(t, fakeWindow(popup));
    const result = openKeycloakPopup();
    cancelSignInPopup();
    assert.equal(popup.closed, true);
    assert.deepEqual(await result, { ok: false, code: 'popup_closed' });
});

test('opening another popup closes the one before', async (t) => {
    const popups = [];
    useWindow(t, fakeWindow(() => { const p = fakePopup(); popups.push(p); return p; }));
    const first = openKeycloakPopup();
    openKeycloakPopup();
    assert.equal(popups[0].closed, true);
    assert.deepEqual(await first, { ok: false, code: 'popup_closed' });
    cancelSignInPopup();
});

test('a popup the browser refuses is reported as blocked (so the page can offer this tab)', async (t) => {
    useWindow(t, fakeWindow(null));
    assert.deepEqual(await openKeycloakPopup(), { ok: false, code: 'popup_blocked' });
});

/** Ticks in steps: a timeout set while a tick runs only fires on a later tick. */
function advance(t, ms, step = 100) {
    for (let done = 0; done < ms; done += step) t.mock.timers.tick(step);
}

test('a popup a blocker closes straight away is reported as blocked', async (t) => {
    t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 1_000_000 });
    useWindow(t, fakeWindow({ closed: true }));
    const result = openKeycloakPopup();
    advance(t, 1000);
    assert.deepEqual(await result, { ok: false, code: 'popup_blocked' });
});

test('a popup a person closes later is just closed', async (t) => {
    t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 1_000_000 });
    const popup = { closed: false };
    useWindow(t, fakeWindow(popup));
    const result = openKeycloakPopup();
    advance(t, 5000);
    popup.closed = true;
    advance(t, 1000);
    assert.deepEqual(await result, { ok: false, code: 'popup_closed' });
});

function tabWindow(href, pending) {
    const store = new Map(pending ? [['sh-signin-in-tab', pending]] : []);
    const win = {
        location: { href },
        sessionStorage: { getItem: (k) => store.get(k) ?? null, removeItem: (k) => store.delete(k), setItem: (k, v) => store.set(k, v) },
        history: { replaceState: (_s, _t, url) => { win.location.href = `https://hub${url}`; } },
    };
    return win;
}

test('back from a step in this tab: the outcome once, and the marker and ?login_error leave the address', () => {
    const failed = tabWindow('https://hub/?view=settings&signin_step=password&login_error=login_wrong_account', 'password');
    assert.deepEqual(takeInTabResult('password', failed), { ok: false, code: 'login_wrong_account' });
    assert.equal(failed.location.href, 'https://hub/?view=settings');
    assert.equal(takeInTabResult('password', failed), null, 'only once');

    const done = tabWindow('https://hub/?signin_step=procedure', 'procedure');
    assert.deepEqual(takeInTabResult('procedure', done), { ok: true, code: null });
    assert.equal(done.location.href, 'https://hub/');
});

test('Back from the Keycloak page (no marker) reports nothing, and forgets the step', () => {
    const back = tabWindow('https://hub/?view=settings', 'password');
    assert.equal(takeInTabResult('password', back), null);
    back.location.href = 'https://hub/?view=settings&signin_step=password';
    assert.equal(takeInTabResult('password', back), null, 'a later visit with the marker is not a success');
});

test('a link carrying the marker, with no step started in this tab, reports nothing and loses the marker', () => {
    const crafted = tabWindow('https://hub/?view=settings&signin_step=password', null);
    assert.equal(takeInTabResult('password', crafted), null);
    assert.equal(crafted.location.href, 'https://hub/?view=settings');
});

test('a failed step followed by a fresh sign-in is not reported as done', () => {
    const win = tabWindow('https://hub/?view=settings&signin_step=password', 'password');
    dropInTabStep(win); // login-form, on the login_expired that came first
    assert.equal(takeInTabResult('password', win), null);
});

test('an ordinary page load, or a different step, reports nothing', () => {
    assert.equal(takeInTabResult('password', tabWindow('https://hub/?login_error=login_failed', null)), null);
    assert.equal(takeInTabResult('password', tabWindow('https://hub/?signin_step=procedure', 'procedure')), null);
});
