/** Storage for app session rows (Payload `app-sessions`); the rules are in authMiddleware.js. */

import { getPayloadClient } from '../payload/index.js';
import { AppError } from '../utils/errors.js';
import { msg } from '../i18n/index.js';

const COLLECTION = 'app-sessions';

/** 503 when Payload is unavailable: nobody can be signed in without it. */
function client() {
    const payload = getPayloadClient();
    if (!payload) {
        throw new AppError(msg('auth.session_store_unavailable'), 503, 'SESSION_STORE_UNAVAILABLE', 'auth.session_store_unavailable');
    }
    return payload;
}

async function deleteWhere(where) {
    const result = await client().delete({ collection: COLLECTION, where, depth: 0 });
    return Array.isArray(result?.docs) ? result.docs.length : 0;
}

export async function insertSession({
    userId, tokenJti, expiresAt, kcSid = null, idTokenEnc = null,
    procedureUntil = null, procedureOpenEnded = false,
}) {
    await client().create({
        collection: COLLECTION,
        depth: 0,
        data: {
            token_jti: tokenJti,
            user_id: String(userId),
            expires_at: expiresAt,
            last_activity: new Date().toISOString(),
            kc_sid: kcSid,
            id_token_enc: idTokenEnc,
            procedure_until: procedureUntil,
            procedure_open_ended: Boolean(procedureOpenEnded),
        },
    });
}

/** The session row for a JWT id, or null. */
export async function findSessionByJti(tokenJti) {
    if (!tokenJti) return null;
    const { docs } = await client().find({
        collection: COLLECTION,
        where: { token_jti: { equals: String(tokenJti) } },
        limit: 1,
        depth: 0,
        pagination: false,
    });
    return docs[0] || null;
}

/** False when the row is already gone. */
export async function updateSession(id, data) {
    try {
        await client().update({ collection: COLLECTION, id, data, depth: 0 });
        return true;
    } catch (err) {
        if (err?.status === 404) return false;
        throw err;
    }
}

/** Real use reported by the page: slides the idle window. */
export const touchSession = (id) => updateSession(id, { last_activity: new Date().toISOString() });

/** End procedure mode: back to normal rules, idle window restarts now. */
export const clearSessionProcedure = (id) => updateSession(id, {
    procedure_until: null,
    procedure_open_ended: false,
    last_activity: new Date().toISOString(),
});

/** Returns how many rows were deleted. */
export const deleteSessionByJti = (tokenJti) => deleteWhere({ token_jti: { equals: String(tokenJti) } });
export const deleteSessionsByKcSid = (kcSid) => deleteWhere({ kc_sid: { equals: String(kcSid) } });
export const deleteSessionsByUser = (userId) => deleteWhere({ user_id: { equals: String(userId) } });
/** Deletes sessions past their end (12 h, or procedure mode over); returns their Keycloak session ids. */
export async function deleteExpiredSessions(now = Date.now()) {
    const result = await client().delete({
        collection: COLLECTION,
        where: { expires_at: { less_than: new Date(now).toISOString() } },
        depth: 0,
    });
    return (result?.docs || []).map((doc) => doc.kc_sid).filter(Boolean);
}
