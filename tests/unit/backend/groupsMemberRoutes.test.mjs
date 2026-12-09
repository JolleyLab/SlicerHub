import test from 'node:test';
import assert from 'node:assert/strict';
import { mock } from 'node:test';

// The member routes take both :groupId and :memberId from the URL but authorize on
// :groupId only, so they must also check that the membership row belongs to that group.
// Otherwise a manager of any group (and anyone can create one) could promote or remove
// memberships in other groups.

mock.module('../../../backend/src/middleware/authMiddleware.js', {
    namedExports: { authenticateToken: (req, res, next) => next() }
});
// Payload only answers the "find me by name" opt-out check (nobody opted out) here.
const optedOut = new Set(); // subs with findable_by_name: false
const payloadStub = {
    find: async ({ collection, where }) => {
        if (collection !== 'user-preferences') return { docs: [], totalDocs: 0 };
        const asked = where.and.find((c) => c.keycloak_sub).keycloak_sub.in;
        const docs = asked.filter((sub) => optedOut.has(sub)).map((sub) => ({ keycloak_sub: sub, findable_by_name: false }));
        return { docs, totalDocs: docs.length };
    },
    findByID: async () => ({}),
};
mock.module('../../../backend/src/payload/index.js', {
    namedExports: { getPayloadClient: () => payloadStub }
});
const kcUsers = {}; // sub -> { id, firstName, lastName, roles }
mock.module('../../../backend/src/services/keycloakAdmin.js', {
    namedExports: {
        findUserByEmail: async (email) => Object.values(kcUsers).find((u) => u.email === email) || null,
        getKeycloakUser: async (sub) => kcUsers[sub] || null,
        kcDisplayName: () => '',
        findUsersByNamePart: async () => ({ users: [], truncated: false }),
        findUsersByFirstAndLast: async () => [],
        getUserAccountState: async (sub) => (kcUsers[sub]
            ? { exists: true, enabled: true, realmRoles: kcUsers[sub].roles, notBefore: 0 }
            : { exists: false, enabled: false, realmRoles: [], notBefore: 0 }),
    }
});
mock.module('../../../backend/src/services/caseGroupAccess.js', {
    namedExports: { removeGroupFromAllCases: async () => {} }
});

// members: memberId -> { id, groupId, kcSub, canManageGroup }
const store = { members: {}, calls: { update: [], remove: [], add: [] } };
mock.module('../../../backend/src/services/groupStore.js', {
    namedExports: {
        listGroups: async () => [],
        getGroup: async (id) => ({ id, members: Object.values(store.members).filter((m) => m.groupId === id) }),
        createGroup: async () => ({}),
        updateGroup: async () => ({}),
        deleteGroup: async () => {},
        addGroupMember: async (groupId, kcSub) => { store.calls.add.push({ groupId, kcSub }); return { id: 'm-new', groupId, kcSub }; },
        removeGroupMember: async (id) => { store.calls.remove.push(id); },
        updateGroupMember: async (id, patch) => {
            store.calls.update.push({ id, patch });
            return { ...store.members[id], ...patch };
        },
        getGroupMemberById: async (id) => store.members[id] || null,
        getGroupsForUser: async (kcSub) => Object.values(store.members)
            .filter((m) => m.kcSub === kcSub)
            .map((m) => ({ group: { id: m.groupId }, canManageGroup: m.canManageGroup }))
    }
});

const groupRoutes = (await import('../../../backend/src/routes/groups.js')).default;

function makeApp() {
    const routes = [];
    const register = (method) => (path, ...handlers) => {
        const keys = [];
        const pattern = path.replace(/:([^/]+)/g, (_, k) => { keys.push(k); return '([^/]+)'; });
        routes.push({ method, re: new RegExp(`^${pattern}$`), keys, handlers });
    };
    return {
        routes,
        get: register('GET'), post: register('POST'), put: register('PUT'),
        patch: register('PATCH'), delete: register('DELETE')
    };
}

function dispatch(app, method, path, { user, body } = {}) {
    const route = app.routes.find((r) => r.method === method && r.re.test(path));
    if (!route) throw new Error(`no route for ${method} ${path}`);
    const m = route.re.exec(path);
    const params = {};
    route.keys.forEach((k, i) => { params[k] = m[i + 1]; });
    const req = { params, query: {}, body: body || {}, user, path, method };
    return new Promise((resolve) => {
        const res = {
            _status: 200,
            status(code) { this._status = code; return this; },
            set() { return this; },
            json(b) { resolve({ status: this._status, body: b }); }
        };
        let i = 0;
        const next = (err) => {
            if (err) return resolve({ error: err });
            const handler = route.handlers[i++];
            if (!handler) return resolve({ error: new Error('no handler responded') });
            handler(req, res, next);
        };
        next();
    });
}

const app = makeApp();
groupRoutes(app);

// Mallory manages her own group "own"; she is a plain member of "target", where Alice manages.
const MALLORY = { id: 'u-m', role: 'user', keycloakSub: 'kc-mallory' };
const ORG_ADMIN = { id: 'u-o', role: 'org-admin', keycloakSub: 'kc-org' };

test.beforeEach(() => {
    store.members = {
        10: { id: '10', groupId: 'own', kcSub: 'kc-mallory', canManageGroup: true },
        20: { id: '20', groupId: 'target', kcSub: 'kc-mallory', canManageGroup: false },
        21: { id: '21', groupId: 'target', kcSub: 'kc-alice', canManageGroup: true },
        11: { id: '11', groupId: 'own', kcSub: 'kc-bob', canManageGroup: false }
    };
    store.calls = { update: [], remove: [], add: [] };
    optedOut.clear();
});

test('a manager cannot promote a membership that belongs to another group', async () => {
    const r = await dispatch(app, 'PATCH', '/api/my-groups/own/members/20', {
        user: MALLORY, body: { canManageGroup: true }
    });
    assert.equal(r.error?.statusCode, 404);
    assert.deepEqual(store.calls.update, []);
});

test('a manager cannot remove a membership that belongs to another group', async () => {
    const r = await dispatch(app, 'DELETE', '/api/my-groups/own/members/21', { user: MALLORY });
    assert.equal(r.error?.statusCode, 404);
    assert.deepEqual(store.calls.remove, []);
});

test('a manager can still update and remove members of their own group', async () => {
    const up = await dispatch(app, 'PATCH', '/api/my-groups/own/members/11', {
        user: MALLORY, body: { canManageGroup: true }
    });
    assert.equal(up.status, 200);
    assert.deepEqual(store.calls.update, [{ id: '11', patch: { canManageGroup: true } }]);

    const del = await dispatch(app, 'DELETE', '/api/my-groups/own/members/11', { user: MALLORY });
    assert.equal(del.status, 200);
    assert.deepEqual(store.calls.remove, ['11']);
});

test("the string 'false' revokes manage rights instead of granting them", async () => {
    store.members[11].canManageGroup = true;
    await dispatch(app, 'PATCH', '/api/my-groups/own/members/11', {
        user: MALLORY, body: { canManageGroup: 'false' }
    });
    assert.deepEqual(store.calls.update, [{ id: '11', patch: { canManageGroup: false } }]);
});

test('admin member routes also require the membership to be in the named group', async () => {
    const up = await dispatch(app, 'PATCH', '/api/admin/groups/own/members/21', {
        user: ORG_ADMIN, body: { canManageGroup: false }
    });
    assert.equal(up.error?.statusCode, 404);
    const del = await dispatch(app, 'DELETE', '/api/admin/groups/own/members/21', { user: ORG_ADMIN });
    assert.equal(del.error?.statusCode, 404);
    assert.deepEqual(store.calls.update, []);
    assert.deepEqual(store.calls.remove, []);
});

test('a group manager can add someone found by name, by account id, but only an approved account', async () => {
    kcUsers['kc-found'] = { id: 'kc-found', firstName: 'Fran', lastName: 'Found', roles: ['app-user'] };
    kcUsers['kc-waiting'] = { id: 'kc-waiting', firstName: 'Wes', lastName: 'Waiting', roles: [] };

    const ok = await dispatch(app, 'POST', '/api/my-groups/own/members', { user: MALLORY, body: { userId: 'kc-found' } });
    assert.equal(ok.status, 201);
    const waiting = await dispatch(app, 'POST', '/api/my-groups/own/members', { user: MALLORY, body: { userId: 'kc-waiting' } });
    assert.equal(waiting.error.statusCode, 404);
    assert.deepEqual(store.calls.add, [{ groupId: 'own', kcSub: 'kc-found' }]);
});

test('group member lists show emails only to platform admins and to each person themselves', async () => {
    kcUsers['kc-mallory'] = { id: 'kc-mallory', firstName: 'Mallory', lastName: 'M', email: 'mallory@example.org', username: 'mallory@example.org', roles: ['app-user'] };
    kcUsers['kc-bob'] = { id: 'kc-bob', firstName: 'Robert', lastName: 'B', preferredName: 'Dr. Bob', email: 'bob@example.org', username: 'bob@example.org', roles: ['app-user'] };

    const asMember = await dispatch(app, 'GET', '/api/my-groups/own/members', { user: MALLORY });
    const bySub = Object.fromEntries(asMember.body.data.map((m) => [m.kcSub, m]));
    assert.equal(bySub['kc-mallory'].email, 'mallory@example.org');
    assert.equal(bySub['kc-bob'].email, undefined);
    assert.equal(bySub['kc-bob'].username, undefined);
    assert.equal(bySub['kc-bob'].displayName, 'Dr. Bob');

    const asAdmin = await dispatch(app, 'GET', '/api/admin/groups/own', { user: ORG_ADMIN });
    const bob = asAdmin.body.data.members.find((m) => m.kcSub === 'kc-bob');
    assert.equal(bob.email, 'bob@example.org');
});

test('someone found by email can be added even before their account is approved, as before', async () => {
    kcUsers['kc-invited'] = { id: 'kc-invited', email: 'invited@x.org', firstName: 'Ivy', lastName: 'Invited', roles: [] };
    const byEmail = await dispatch(app, 'POST', '/api/my-groups/own/members', { user: MALLORY, body: { email: 'invited@x.org' } });
    assert.equal(byEmail.status, 201);
    assert.deepEqual(store.calls.add, [{ groupId: 'own', kcSub: 'kc-invited' }]);
});

test('adds by email are limited per person; adds by account id (found by name) are not', async () => {
    kcUsers['kc-found'] = { id: 'kc-found', firstName: 'Fran', lastName: 'Found', email: 'found@x.org', roles: ['app-user'] };
    const manager = { id: 'u-lim', role: 'org-admin', keycloakSub: 'kc-group-limit' };
    for (let i = 0; i < 10; i++) {
        const ok = await dispatch(app, 'POST', '/api/admin/groups/own/members', { user: manager, body: { email: 'found@x.org' } });
        assert.equal(ok.status, 201);
    }
    const byId = await dispatch(app, 'POST', '/api/admin/groups/own/members', { user: manager, body: { userId: 'kc-found' } });
    assert.equal(byId.status, 201);
    const warn = mock.method(console, 'warn', () => {});
    try {
        const limited = await dispatch(app, 'POST', '/api/admin/groups/own/members', { user: manager, body: { email: 'found@x.org' } });
        assert.equal(limited.error.statusCode, 429);
    } finally {
        warn.mock.restore();
    }
});

// --------------------------------------------------------------------------
// Sweeps: the two privacy rules across every group route (notes/user-search-design.md).
// A route added later that returns people, or adds them by id, belongs in these lists.
// --------------------------------------------------------------------------

const withEmail = (sub, firstName) => ({ id: sub, firstName, lastName: 'Test', email: `${sub}@secret.example`, username: `${sub}@secret.example`, roles: ['app-user'] });

test('sweep: no group route shows a member the email of anyone else', async () => {
    for (const [sub, name] of [['kc-mallory', 'Mallory'], ['kc-bob', 'Bob'], ['kc-alice', 'Alice'], ['kc-new', 'Nina']]) {
        kcUsers[sub] = withEmail(sub, name);
    }
    const routes = [
        ['members', 'GET', '/api/my-groups/own/members'],
        ['group detail', 'GET', '/api/my-groups/own'],
        ['add by id', 'POST', '/api/my-groups/own/members', { userId: 'kc-new' }],
        ['change permission', 'PATCH', '/api/my-groups/own/members/11', { canManageGroup: true }],
    ];
    for (const [label, method, path, body] of routes) {
        const res = await dispatch(app, method, path, { user: MALLORY, body });
        assert.ok(!res.error, `${label}: ${res.error?.message}`);
        const found = JSON.stringify(res.body).match(/[\w.-]+@secret\.example/g) || [];
        assert.deepEqual(found.filter((e) => e !== 'kc-mallory@secret.example'), [], label);
    }
});

test('sweep: no group route lets a member add someone by id who name search could not have returned', async () => {
    const cannotBeAdded = {
        'opted out of name search': (sub) => { kcUsers[sub] = withEmail(sub, 'Hidden'); optedOut.add(sub); },
        'awaiting approval': (sub) => { kcUsers[sub] = { ...withEmail(sub, 'Waiting'), roles: [] }; },
        'unknown': () => {},
    };
    for (const [why, setUp] of Object.entries(cannotBeAdded)) {
        const sub = `kc-sweep-${why.replace(/\W+/g, '-')}`;
        setUp(sub);
        const res = await dispatch(app, 'POST', '/api/my-groups/own/members', { user: MALLORY, body: { userId: sub } });
        assert.equal(res.error?.statusCode, 404, why);
        assert.deepEqual(store.calls.add.filter((c) => c.kcSub === sub), [], why);
    }
});
