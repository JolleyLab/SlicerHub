/**
 * A sign-in that comes back after the app's record of it expired ("login_expired") is
 * usually still good at Keycloak: a tab left on Keycloak's page after an idle or
 * procedure-mode sign-out, then used much later. Keycloak restarts its page from the
 * original request, so the app can't finish it. Starting a fresh sign-in once lets
 * Keycloak complete it from the password just entered, instead of showing an error.
 *
 * Only for a full-page sign-in: a popup (re-sign-in, procedure mode, password change)
 * can't be told apart without that record, so it reports back to its page instead.
 */

const RESTARTED_AT_KEY = 'sh-login-restarted-at';
/** A second expired sign-in this soon after a restart is a real failure (e.g. blocked cookies). */
export const RESTART_GUARD_MS = 60 * 1000;

/** Popups never get here: login-form.js reports their failure to the opener first. */
export function shouldRestartSignIn(code, { lastRestartAt = 0, now = Date.now() } = {}) {
    return code === 'login_expired' && !(lastRestartAt && now - lastRestartAt < RESTART_GUARD_MS);
}

export function lastSignInRestart(storage = globalThis.sessionStorage) {
    try {
        return Number(storage?.getItem(RESTARTED_AT_KEY)) || 0;
    } catch {
        return 0;
    }
}

/** Records the restart; false when it can't (no storage), and then no restart happens, so it can't loop. */
export function noteSignInRestart(storage = globalThis.sessionStorage, now = Date.now()) {
    try {
        storage.setItem(RESTARTED_AT_KEY, String(now));
        return Number(storage.getItem(RESTARTED_AT_KEY)) === now;
    } catch {
        return false;
    }
}
