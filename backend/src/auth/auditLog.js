/**
 * Auth audit trail for app-only events (procedure mode, sign-out, password changes).
 * Sign-ins are not recorded here: Keycloak keeps those (design decision 6).
 *
 * Privacy: records what happened, to which account (user id) and when — nothing else.
 * No IP address, browser/user agent or login identity is stored.
 * Stored in Payload `auth-audit-events`; pruned by services/dataRetention.js.
 */

import { getPayloadClient } from '../payload/index.js';

/**
 * Fire-and-forget: a failed write is only logged.
 * Callers may still pass `identity` and `req`; they are deliberately not stored.
 *
 * @param {{
 *   event: string,
 *   provider?: string|null,
 *   userId?: number|string|null,
 *   detail?: string|null
 * }} entry
 */
export function recordAuthEvent(entry) {
    const payload = getPayloadClient();
    if (!payload) {
        console.warn(`auth audit event not recorded (Payload unavailable): ${entry.event}`);
        return;
    }
    payload.create({
        collection: 'auth-audit-events',
        depth: 0,
        data: {
            event: String(entry.event || 'unknown').slice(0, 64),
            provider: entry.provider != null ? String(entry.provider).slice(0, 32) : null,
            user_id: entry.userId != null ? String(entry.userId) : null,
            detail: entry.detail != null ? String(entry.detail).slice(0, 128) : null,
        },
    }).catch((err) => console.warn('auth audit write failed:', err.message));
}
