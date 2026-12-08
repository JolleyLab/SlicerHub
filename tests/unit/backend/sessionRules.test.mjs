import test from 'node:test';
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import crypto from 'node:crypto';

// Session rules (design doc "Sessions"): 30 min idle where only real use counts, 12 h
// from sign-in, and procedure mode (exempt from both until it ends, then signed out).
// The Payload session store is replaced by an in-memory fake.

process.env.JWT_SECRET = crypto.randomBytes(48).toString('hex');
process.env.AUTH_PROVIDER = 'local'; // no Keycloak account checks in these tests

const rows = new Map(); // jti -> session row
const writes = [];
const store = { down: false }; // the session store (Payload) is unreachable
const expiredKcSids = []; // Keycloak sign-ins of sessions past their end, for the cleanup
const unavailable = () => { if (store.down) throw Object.assign(new Error('store down'), { statusCode: 503 }); };
mock.module('../../../backend/src/auth/sessionStore.js', {
    namedExports: {
        findSessionByJti: async (jti) => rows.get(jti) || null,
        insertSession: async (row) => { writes.push({ op: 'insert', row }); },
        updateSession: async (id, data) => { writes.push({ op: 'update', id, data }); return true; },
        touchSession: async (id) => { writes.push({ op: 'update', id }); return true; },
        clearSessionProcedure: async (id) => { writes.push({ op: 'update', id }); return true; },
        deleteSessionByJti: async (jti) => { unavailable(); writes.push({ op: 'delete', jti }); return rows.delete(jti) ? 1 : 0; },
        deleteSessionsByKcSid: async (sid) => {
            unavailable();
            const jtis = [...rows].filter(([, row]) => row.kc_sid === sid).map(([jti]) => jti);
            jtis.forEach((jti) => rows.delete(jti));
            return jtis.length;
        },
        deleteSessionsByUser: async () => 0,
        deleteExpiredSessions: async () => expiredKcSids.splice(0),
    },
});
// Ending a session also ends its Keycloak sign-in (so a refresh asks for the password).
const endedKcSessions = [];
mock.module('../../../backend/src/services/keycloakAdmin.js', {
    namedExports: {
        endKeycloakSession: async (sid) => { endedKcSessions.push(sid); },
        getUserAccountState: async () => ({ active: true }),
    },
});
mock.module('../../../backend/src/services/appUserGate.js', {
    namedExports: { isAppUserGateReady: () => false },
});

// The middleware starts a session-cleanup interval at import; let it not keep the
// test process alive.
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (...args) => { const timer = realSetInterval(...args); timer.unref?.(); return timer; };

const jwt = (await import('../../../backend/node_modules/jsonwebtoken/index.js')).default;
const { authenticateToken, applyBackchannelLogout, verifiedTokenClaims, endExpiredSessions, endExpiredSessionsBeforeSignIn } = await import('../../../backend/src/middleware/authMiddleware.js');
const { destroyAppSession, issueAppSession } = await import('../../../backend/src/auth/session.js');
const { resolveProcedureRequest } = await import('../../../backend/src/auth/procedureMode.js');

const now = () => Date.now();
const ranOut = () => new Date(now() - 1000).toISOString(); // procedure mode just ended
function session({ lastActivityMinutesAgo = 1, procedureUntil = null, signedInHoursAgo = 0, expiresIn = '30d' } = {}) {
    const jti = crypto.randomUUID();
    const iat = Math.floor((now() - signedInHoursAgo * 3600 * 1000) / 1000);
    const token = jwt.sign({ userId: 'u1', username: 'u', role: 'user', iat }, process.env.JWT_SECRET, { expiresIn, jwtid: jti });
    rows.set(jti, {
        id: 7,
        kc_sid: `kc-${jti}`,
        last_activity: new Date(now() - lastActivityMinutesAgo * 60 * 1000).toISOString(),
        procedure_until: procedureUntil,
        procedure_open_ended: false,
    });
    return { jti, token };
}
function run(token, path = '/api/cases') {
    const req = { headers: { authorization: `Bearer ${token}` }, cookies: {}, originalUrl: path, method: 'GET' };
    return new Promise((resolve) => authenticateToken(req, {}, (err) => resolve({ err, req })));
}

test.beforeEach(() => { writes.length = 0; endedKcSessions.length = 0; store.down = false; });

test('an active session passes, and an ordinary request does not count as activity', async () => {
    const { token } = session({ lastActivityMinutesAgo: 5 });
    const { err, req } = await run(token);
    assert.equal(err, undefined);
    assert.equal(req.user.id, 'u1');
    assert.deepEqual(endedKcSessions, [], 'an active session keeps its Keycloak sign-in');
    assert.equal(writes.some((w) => w.op === 'update'), false); // polling can't keep it alive
});

test('after 30 minutes without real use the session ends', async () => {
    const { token, jti } = session({ lastActivityMinutesAgo: 31 });
    const { err } = await run(token);
    assert.equal(err?.statusCode, 401);
    assert.equal(err?.code, 'SESSION_IDLE');
    assert.equal(rows.has(jti), false);
    assert.deepEqual(endedKcSessions, [`kc-${jti}`], 'the Keycloak sign-in ends too: a refresh asks for the password');
});

test('12 hours after sign-in the session ends, even with recent activity', async () => {
    const { token, jti } = session({ lastActivityMinutesAgo: 1, signedInHoursAgo: 12.5 });
    const { err } = await run(token);
    assert.equal(err?.code, 'SESSION_MAX_AGE');
    assert.deepEqual(endedKcSessions, [`kc-${jti}`]);
});

test('procedure mode: no idle timeout and no 12 h limit while it lasts', async () => {
    const until = new Date(now() + 3600 * 1000).toISOString();
    const { token } = session({ lastActivityMinutesAgo: 600, signedInHoursAgo: 14, procedureUntil: until });
    const { err, req } = await run(token);
    assert.equal(err, undefined);
    assert.equal(req.user.procedureUntil, until);
});

test('when procedure mode runs out the session ends, even with recent use (the workstation is not left signed in)', async () => {
    const { token, jti } = session({ lastActivityMinutesAgo: 1, procedureUntil: ranOut() });
    const { err } = await run(token);
    assert.equal(err?.code, 'PROCEDURE_MODE_ENDED');
    assert.equal(rows.has(jti), false);
    assert.deepEqual(endedKcSessions, [`kc-${jti}`]);
});

// Recording procedure_mode_end / ran_out on each of these is the store's job (sessionStore.test.mjs).
test('a session whose token runs out with procedure mode still ends', async () => {
    // A procedure mode of 12 h or more: the token runs out with it.
    const expired = session({ signedInHoursAgo: 13, procedureUntil: ranOut(), expiresIn: '13h' });
    assert.equal((await run(expired.token)).err?.statusCode, 401);
    assert.equal(rows.has(expired.jti), false);
});

test('the session token lasts 12 h, or until procedure mode ends if later', async () => {
    const lifetimeHours = async (options) => {
        const res = { cookie() {} };
        const { sessionPayload } = await issueAppSession({}, res, { id: 'u1', username: 'u', role: 'user' }, options);
        return (sessionPayload.exp * 1000 - now()) / 3600e3;
    };
    const inHours = (h) => new Date(now() + h * 3600e3).toISOString();
    assert.ok(Math.abs(await lifetimeHours({}) - 12) < 0.01, 'normal session');
    // Ending a short procedure mode early must not sign out at its original end time.
    assert.ok(Math.abs(await lifetimeHours({ procedureUntil: inHours(1) }) - 12) < 0.01, 'short procedure mode');
    assert.ok(Math.abs(await lifetimeHours({ procedureUntil: inHours(20) }) - 20) < 0.01, 'procedure mode past 12 h');
});

test('procedure mode requires the acknowledgment and is capped at the site maximum (24 h hard cap)', () => {
    assert.throws(() => resolveProcedureRequest({ hours: 8 }), { code: 'PROCEDURE_MODE_ACK_REQUIRED' });
    const t0 = Date.parse('2026-11-06T08:00:00Z');
    const eight = resolveProcedureRequest({ hours: 8, acknowledged: true }, t0);
    assert.equal(eight.procedureUntil, '2026-11-06T16:00:00.000Z');
    assert.equal(eight.procedureOpenEnded, false);
    const tooLong = resolveProcedureRequest({ hours: 100, acknowledged: true }, t0);
    assert.equal(tooLong.hours, 24);
    const open = resolveProcedureRequest({ untilEnded: true, acknowledged: true }, t0);
    assert.equal(open.procedureOpenEnded, true);
    assert.equal(open.procedureUntil, '2026-11-07T08:00:00.000Z');
});

test('sign-out clears the cookie even when the session store is unavailable', async () => {
    const { token } = session();
    store.down = true;
    const cleared = [];
    const res = { clearCookie: (name) => cleared.push(name) };
    const warn = console.warn;
    console.warn = () => {};
    try {
        await destroyAppSession({ headers: {}, cookies: { token } }, res);
    } finally {
        console.warn = warn;
    }
    assert.deepEqual(cleared, ['token']);
});

test('sign-out only ends the session named by a token this server signed', async () => {
    const { jti } = session();
    const forged = jwt.sign({ userId: 'attacker' }, 'some-other-secret', { jwtid: jti });
    const unsigned = jwt.sign({ userId: 'attacker' }, null, { algorithm: 'none', jwtid: jti });
    assert.equal(verifiedTokenClaims(forged), null);
    assert.equal(verifiedTokenClaims(unsigned), null);
    await destroyAppSession({ headers: {}, cookies: { token: forged } }, { clearCookie() {} });
    assert.equal(rows.has(jti), true, "a forged token can't end someone else's session");
});

test('an expired token this server signed still identifies its session for sign-out', () => {
    const { jti } = session();
    const expired = jwt.sign({ userId: 'u1', exp: Math.floor(now() / 1000) - 60 }, process.env.JWT_SECRET, { jwtid: jti });
    assert.equal(verifiedTokenClaims(expired)?.jti, jti);
});

test('a back-channel logout that cannot be stored is still enforced on the next request', async () => {
    const { token, jti } = session();
    store.down = true;
    const error = console.error;
    console.error = () => {};
    try {
        assert.equal(await applyBackchannelLogout(`kc-${jti}`), null, 'held as pending');
    } finally {
        console.error = error;
    }
    store.down = false;
    const { err } = await run(token);
    assert.equal(err?.statusCode, 401);
    assert.equal(rows.has(jti), false);
});

test('sessions past their end that nobody came back to are deleted and their Keycloak sign-ins ended', async () => {
    // e.g. procedure mode ran out while the workstation slept: no request ever ended it.
    expiredKcSids.push('kc-asleep-1', 'kc-asleep-2');
    assert.equal(await endExpiredSessions(), 2);
    assert.deepEqual(endedKcSessions, ['kc-asleep-1', 'kc-asleep-2'], 'a refresh there asks for the password');
    assert.equal(await endExpiredSessions(), 0, 'nothing left');
});

test('sign-in starts share one cleanup, and skip it if one ran in the last 15 s', async () => {
    const now = Date.now() + 60 * 60 * 1000; // clear of any earlier run
    expiredKcSids.push('kc-a');
    const first = endExpiredSessionsBeforeSignIn(now);
    assert.equal(endExpiredSessionsBeforeSignIn(now), first, 'arriving together: the same run');
    assert.equal(await first, 1);

    expiredKcSids.push('kc-b');
    assert.equal(await endExpiredSessionsBeforeSignIn(now + 5_000), 0, 'ran 5 s ago: skipped');
    assert.equal(await endExpiredSessionsBeforeSignIn(now + 16_000), 1, 'after 15 s: runs again');
    assert.deepEqual(endedKcSessions, ['kc-a', 'kc-b']);
});
