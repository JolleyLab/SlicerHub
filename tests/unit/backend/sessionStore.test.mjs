import test from 'node:test';
import assert from 'node:assert/strict';
import { mock } from 'node:test';

// The Payload session store records procedure_mode_end / ran_out on every delete of a session
// whose procedure mode has run out, and turns procedure mode off only once per session.
// Payload is an in-memory fake; like Payload's own bulk operations, it reads, then writes.

const rows = [];
const audit = [];
const tick = () => new Promise((resolve) => setImmediate(resolve));
const matches = (row, where) => {
    if (where.and) return where.and.every((c) => matches(row, c));
    const [key, cond] = Object.entries(where)[0];
    if ('equals' in cond) return row[key] === cond.equals;
    if ('exists' in cond) return (row[key] != null) === cond.exists;
    if ('less_than' in cond) return row[key] < cond.less_than;
    if ('greater_than' in cond) return row[key] > cond.greater_than;
    throw new Error(`unsupported condition ${JSON.stringify(cond)}`);
};
const fakePayload = {
    async create({ collection, data }) {
        if (collection === 'auth-audit-events') audit.push({ event: data.event, detail: data.detail, userId: data.user_id });
        return data;
    },
    async delete({ where }) {
        const docs = rows.filter((r) => matches(r, where));
        await tick();
        for (const doc of docs) if (rows.includes(doc)) rows.splice(rows.indexOf(doc), 1);
        return { docs };
    },
    async count({ where }) {
        return { totalDocs: rows.filter((r) => matches(r, where)).length };
    },
    async update({ where, data }) {
        const docs = rows.filter((r) => matches(r, where));
        await tick();
        for (const doc of docs) Object.assign(doc, data);
        return { docs };
    },
};
mock.module('../../../backend/src/payload/index.js', {
    namedExports: { getPayloadClient: () => fakePayload },
});

// The store loads the auth middleware, which starts a session-cleanup interval at
// import; let it not keep the test process alive.
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (...args) => { const timer = realSetInterval(...args); timer.unref?.(); return timer; };

const { deleteSessionByJti, deleteExpiredSessions, clearSessionProcedure, countLiveSessionsByUser } = await import('../../../backend/src/auth/sessionStore.js');

const isoIn = (ms) => new Date(Date.now() + ms).toISOString();
let nextId = 1;
function session({ procedureUntil = null, expiresAt = isoIn(3600e3) } = {}) {
    const row = { id: nextId++, token_jti: `jti-${nextId}`, user_id: 'u1', kc_sid: `kc-${nextId}`, procedure_until: procedureUntil, expires_at: expiresAt };
    rows.push(row);
    return row;
}
const ranOut = { event: 'procedure_mode_end', detail: 'ran_out', userId: 'u1' };

test.beforeEach(() => { rows.length = 0; audit.length = 0; });

test('ending a session whose procedure mode has run out records it (the page signing itself out)', async () => {
    const row = session({ procedureUntil: isoIn(-1000) });
    assert.equal(await deleteSessionByJti(row.token_jti), 1);
    assert.deepEqual(audit, [ranOut]);
});

test('two deletes of one ran-out session at once (sign-out and a request) record it once', async () => {
    const row = session({ procedureUntil: isoIn(-1000) });
    assert.deepEqual(await Promise.all([deleteSessionByJti(row.token_jti), deleteSessionByJti(row.token_jti)]), [1, 1]);
    assert.deepEqual(audit, [ranOut]);
});

test('ending a session with procedure mode time left, or without procedure mode, records nothing', async () => {
    await deleteSessionByJti(session({ procedureUntil: isoIn(3600e3) }).token_jti);
    await deleteSessionByJti(session().token_jti);
    assert.equal(rows.length, 0);
    assert.deepEqual(audit, []);
});

test('the expired-session cleanup returns their Keycloak sign-ins and records procedure mode running out (page closed)', async () => {
    const closed = session({ procedureUntil: isoIn(-1000), expiresAt: isoIn(-60e3) });
    const plain = session({ expiresAt: isoIn(-60e3) });
    const ongoing = session({ procedureUntil: isoIn(3600e3) });
    assert.deepEqual(await deleteExpiredSessions(), [closed.kc_sid, plain.kc_sid]);
    assert.deepEqual(rows, [ongoing], 'a session that has not expired stays');
    assert.ok(!rows.includes(closed) && !rows.includes(plain));
    assert.deepEqual(audit, [ranOut]);
});

test('turning procedure mode off twice at once reports it turned off once', async () => {
    const row = session({ procedureUntil: isoIn(3600e3) });
    assert.deepEqual(await Promise.all([clearSessionProcedure(row.id), clearSessionProcedure(row.id)]), [true, false]);
    assert.equal(row.procedure_until, null);
    assert.equal(await clearSessionProcedure(row.id), false, 'already off');
});

test("live sessions are the user's own that haven't reached their end (sign-out stops seats at 0)", async () => {
    rows.length = 0;
    const at = (ms) => new Date(Date.UTC(2026, 0, 1) + ms).toISOString();
    rows.push(
        { user_id: 'u1', expires_at: at(60_000) },
        { user_id: 'u1', expires_at: at(-60_000) }, // over, not yet swept
        { user_id: 'u2', expires_at: at(60_000) },
    );
    const now = Date.UTC(2026, 0, 1);
    assert.equal(await countLiveSessionsByUser('u1', now), 1);
    rows.splice(0, 1);
    assert.equal(await countLiveSessionsByUser('u1', now), 0);
    rows.length = 0;
});
