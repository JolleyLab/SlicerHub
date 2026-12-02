import test from 'node:test';
import assert from 'node:assert/strict';
import {
    shouldRestartSignIn, lastSignInRestart, noteSignInRestart, RESTART_GUARD_MS,
} from '../../../dev/utils/loginRestart.js';

// A tab left on Keycloak's sign-in page (after an idle or procedure-mode sign-out) and used
// much later comes back with a sign-in the app no longer knows: start a fresh one, once.

function memoryStorage() {
    const data = new Map();
    return { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)) };
}

test('an expired full-page sign-in is restarted', () => {
    assert.equal(shouldRestartSignIn('login_expired'), true);
});

test('other failures, and no failure, are not restarted', () => {
    for (const code of [null, 'login_failed', 'login_denied', 'login_state_mismatch', 'procedure_mode_ended', 'login_unavailable']) {
        assert.equal(shouldRestartSignIn(code), false, code);
    }
});

test('only once: a second expired sign-in right after a restart shows the error', () => {
    const now = 1_000_000;
    assert.equal(shouldRestartSignIn('login_expired', { lastRestartAt: now - 5_000, now }), false);
    assert.equal(shouldRestartSignIn('login_expired', { lastRestartAt: now - RESTART_GUARD_MS - 1, now }), true);
});

test('the restart is remembered for the tab, and refused when it cannot be remembered', () => {
    const storage = memoryStorage();
    assert.equal(lastSignInRestart(storage), 0);
    assert.equal(noteSignInRestart(storage, 42), true);
    assert.equal(lastSignInRestart(storage), 42);

    const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
    assert.equal(noteSignInRestart(blocked, 42), false, 'no storage: no restart, so no loop');
    assert.equal(lastSignInRestart(blocked), 0);
});
