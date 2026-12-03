import test from 'node:test';
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { makeApp, dispatch } from './helpers/routeHarness.mjs';

// POST /api/auth/procedure-mode/end records procedure_mode_end / ended_by_user once, even when
// a double-click or a second tab sends it again. The SQLite session table is an in-memory fake
// whose conditional UPDATE behaves like the real one: only a session still in procedure mode changes.

const sessions = new Map([[7, { procedure_until: '2026-12-03T20:00:00.000Z' }]]);
const audit = [];
mock.module('../../../backend/src/db/database.js', {
    namedExports: { flushDatabase: () => {}, reloadDatabaseFromDisk: () => {} },
    defaultExport: {
        prepare(sql) {
            return {
                get: () => undefined,
                all: () => [],
                run(...args) {
                    if (/INSERT INTO auth_audit_events/.test(sql)) {
                        audit.push({ event: args[0], detail: args[3] });
                    } else if (/^UPDATE sessions SET procedure_until = NULL\b.* AND procedure_until IS NOT NULL$/.test(sql.trim())) {
                        const row = sessions.get(args[0]);
                        if (!row?.procedure_until) return { changes: 0 };
                        row.procedure_until = null;
                    }
                    return { changes: 1 };
                },
            };
        },
    },
});

// The middleware starts an hourly session-cleanup interval at import; let it not keep the
// test process alive.
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (...args) => { const timer = realSetInterval(...args); timer.unref?.(); return timer; };

const { default: authRoutes } = await import('../../../backend/src/routes/auth.js');

const app = makeApp();
authRoutes(app);
// Only the route's own handler: both requests passed the origin and session checks while
// procedure mode was still on.
const endRoute = app.routes.find((r) => r.method === 'POST' && r.re.test('/api/auth/procedure-mode/end'));
endRoute.handlers = [endRoute.handlers.at(-1)];
const user = { id: 'u1', sessionId: 7, procedureUntil: '2026-12-03T20:00:00.000Z' };
const end = () => dispatch(app, 'POST', '/api/auth/procedure-mode/end', { user: { ...user } });

test('ending procedure mode twice at once records ended_by_user once', async () => {
    const [first, second] = await Promise.all([end(), end()]);
    assert.deepEqual(first.body, { procedureMode: { active: false } });
    assert.deepEqual(second.body, { procedureMode: { active: false } }, 'the second request still succeeds');
    assert.equal(sessions.get(7).procedure_until, null);
    assert.deepEqual(audit, [{ event: 'procedure_mode_end', detail: 'ended_by_user' }]);
});
