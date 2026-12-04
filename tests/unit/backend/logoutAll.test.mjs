import test from 'node:test';
import assert from 'node:assert/strict';
import { mock } from 'node:test';

// "Sign out everywhere": Keycloak notBefore and the session rows; either one is enough.

const calls = [];
const fail = { keycloak: false, rows: false };

mock.module('../../../backend/src/services/keycloakAdmin.js', {
    namedExports: {
        logoutKeycloakUser: async (sub) => {
            calls.push(['keycloak', sub]);
            if (fail.keycloak) throw new Error('keycloak down');
        },
    },
});
mock.module('../../../backend/src/auth/sessionStore.js', {
    namedExports: {
        deleteSessionsByUser: async (userId) => {
            calls.push(['rows', userId]);
            if (fail.rows) throw new Error('store down');
        },
        insertSession: async () => {},
    },
});
mock.module('../../../backend/src/middleware/authMiddleware.js', {
    namedExports: {
        generateToken: () => '', endSession: async () => {},
        verifiedTokenClaims: () => null, getSessionOidc: async () => ({}), SESSION_MAX_SECONDS: 12 * 3600,
    },
});
mock.module('../../../backend/src/auth/accountRefresh.js', {
    namedExports: { forgetAccount: (sub) => calls.push(['forget', sub]) },
});

const { logoutAllSessions } = await import('../../../backend/src/auth/index.js');
const USER = { id: 'sub-1', keycloakSub: 'sub-1' };

function fakeRes() {
    const cleared = [];
    return { cleared, clearCookie: (name) => cleared.push(name) };
}

async function quietly(fn) {
    const warn = console.warn;
    console.warn = () => {};
    try { return await fn(); } finally { console.warn = warn; }
}

test.beforeEach(() => { calls.length = 0; fail.keycloak = false; fail.rows = false; });

test('ends the Keycloak sessions and deletes the rows, and re-checks the account at once', async () => {
    const res = fakeRes();
    await logoutAllSessions(USER, res);
    assert.deepEqual(res.cleared.sort(), ['auth_device', 'token']);
    assert.deepEqual(calls.sort(), [['forget', 'sub-1'], ['keycloak', 'sub-1'], ['rows', 'sub-1']]);
});

test('still succeeds when the session store is down: Keycloak notBefore refuses the other devices', async () => {
    fail.rows = true;
    await assert.doesNotReject(quietly(() => logoutAllSessions(USER, fakeRes())));
});

test('still succeeds when Keycloak is down: the rows are deleted', async () => {
    fail.keycloak = true;
    await assert.doesNotReject(quietly(() => logoutAllSessions(USER, fakeRes())));
});

test('fails when neither worked, but this browser is signed out anyway', async () => {
    fail.keycloak = true;
    fail.rows = true;
    const res = fakeRes();
    await assert.rejects(quietly(() => logoutAllSessions(USER, res)), /store down/);
    assert.ok(res.cleared.includes('token'));
});
