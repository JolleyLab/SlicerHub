import { TooManyRequestsError } from '../utils/errors.js';
import { msg } from '../i18n/index.js';

const counters = new Map();

function nowMs() {
    return Date.now();
}

/**
 * Client IP for rate limits and audit. Uses Express's req.ip, which (with
 * `trust proxy` = 1 in server.js) is the address nginx puts in X-Forwarded-For.
 * nginx overwrites that header with the real client address (resolved from
 * CF-Connecting-IP behind the Cloudflare tunnel), so the raw header — whose first
 * entry the client controls — must not be read here.
 */
function getClientIp(req) {
    return req.ip || req.socket?.remoteAddress || 'unknown-ip';
}

function pruneExpired() {
    const now = nowMs();
    for (const [key, value] of counters.entries()) {
        if (!value || value.resetAt <= now) {
            counters.delete(key);
        }
    }
}

// unref: pruning never keeps the process alive on its own (shutdown, tests).
setInterval(pruneExpired, 60 * 1000).unref();

/**
 * `messageKey` (optional): the catalog key of `message`, sent to the browser with it.
 * `onLimitReached(req)` (optional): called once per key per window, on the first refused request.
 */
export function createRateLimiter({
    windowMs,
    max,
    messageKey = null,
    message = msg(messageKey || 'rate_limit.generic'),
    getKey,
    onLimitReached = null
}) {
    if (!Number.isInteger(windowMs) || windowMs <= 0) {
        throw new Error('createRateLimiter requires a positive integer windowMs');
    }
    if (!Number.isInteger(max) || max <= 0) {
        throw new Error('createRateLimiter requires a positive integer max');
    }

    return function rateLimitMiddleware(req, res, next) {
        const derivedKey = typeof getKey === 'function' ? getKey(req) : getClientIp(req);
        const key = String(derivedKey || 'default');
        const now = nowMs();
        const existing = counters.get(key);

        if (!existing || existing.resetAt <= now) {
            counters.set(key, { count: 1, resetAt: now + windowMs });
            return next();
        }

        existing.count += 1;
        counters.set(key, existing);

        if (existing.count > max) {
            if (existing.count === max + 1 && onLimitReached) onLimitReached(req);
            const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
            res.set('Retry-After', String(retryAfterSeconds));
            return next(new TooManyRequestsError(message, null, messageKey));
        }

        return next();
    };
}

/**
 * One limiter per window (e.g. per minute and per hour) for one action, counted per signed-in
 * user rather than per IP, so people behind a shared campus or VPN address don't share a limit.
 * Must come after authenticateToken. `windows`: [{ windowMs, max }].
 *
 * Reaching a limit is logged once per person per window, by account id only: never the
 * request's content (search terms, emails) or IP.
 */
export function perUserRateLimits(action, windows, messageKey) {
    const who = (req) => req.user?.keycloakSub || req.user?.id;
    return windows.map(({ windowMs, max }) => createRateLimiter({
        windowMs,
        max,
        messageKey,
        getKey: (req) => `${action}:${windowMs}:${who(req)}`,
        onLimitReached: (req) => console.warn(
            `[rate-limit] ${action}: ${max} per ${Math.round(windowMs / 1000)}s reached by account ${who(req)}`),
    }));
}

export function getRateLimitClientIp(req) {
    return getClientIp(req);
}
