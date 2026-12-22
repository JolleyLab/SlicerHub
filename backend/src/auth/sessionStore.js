/** Storage for app session rows (Payload `app-sessions`); the rules are in authMiddleware.js. */

import { getPayloadClient } from '../payload/index.js';
import { AppError } from '../utils/errors.js';
import { msg } from '../i18n/index.js';
import { recordAuthEvent } from './auditLog.js';
import { getAuthProviderName } from './index.js'; // circular, but only called at run time

const COLLECTION = 'app-sessions';

/** 503 when Payload is unavailable: nobody can be signed in without it. */
function client() {
    const payload = getPayloadClient();
    if (!payload) {
        throw new AppError(msg('auth.session_store_unavailable'), 503, 'SESSION_STORE_UNAVAILABLE', 'auth.session_store_unavailable');
    }
    return payload;
}

/** Deleted session ids whose ran_out is recorded; kept a minute, long enough for any racing delete. */
const ranOutRecorded = new Set();

/**
 * Every session delete goes through here. A session whose procedure mode has run out
 * records procedure_mode_end / ran_out as it goes, however it ends: a request after the
 * end time, the token expiring with it, the page's own sign-out, or the expired-session
 * cleanup (page asleep or closed). Concurrent deletes of one session (the page's sign-out and a request
 * at the end time) both get the row back from Payload, so each session id is recorded once
 * (one backend process). Returns the deleted rows.
 */
async function deleteWhere(where) {
    const result = await client().delete({ collection: COLLECTION, where, depth: 0 });
    const docs = Array.isArray(result?.docs) ? result.docs : [];
    for (const row of docs) {
        const until = Date.parse(row.procedure_until || '');
        if (until <= Date.now() && !ranOutRecorded.has(row.id)) {
            ranOutRecorded.add(row.id);
            setTimeout(() => ranOutRecorded.delete(row.id), 60_000).unref?.();
            recordAuthEvent({ event: 'procedure_mode_end', provider: getAuthProviderName(), userId: row.user_id, detail: 'ran_out' });
        }
    }
    return docs;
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

/** Procedure-mode clears in flight, by session id (one backend process). */
const clearing = new Map();

/**
 * End procedure mode: back to normal rules, idle window restarts now.
 * Payload's conditional update reads, then writes, so requests for the same session
 * (double-click, two tabs) share one update rather than racing.
 * @returns {Promise<boolean>} whether this call turned it off (false: already off, or
 *   another request is turning it off)
 */
export function clearSessionProcedure(id) {
    if (clearing.has(id)) return clearing.get(id).then(() => false);
    const update = client().update({
        collection: COLLECTION,
        where: { and: [{ id: { equals: id } }, { procedure_until: { exists: true } }] },
        data: { procedure_until: null, procedure_open_ended: false, last_activity: new Date().toISOString() },
        depth: 0,
    }).then((result) => (result?.docs?.length ?? 0) > 0)
        .finally(() => clearing.delete(id));
    clearing.set(id, update);
    return update;
}

const countDeleted = (where) => deleteWhere(where).then((rows) => rows.length);

/** Returns how many rows were deleted. */
export const deleteSessionByJti = (tokenJti) => countDeleted({ token_jti: { equals: String(tokenJti) } });
export const deleteSessionsByKcSid = (kcSid) => countDeleted({ kc_sid: { equals: String(kcSid) } });
export const deleteSessionsByUser = (userId) => countDeleted({ user_id: { equals: String(userId) } });
/** How many of the user's sessions haven't reached their end: browsers still signed in. */
export async function countLiveSessionsByUser(userId, now = Date.now()) {
    const { totalDocs } = await client().count({
        collection: COLLECTION,
        where: { and: [
            { user_id: { equals: String(userId) } },
            { expires_at: { greater_than: new Date(now).toISOString() } },
        ] },
    });
    return totalDocs;
}
/** Deletes sessions past their end (12 h, or procedure mode over); returns their Keycloak session ids. */
export async function deleteExpiredSessions(now = Date.now()) {
    const rows = await deleteWhere({ expires_at: { less_than: new Date(now).toISOString() } });
    return rows.map((row) => row.kc_sid).filter(Boolean);
}
