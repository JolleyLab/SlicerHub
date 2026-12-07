import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import {
    findSessionByJti, deleteSessionByJti, deleteSessionsByKcSid, deleteSessionsByUser, deleteExpiredSessions,
} from '../auth/sessionStore.js';
import config from '../config/index.js';
import { UnauthorizedError, ForbiddenError } from '../utils/errors.js';
import { msg } from '../i18n/index.js';
import { getCurrentAccount } from '../auth/accountRefresh.js';
import { isAppUserGateReady } from '../services/appUserGate.js';
import { endKeycloakSession } from '../services/keycloakAdmin.js';

/**
 * What an account still waiting for approval may call: who am I (to show the
 * "Access pending approval" screen), sign out, and its theme preference.
 */
const PENDING_ALLOWED = [
    ['GET', '/api/auth/me'],
    ['POST', '/api/auth/activity'],
    ['POST', '/api/auth/logout'],
    ['POST', '/api/auth/logout-all'],
    ['PUT', '/api/auth/preferences'],
];

function pendingMayCall(req) {
    const path = String(req.originalUrl || req.url || '').split('?')[0];
    const method = String(req.method || '').toUpperCase();
    return PENDING_ALLOWED.some(([m, p]) => m === method && p === path);
}

/**
 * Intentionally a no-op for single-session expiry.
 * Killing all Full Slicer seats here used to disrupt other browsers for the
 * same user. Orphaned seats are reaped by the viewer lease watchdog / TTL.
 */
function scheduleLocalViewerCleanup(_userId, _reason) {
    /* no-op: multi-seat safe */
}

const { secret: JWT_SECRET, expiresIn: JWT_EXPIRES_IN } = config.jwt;
const SESSION_IDLE_MINUTES = config.security.sessionIdleMinutes;
export const SESSION_MAX_SECONDS = config.security.sessionMaxHours * 60 * 60;

/**
 * Generate JWT token for a user
 */
export function generateToken(user, { expiresInSeconds = null, issuedAt = null } = {}) {
    const payload = {
        // A re-issued session keeps its original sign-in time, so the 12 h limit counts
        // from the password, not from the last profile update.
        ...(issuedAt ? { iat: issuedAt } : {}),
        userId: user.id,
        username: user.username,
        role: user.role,
        ...(user.keycloakSub  ? { keycloakSub:  user.keycloakSub  } : {}),
        ...(user.firstName    ? { firstName:    user.firstName    } : {}),
        ...(user.lastName     ? { lastName:     user.lastName     } : {}),
        // Approval gate (Keycloak app-user). Only written when false, so tokens
        // issued before the gate existed read as approved.
        ...(user.approved === false ? { approved: false } : {}),
    };

    const token = jwt.sign(payload, JWT_SECRET, {
        // SESSION_MAX_HOURS, or until procedure mode ends if later (auth/session.js).
        expiresIn: expiresInSeconds || JWT_EXPIRES_IN,
        jwtid: generateJti()
    });

    return token;
}

/**
 * Generate unique JWT ID
 */
function generateJti() {
    return `${Date.now()}-${crypto.randomBytes(12).toString('hex')}`;
}

/**
 * Middleware to verify JWT token
 */
export async function authenticateToken(req, res, next) {
    try {
        // Get token from Authorization header or cookie
        const authHeader = req.headers['authorization'];
        const token = authHeader && authHeader.split(' ')[1] || req.cookies?.token;

        if (!token) {
            throw new UnauthorizedError(msg('auth.access_token_required'), null, 'auth.access_token_required');
        }

        // Verify token
        const decoded = jwt.verify(token, JWT_SECRET);

        // Check if token is blacklisted (session deleted)
        const session = await findSessionByJti(decoded.jti);

        if (!session) {
            scheduleLocalViewerCleanup(decoded.userId, 'invalid-session');
            throw new UnauthorizedError(msg('auth.session_invalid'), null, 'auth.session_invalid');
        }

        // Back-channel logout that arrived while the store was unavailable.
        if (session.kc_sid && pendingKcLogouts.has(session.kc_sid)) {
            await deleteSessionByJti(decoded.jti);
            throw new UnauthorizedError(msg('auth.session_invalid'), null, 'auth.session_invalid');
        }

        // Session rules (docs/auth.md, "Sessions"):
        //   procedure mode — exempt from idle and the 12 h limit until procedure_until,
        //                    then over (the workstation is not left signed in);
        //   otherwise      — 30 min idle, where only real use counts (POST /api/auth/activity
        //                    from the page, not background polling), and 12 h from sign-in.
        const procedureUntilMs = session.procedure_until ? parseDbTime(session.procedure_until) : null;
        if (procedureUntilMs) {
            if (Date.now() >= procedureUntilMs) {
                await endSession(decoded.jti); // records procedure_mode_end / ran_out
                throw new UnauthorizedError(msg('auth.procedure_mode_ended'), 'PROCEDURE_MODE_ENDED', 'auth.procedure_mode_ended');
            }
        } else {
            const lastActivityMs = session.last_activity ? parseDbTime(session.last_activity) : 0;
            const idleLimitMs = SESSION_IDLE_MINUTES * 60 * 1000;
            if (!lastActivityMs || (Date.now() - lastActivityMs) > idleLimitMs) {
                await endSession(decoded.jti);
                scheduleLocalViewerCleanup(decoded.userId, 'idle-timeout');
                throw new UnauthorizedError(msg('auth.session_inactivity_timeout'), 'SESSION_IDLE', 'auth.session_inactivity_timeout');
            }
            // Also covers tokens issued before the 12 h limit (they carried 7 days).
            if (Number(decoded.iat) && (Date.now() / 1000 - Number(decoded.iat)) > SESSION_MAX_SECONDS) {
                await endSession(decoded.jti);
                throw new UnauthorizedError(msg('auth.token_expired'), 'SESSION_MAX_AGE', 'auth.token_expired');
            }
        }

        // The role in the token is from login time. Re-check it against Keycloak
        // (cached, see auth/accountRefresh.js) so demotions and disabled accounts take
        // effect within minutes instead of lasting as long as the user stays active.
        let role = decoded.role;
        let approved = decoded.approved !== false;
        if (decoded.keycloakSub && config.auth?.provider === 'keycloak') {
            const account = await getCurrentAccount(decoded.keycloakSub);
            if (account.active === false) {
                await deleteSessionsByUser(decoded.userId);
                throw new UnauthorizedError(msg('auth.session_invalid'), null, 'auth.session_invalid');
            }
            // Keycloak's "log out user" stamps notBefore on the account: sessions
            // signed in before it are over. Both are whole seconds, so a session from the
            // same second counts as before (safer: at worst one extra sign-in).
            if (account.notBefore && Number(decoded.iat) <= account.notBefore) {
                await endSession(decoded.jti);
                throw new UnauthorizedError(msg('auth.session_invalid'), null, 'auth.session_invalid');
            }
            if (account.active === true) {
                role = account.role;
                approved = account.approved === true;
            }
        }

        // Approval gate: until a reviewer grants app-user, an account can only see the
        // "Access pending approval" screen. The gate stays open until the one-off grant
        // of app-user to existing accounts is confirmed (services/appUserGate.js), so
        // existing users are never shut out by the deploy order.
        if (!approved && !isAppUserGateReady()) approved = true;
        if (!approved && !pendingMayCall(req)) {
            throw new ForbiddenError(msg('auth.access_pending'), 'ACCESS_PENDING', 'auth.access_pending');
        }

        // No sliding window here: background requests (polling, heartbeats) must not keep
        // an unattended session alive. The page reports real use via POST /api/auth/activity.

        // Attach user info to request
        req.user = {
            id: decoded.userId,
            username: decoded.username,
            role,
            approved,
            jti: decoded.jti,
            sessionId: session.id,
            iat: Number(decoded.iat) || null,
            procedureUntil: procedureUntilMs ? new Date(procedureUntilMs).toISOString() : null,
            procedureOpenEnded: Boolean(session.procedure_open_ended),
            keycloakSub: decoded.keycloakSub || null,
            firstName: decoded.firstName || null,
            lastName: decoded.lastName || null,
        };

        next();
    } catch (error) {
        // If it's already an AppError, pass it through
        if (error.isOperational) {
            next(error);
        } else if (error.name === 'TokenExpiredError') {
            const authHeader = req.headers['authorization'];
            const rawToken = authHeader && authHeader.split(' ')[1] || req.cookies?.token;
            const decoded = verifiedTokenClaims(rawToken);
            if (decoded?.jti) {
                await endSession(decoded.jti).catch((err) => console.warn('[auth] Could not end expired session:', err?.message));
            }
            scheduleLocalViewerCleanup(decoded?.userId, 'token-expired');
            next(new UnauthorizedError(msg('auth.token_expired'), null, 'auth.token_expired'));
        } else if (error.name === 'JsonWebTokenError') {
            next(new UnauthorizedError(msg('auth.session_expired'), null, 'auth.session_expired'));
        } else {
            next(error);
        }
    }
}

/** Session times are ISO strings; 0 when missing or unreadable. */
function parseDbTime(value) {
    const ms = Date.parse(String(value || ''));
    return Number.isFinite(ms) ? ms : 0;
}

/**
 * What a re-issued session (profile update, refresh) carries over from the current one:
 * the Keycloak link { kcSid, idTokenEnc } and procedure mode { procedureUntil,
 * procedureOpenEnded }. Nulls/false when there is no such session.
 */
export async function getSessionOidc(tokenJti) {
    const empty = { kcSid: null, idTokenEnc: null, procedureUntil: null, procedureOpenEnded: false };
    if (!tokenJti) return empty;
    const row = await findSessionByJti(tokenJti);
    if (!row) return empty;
    return {
        kcSid: row.kc_sid || null,
        idTokenEnc: row.id_token_enc || null,
        procedureUntil: row.procedure_until || null,
        procedureOpenEnded: Boolean(row.procedure_open_ended),
    };
}

/**
 * Back-channel logouts whose rows couldn't be deleted (store unavailable). Refused in
 * authenticateToken and retried every 5 minutes; in memory, so a restart forgets them.
 */
const pendingKcLogouts = new Set();

/** Back-channel logout. Returns rows deleted, or null when held as pending. */
export async function applyBackchannelLogout(kcSid) {
    if (!kcSid) return 0;
    try {
        const deleted = await deleteSessionsByKcSid(kcSid);
        pendingKcLogouts.delete(kcSid);
        return deleted;
    } catch (err) {
        pendingKcLogouts.add(kcSid);
        console.error('[auth] Back-channel logout held as pending, session store unavailable:', err?.message);
        return null;
    }
}

async function retryPendingKcLogouts() {
    for (const kcSid of [...pendingKcLogouts]) await applyBackchannelLogout(kcSid);
}

/**
 * End a session: sign-out, idle, procedure mode over, 12 h limit, token expired.
 * (deleteSessionByJti alone is for a new sign-in replacing the browser's old session,
 * which may share the same Keycloak sign-in.) Its Keycloak sign-in ends too, so a refresh asks for the password instead of
 * silently signing back in (someone walking up to a timed-out screen).
 */
export async function endSession(tokenJti) {
    if (!tokenJti) return;
    const row = await findSessionByJti(tokenJti);
    await deleteSessionByJti(tokenJti);
    if (row?.kc_sid) {
        endKeycloakSession(row.kc_sid).catch((err) => {
            console.warn('[auth] Could not end the Keycloak sign-in:', err?.message);
        });
    }
}

/**
 * Sessions past their end (12 h, or procedure mode over) that no request has ended: delete
 * them and end their Keycloak sign-ins, so a workstation left alone (page asleep or closed)
 * can't sign back in without the password. Runs every 5 minutes and when a sign-in starts
 * (endExpiredSessionsBeforeSignIn).
 * Best effort: a Keycloak end that fails isn't retried (the row is gone); Keycloak's own
 * 30-minute idle limit still ends that sign-in.
 */
export async function endExpiredSessions(now = Date.now()) {
    const kcSids = await deleteExpiredSessions(now);
    await Promise.all(kcSids.map((kcSid) => endKeycloakSession(kcSid)
        .catch((err) => console.warn('[auth] Could not end an expired Keycloak sign-in:', err?.message))));
    return kcSids.length;
}

/**
 * endExpiredSessions for each sign-in start, which anyone can call: requests arriving together
 * share one run, and a run in the last 15 s is enough (that's the most a session that just
 * ran out can still sign in without the password).
 */
const SIGN_IN_CLEANUP_GAP_MS = 15 * 1000;
let signInCleanup = { at: 0, run: null };
export function endExpiredSessionsBeforeSignIn(now = Date.now()) {
    if (signInCleanup.run) return signInCleanup.run;
    if (now - signInCleanup.at < SIGN_IN_CLEANUP_GAP_MS) return Promise.resolve(0);
    signInCleanup.at = now;
    signInCleanup.run = endExpiredSessions(now).finally(() => { signInCleanup.run = null; });
    return signInCleanup.run;
}

// Every 5 minutes: end expired sessions and retry pending back-channel logouts.
const SESSION_CLEANUP_MS = 5 * 60 * 1000;
setInterval(() => {
    endExpiredSessions().catch((err) => console.warn('[auth] Expired session cleanup failed:', err?.message));
    retryPendingKcLogouts();
}, SESSION_CLEANUP_MS);

/** Claims of a token this server signed (expired or not), else null. For sign-out paths. */
export function verifiedTokenClaims(token) {
    if (!token) return null;
    try {
        return jwt.verify(token, JWT_SECRET, { ignoreExpiration: true });
    } catch {
        return null;
    }
}
