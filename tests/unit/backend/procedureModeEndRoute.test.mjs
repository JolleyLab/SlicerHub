import test from 'node:test';
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { makeApp, dispatch } from './helpers/routeHarness.mjs';

// POST /api/auth/procedure-mode/end records procedure_mode_end / ended_by_user once, even when
// a double-click or a second tab sends it again. Payload is an in-memory fake that, like Payload's
// own bulk update, reads the matching rows, then writes them.

const sessions = [{ id: 7, procedure_until: '2026-12-03T20:00:00.000Z' }];
const audit = [];
const matches = (row, where) => (where.and
    ? where.and.every((c) => matches(row, c))
    : Object.entries(where).every(([key, cond]) => ('exists' in cond ? (row[key] != null) === cond.exists : row[key] === cond.equals)));
mock.module('../../../backend/src/payload/index.js', {
    namedExports: {
        getPayloadClient: () => ({
            async create({ collection, data }) {
                if (collection === 'auth-audit-events') audit.push({ event: data.event, detail: data.detail });
                return data;
            },
            async update({ where, data }) {
                const docs = sessions.filter((r) => matches(r, where));
                await new Promise((resolve) => setImmediate(resolve));
                docs.forEach((doc) => Object.assign(doc, data));
                return { docs };
            },
        }),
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
    assert.equal(sessions[0].procedure_until, null);
    assert.deepEqual(audit, [{ event: 'procedure_mode_end', detail: 'ended_by_user' }]);
});
