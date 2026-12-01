/**
 * Authentication façade (product BFF).
 *
 * Hard contracts (do not break without migration):
 *   - Browser talks only to this app (/api/auth/*).
 *   - Product session = app JWT + httpOnly cookie (session.js).
 *   - Identity providers prove who the human is; they do not become the product session.
 *
 * Sign-in is Keycloak's own page (OpenID Connect code flow + PKCE, auth/oidc.js);
 * the app never sees passwords. Keycloak's access/refresh tokens are not kept.
 * docs/redirect-login-and-sessions-design.md
 *
 * AUTH_DEV_RELAXED=true (non-production only): shows a dev banner; Keycloak still applies
 * its own lockout and MFA rules.
 */

import config from '../config/index.js';
import { keycloakProvider } from './providers/keycloak.js';
import { destroyAppSession, clearAuthCookie } from './session.js';
import { deleteSessionsByUser } from './sessionStore.js';
import { logoutKeycloakUser } from '../services/keycloakAdmin.js';
import { forgetAccount } from './accountRefresh.js';

const PROVIDERS = {
    keycloak: keycloakProvider
};

/** Clear leftover remember-device cookies from older builds. */
function clearLegacyDeviceCookie(res) {
    const secure = process.env.COOKIE_SECURE === 'true'
        || (process.env.COOKIE_SECURE !== 'false' && process.env.NODE_ENV === 'production');
    res.clearCookie('auth_device', {
        httpOnly: true,
        secure,
        sameSite: 'strict',
        path: '/'
    });
}

export function getAuthProviderName() {
    const raw = String(config.auth?.provider || process.env.AUTH_PROVIDER || 'local')
        .trim()
        .toLowerCase();
    return PROVIDERS[raw] ? raw : 'local';
}

export function getAuthProvider() {
    return PROVIDERS[getAuthProviderName()];
}

/**
 * Public flags for the SPA (no secrets).
 */
export function getPublicAuthConfig() {
    const provider = getAuthProviderName();

    // Sign-in, registration and password reset all happen on Keycloak's pages
    // (/api/auth/login/start); the SPA needs no more than this.
    return {
        provider,
        devRelaxed: config.auth?.devRelaxed === true,
    };
}

/** End this browser's app session. */
export async function logoutCurrentSession(req, res) {
    clearLegacyDeviceCookie(res);
    await destroyAppSession(req, res);
}

/**
 * End every session of this user: Keycloak's notBefore (checked on every request) and the
 * session rows. Either is enough; throws only if both fail.
 */
export async function logoutAllSessions(user, res) {
    clearAuthCookie(res);
    clearLegacyDeviceCookie(res);
    const kcSub = user.keycloakSub;
    const [keycloak, rows] = await Promise.allSettled([
        kcSub ? logoutKeycloakUser(kcSub) : Promise.reject(new Error('no Keycloak account')),
        deleteSessionsByUser(user.id),
    ]);
    if (kcSub) forgetAccount(kcSub); // re-check Keycloak on the next request
    if (keycloak.status === 'rejected') console.warn('[auth] Sign-out everywhere: Keycloak logout failed:', keycloak.reason?.message);
    if (rows.status === 'rejected') console.warn('[auth] Sign-out everywhere: could not delete session rows:', rows.reason?.message);
    if (keycloak.status === 'rejected' && rows.status === 'rejected') throw rows.reason;
}
