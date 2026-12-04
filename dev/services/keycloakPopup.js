/**
 * Keycloak's sign-in page in a popup window, so the page underneath (and any unsaved
 * work) stays put. Used for re-sign-in, starting procedure mode and changing the
 * password. The backend's popup callback posts { type: 'slicerhub:signed-in', ok, code }
 * to this window and closes itself.
 *
 * Must be called from a click handler, so popup blockers allow it. When the browser blocks it
 * anyway (strict settings, blocker extensions, managed hospital browsers), callers offer
 * continueInThisTab(): the same step as a full-page sign-in that returns to the same page.
 */

const MESSAGE_TYPE = 'slicerhub:signed-in';
/**
 * Start of the sign-in popup's window name. Each popup gets its own name (this plus a random
 * part): window.open with a name already in use loads into that window instead, which could be
 * an earlier popup the browser kept as a tab.
 */
export const SIGN_IN_POPUP_NAME = 'slicerhub-signin';

/**
 * True in the sign-in popup: the window has a popup name, or was opened by a SlicerHub page
 * (same origin; some browsers clear a window's name after a cross-site hop, e.g. a hospital
 * sign-in). Not for a SlicerHub tab opened by another site, which keeps its own page.
 * Nothing else in the app opens a same-origin window with window.open (target="_blank" links
 * have no opener); one that did would close itself on a failed sign-in, so check this first.
 */
export function isSignInPopup(win = window) {
    if (String(win.name || '').startsWith(SIGN_IN_POPUP_NAME)) return true;
    try {
        return Boolean(win.opener) && win.opener.location.origin === win.location.origin;
    } catch {
        return false; // opener on another origin
    }
}

/** Closed this soon after opening without an answer: a blocker shut it, not a person. */
const QUICK_CLOSE_MS = 1500;

/** The popup being waited for: { popup, finish }, or null. */
let current = null;

/** Bring the sign-in popup to the front: it can open behind other windows. */
export function showSignInPopup() {
    try { current?.popup.focus(); } catch { /* already gone: the closed check answers */ }
}

/** Stop waiting: close the popup; openKeycloakPopup resolves as closed. */
export function cancelSignInPopup() {
    if (!current) return;
    try { current.popup.close(); } catch { /* already gone */ }
    current.finish({ ok: false, code: 'popup_closed' });
}

/**
 * @param {Record<string,string>} params extra query for /api/auth/login/start
 *   (e.g. { action: 'password' } or { procedure: '8', ack: '1' })
 * @returns {Promise<{ ok: boolean, code: string|null }>} resolves when the popup answers or
 *   is closed (code 'popup_closed'), or straight away when it's blocked (code 'popup_blocked').
 *   Opening another popup closes the one before (it resolves as closed).
 */
export function openKeycloakPopup(params = {}) {
    cancelSignInPopup();
    const query = new URLSearchParams({ popup: '1', returnTo: '/', ...params });
    const name = `${SIGN_IN_POPUP_NAME}-${Math.random().toString(36).slice(2, 10)}`;
    const openedAt = Date.now();
    const popup = window.open(`/api/auth/login/start?${query}`, name, 'popup,width=480,height=720');
    if (!popup) return Promise.resolve({ ok: false, code: 'popup_blocked' });

    return new Promise((resolve) => {
        let settled = false;
        const finish = (result) => {
            if (settled) return;
            settled = true;
            if (current?.popup === popup) current = null;
            window.removeEventListener('message', onMessage);
            clearInterval(closedPoll);
            resolve(result);
        };
        current = { popup, finish };
        showSignInPopup();
        const onMessage = (event) => {
            if (event.origin !== window.location.origin || event.data?.type !== MESSAGE_TYPE) return;
            finish({ ok: event.data.ok === true, code: event.data.code || null });
        };
        window.addEventListener('message', onMessage);
        // Closed without finishing: the person closed it, or a blocker did straight away.
        const closedPoll = setInterval(() => {
            if (!popup.closed) return;
            const code = Date.now() - openedAt < QUICK_CLOSE_MS ? 'popup_blocked' : 'popup_closed';
            // Give a just-posted message a moment to arrive before calling it closed.
            setTimeout(() => finish({ ok: false, code }), 300);
        }, 500);
    });
}

const IN_TAB_KEY = 'sh-signin-in-tab';
/** On the return address only, so pressing Back from Keycloak's page (no step done) reports nothing. */
const IN_TAB_PARAM = 'signin_step';

/**
 * The popup's step as a full-page sign-in that comes back to this page. `kind` ('password',
 * 'procedure') marks what to report when the page loads again (takeInTabResult); a re-sign-in
 * needs no report, since the page comes back signed in.
 */
export function continueInThisTab(params = {}, kind = null) {
    const back = new URL(window.location.href);
    try {
        if (kind) {
            sessionStorage.setItem(IN_TAB_KEY, kind);
            back.searchParams.set(IN_TAB_PARAM, kind);
        }
    } catch {
        // no storage: the step still happens, only its result isn't announced
    }
    const returnTo = `${back.pathname}${back.search}`;
    window.location.assign(`/api/auth/login/start?${new URLSearchParams({ ...params, returnTo })}`);
}

/**
 * Forget a step continued in this tab: its sign-in failed and a fresh sign-in follows, which
 * would otherwise come back looking like the step succeeded.
 */
export function dropInTabStep(win = window) {
    try {
        win.sessionStorage.removeItem(IN_TAB_KEY);
    } catch {
        // no storage: nothing was recorded
    }
}

/**
 * After continueInThisTab(kind): the outcome ({ ok, code }) once, or null if this page load
 * isn't the return from one. It counts only with both this tab's record and the marker on the
 * address (Back from Keycloak's page, or a crafted link, has just one). Drops the marker and
 * ?login_error from the address.
 */
export function takeInTabResult(kind, win = window) {
    let pending = null;
    try {
        pending = win.sessionStorage.getItem(IN_TAB_KEY);
        if (pending === kind) win.sessionStorage.removeItem(IN_TAB_KEY);
    } catch {
        return null;
    }
    const url = new URL(win.location.href);
    const marked = url.searchParams.get(IN_TAB_PARAM);
    if (marked === kind) {
        url.searchParams.delete(IN_TAB_PARAM);
        win.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    }
    if (pending !== kind || marked !== kind) return null;
    const code = url.searchParams.get('login_error');
    if (code) {
        url.searchParams.delete('login_error');
        win.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    }
    return { ok: !code, code };
}
