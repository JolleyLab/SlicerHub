import test from 'node:test';
import assert from 'node:assert/strict';
import { mock } from 'node:test';

// routes/caseCollaborators.js is the live Payload+Keycloak collaborator/invite system (846
// lines) and, before this file, had zero test coverage. It talks directly to Payload,
// Keycloak admin, SlicerHub groups and SMTP rather than through injected dependencies, so
// those modules are replaced with controllable fakes before the route module is imported.
// requireKeycloak() in the route checks config.auth.provider === 'keycloak', so that must be
// set before config.js is first imported by anything.
process.env.AUTH_PROVIDER = 'keycloak';

let payloadClient = null;
mock.module('../../../backend/src/payload/index.js', {
    namedExports: {
        getPayloadClient: () => payloadClient,
        // Same as the real middleware, over the fake client.
        requirePayload: (req, res, next) => (payloadClient
            ? next()
            : res.status(503).json({ error: { message: 'Cases service not available' } })),
    }
});

mock.module('../../../backend/src/middleware/authMiddleware.js', {
    namedExports: { authenticateToken: (req, res, next) => next() }
});

const kc = {
    usersByEmail: {},   // email -> { id, email, ... } | undefined
    usersBySub: {},     // kcSub -> { firstName, lastName, username, email } | undefined
    collaborators: [],  // listCaseCollaborators() result
    userCaseRole: {},   // `${sub}:${caseId}` -> role | undefined (caseAccess.js fallback)
    caseRoleMap: {},    // sub -> { [caseId]: role } (pending-approval route)
    realmRoleUsers: {}, // realm role -> [{ id }]: assigned directly only, as Keycloak's /roles/{role}/users
    siteAdmins: new Set(), // subs with app-admin by any route (direct or through a group): isSiteAdminAccount
    calls: { addUserToCaseGroup: [], removeUserFromAllCaseGroups: [], createKeycloakUser: [], assignRealmRole: [], createOptions: [], sendExecuteActionsEmail: [], prepareAccountSetup: [] },
    setupEmailFails: false,
    activeAccounts: new Set(), // ids prepareAccountSetup reports as already set up
    directory: [],      // every user, for name search: { id, firstName, lastName, preferredName?, email }
    accountStates: {},  // sub -> getUserAccountState() result; default: enabled app-user
    namePartCalls: [],
};
mock.module('../../../backend/src/services/keycloakAdmin.js', {
    namedExports: {
        CASE_ROLES: ['admin', 'collaborator', 'read_only'],
        findUserByEmail: async (email) => kc.usersByEmail[email] || null,
        addUserToCaseGroup: async (userId, caseId, role) => { kc.calls.addUserToCaseGroup.push({ userId, caseId, role }); },
        removeUserFromAllCaseGroups: async (userId, caseId) => { kc.calls.removeUserFromAllCaseGroups.push({ userId, caseId }); },
        listCaseCollaborators: async () => kc.collaborators,
        createKeycloakUser: async ({ email, requiredActions = null }) => {
            kc.calls.createKeycloakUser.push(email);
            kc.calls.createOptions.push({ email, requiredActions });
            const user = { id: `kc-new-${email}`, email };
            kc.usersByEmail[email] = user;
            return user;
        },
        assignRealmRole: async (id, role) => { kc.calls.assignRealmRole.push({ id, role }); },
        sendExecuteActionsEmail: async (id, actions, opts) => {
            if (kc.setupEmailFails) throw new Error('SMTP down');
            kc.calls.sendExecuteActionsEmail.push({ id, actions, opts });
        },
        prepareAccountSetup: async (id, actions) => {
            kc.calls.prepareAccountSetup.push({ id, actions });
            return !kc.activeAccounts.has(id);
        },
        getKeycloakUser: async (sub) => kc.usersBySub[sub] || null,
        getUserCaseRoleMap: async (sub) => kc.caseRoleMap[sub] || {},
        isSiteAdminAccount: async (sub) => kc.siteAdmins.has(sub),
        getUserCaseRole: async (sub, caseId) => kc.userCaseRole[`${sub}:${caseId}`] ?? null,
        getUsersWithRealmRole: async (role) => kc.realmRoleUsers[role] || [],
        // Keycloak's firstName/lastName filters: anywhere in the name (or the whole name, with
        // exact), any case; never email.
        findUsersByNamePart: async (part, max, { exact = false } = {}) => {
            kc.namePartCalls.push(exact ? `exact:${part}` : part);
            const p = part.toLowerCase();
            const hit = (n) => (exact ? (n || '').toLowerCase() === p : (n || '').toLowerCase().includes(p));
            const users = kc.directory.filter((u) => [u.firstName, u.lastName].some(hit));
            return { users: users.slice(0, max).map((u) => ({ preferredName: '', ...u })), truncated: users.length >= max };
        },
        findUsersByFirstAndLast: async (first, last) => {
            kc.namePartCalls.push(`pair:${first}+${last}`);
            const has = (n, p) => (n || '').toLowerCase().includes(p.toLowerCase());
            return kc.directory.filter((u) => has(u.firstName, first) && has(u.lastName, last)).map((u) => ({ preferredName: '', ...u }));
        },
        getUserAccountState: async (sub) => kc.accountStates[sub] ?? { exists: true, enabled: true, realmRoles: ['app-user'], notBefore: 0 },
        kcDisplayName: (user) => {
            if (!user) return '';
            const full = [user.firstName, user.lastName].filter(Boolean).join(' ');
            return user.preferredName || full || user.username || user.email || '';
        }
    }
});

const groupAccess = {
    byCase: {},        // caseId -> [{ groupId, role }]
    roleFromGroups: {}, // `${sub}:${caseId}` -> role
    roleMapFromGroups: {}, // sub -> { [caseId]: role }
    calls: { setGroupAccessForCase: [], removeGroupAccessForCase: [] }
};
mock.module('../../../backend/src/services/caseGroupAccess.js', {
    namedExports: {
        listGroupAccessForCase: async (caseId) => groupAccess.byCase[caseId] || [],
        setGroupAccessForCase: async (caseId, groupId, role) => {
            groupAccess.calls.setGroupAccessForCase.push({ caseId, groupId, role });
            const list = (groupAccess.byCase[caseId] = groupAccess.byCase[caseId] || []);
            const existing = list.find((g) => g.groupId === groupId);
            if (existing) existing.role = role; else list.push({ groupId, role });
        },
        removeGroupAccessForCase: async (caseId, groupId) => {
            groupAccess.calls.removeGroupAccessForCase.push({ caseId, groupId });
            groupAccess.byCase[caseId] = (groupAccess.byCase[caseId] || []).filter((g) => g.groupId !== groupId);
        },
        getCaseRoleFromGroups: async (sub, caseId) => groupAccess.roleFromGroups[`${sub}:${caseId}`] ?? null,
        getCaseRoleMapFromGroups: async (sub) => groupAccess.roleMapFromGroups[sub] || {}
    }
});

const groups = {}; // groupId -> { id, name, members: [{ kcSub }] }
mock.module('../../../backend/src/services/groupStore.js', {
    namedExports: { getGroup: async (id) => groups[id] || null }
});

// An invitee account never set up is removed when its invite is rejected or expires.
const unusedAccounts = { calls: [] };
mock.module('../../../backend/src/services/inviteExpiry.js', {
    namedExports: {
        removeUnusedInviteeAccount: async (_payload, id) => { unusedAccounts.calls.push(id); return true; },
    }
});

const caseCollaboratorsRoutes = (await import('../../../backend/src/routes/caseCollaborators.js')).default;

test.beforeEach(() => {
    payloadClient = null;
    kc.usersByEmail = {};
    kc.usersBySub = {};
    kc.collaborators = [];
    kc.userCaseRole = {};
    kc.caseRoleMap = {};
    kc.realmRoleUsers = {};
    kc.siteAdmins = new Set();
    for (const k of Object.keys(kc.calls)) kc.calls[k] = [];
    kc.setupEmailFails = false;
    kc.activeAccounts = new Set();
    kc.directory = [];
    kc.accountStates = {};
    kc.namePartCalls = [];
    groupAccess.byCase = {};
    groupAccess.roleFromGroups = {};
    groupAccess.roleMapFromGroups = {};
    for (const k of Object.keys(groupAccess.calls)) groupAccess.calls[k] = [];
    for (const k of Object.keys(groups)) delete groups[k];
    unusedAccounts.calls = [];
});

// --------------------------------------------------------------------------
// Minimal Express-like harness: register real route handlers, dispatch fake
// requests through them in order, same as Express would.
// --------------------------------------------------------------------------

function makeApp() {
    const routes = [];
    const register = (method) => (path, ...handlers) => {
        const keys = [];
        const pattern = path.replace(/:([^/]+)/g, (_, k) => { keys.push(k); return '([^/]+)'; });
        routes.push({ method, re: new RegExp(`^${pattern}$`), keys, handlers });
    };
    return { routes, get: register('GET'), post: register('POST'), put: register('PUT'), delete: register('DELETE') };
}

function dispatch(app, method, path, { user, body, query } = {}) {
    const candidate = app.routes.find((r) => r.method === method && r.re.test(path));
    if (!candidate) throw new Error(`no route for ${method} ${path}`);
    const m = candidate.re.exec(path);
    const params = {};
    candidate.keys.forEach((k, i) => { params[k] = m[i + 1]; });
    const req = { params, query: query || {}, body: body || {}, user, path, method };

    return new Promise((resolve) => {
        const res = {
            _status: 200,
            _headers: {},
            status(code) { this._status = code; return this; },
            set(k, v) { this._headers[k] = v; return this; },
            json(body) { resolve({ status: this._status, body }); },
            end() { resolve({ status: this._status, body: undefined }); }
        };
        let i = 0;
        const next = (err) => {
            if (err) return resolve({ error: err });
            const handler = candidate.handlers[i++];
            if (!handler) return resolve({ error: new Error('no handler responded') });
            handler(req, res, next);
        };
        next();
    });
}

const app = makeApp();
caseCollaboratorsRoutes(app);
const call = (method, path, opts) => dispatch(app, method, path, opts);

const ADMIN_USER = { id: 1, role: 'user', keycloakSub: 'kc-admin' };
const COLLAB_USER = { id: 2, role: 'user', keycloakSub: 'kc-collab' };
const SITE_ADMIN = { id: 3, role: 'admin', keycloakSub: 'kc-site-admin' };

function makeCase(overrides = {}) {
    return { id: '1', title: 'Cardiac CT', owner_id: 'kc-admin', ...overrides };
}

function fakePayload(initial = {}) {
    const data = { cases: [], 'case-invites': [], ...initial };
    let nextId = 500;
    // Payload's `where` ANDs every top-level key by default (not just the first), on top of
    // any explicit `and`/`or` combinators — both forms are used across the real route file.
    const matches = (row, where) => {
        return Object.entries(where).every(([key, cond]) => {
            if (key === 'and') return cond.every((c) => matches(row, c));
            if (key === 'or') return cond.some((c) => matches(row, c));
            if ('equals' in cond) return String(row[key]) === String(cond.equals);
            if ('in' in cond) return cond.in.map(String).includes(String(row[key]));
            if ('exists' in cond) return (row[key] != null) === cond.exists;
            return false;
        });
    };
    return {
        rows: data,
        async findByID({ collection, id }) {
            return (data[collection] || []).find((d) => String(d.id) === String(id)) || null;
        },
        async find({ collection, where, limit, sort }) {
            let docs = where ? (data[collection] || []).filter((d) => matches(d, where)) : [...(data[collection] || [])];
            if (sort) {
                const desc = sort.startsWith('-');
                const key = desc ? sort.slice(1) : sort;
                docs = [...docs].sort((a, b) => String(a[key] ?? '').localeCompare(String(b[key] ?? '')) * (desc ? -1 : 1));
            }
            return { docs: limit ? docs.slice(0, limit) : docs, totalDocs: docs.length };
        },
        async create({ collection, data: fields }) {
            const doc = { id: nextId++, createdAt: new Date().toISOString(), ...fields };
            data[collection] = data[collection] || [];
            data[collection].push(doc);
            return doc;
        },
        async count({ collection, where }) {
            return { totalDocs: (data[collection] || []).filter((d) => matches(d, where)).length };
        },
        async update({ collection, id, data: fields }) {
            const doc = (data[collection] || []).find((d) => String(d.id) === String(id));
            if (!doc) throw new Error('not found');
            Object.assign(doc, fields);
            return doc;
        },
        async delete({ collection, id }) {
            data[collection] = (data[collection] || []).filter((d) => String(d.id) !== String(id));
        }
    };
}

// --------------------------------------------------------------------------
// requirePayload / requireKeycloak gates
// --------------------------------------------------------------------------

test('every authenticated route 503s when Payload is not configured', async () => {
    payloadClient = null;
    const res = await call('GET', '/api/cases/1/collaborators', { user: ADMIN_USER });
    assert.equal(res.status, 503);
});

// --------------------------------------------------------------------------
// The app's own invite links are gone: Keycloak's emailed link sets the account up
// --------------------------------------------------------------------------

test('the old public invite-link endpoints no longer exist', () => {
    for (const path of ['/api/cases/invites/preview', '/api/cases/invites/redeem']) {
        assert.equal(app.routes.some((r) => r.re.test(path) && r.keys.length === 0), false, path);
    }
});

// --------------------------------------------------------------------------
// GET /api/cases/lookup-user
// --------------------------------------------------------------------------

test('lookup-user 404s when no account matches', async () => {
    payloadClient = fakePayload();
    const res = await call('GET', '/api/cases/lookup-user', { user: ADMIN_USER, query: { email: 'nobody@x.org' } });
    assert.equal(res.error.statusCode, 404);
    assert.equal(res.error.messageKey, 'user_lookup.no_account');
});

test('lookup-user rejects a value with no @', async () => {
    payloadClient = fakePayload();
    const res = await call('GET', '/api/cases/lookup-user', { user: ADMIN_USER, query: { email: 'not-an-email' } });
    assert.equal(res.error.statusCode, 400);
});

test('exact email lookup is limited to 10 a minute per person', async () => {
    payloadClient = fakePayload();
    const user = { id: 40, role: 'user', keycloakSub: 'kc-email-limit' };
    for (let i = 0; i < 10; i++) {
        const ok = await call('GET', '/api/cases/lookup-user', { user, query: { email: `n${i}@x.org` } });
        assert.equal(ok.error.statusCode, 404);
    }
    const res = await call('GET', '/api/cases/lookup-user', { user, query: { email: 'n10@x.org' } });
    assert.equal(res.error.statusCode, 429);
    // Someone else's limit is separate.
    const other = await call('GET', '/api/cases/lookup-user', { user: { id: 41, role: 'user', keycloakSub: 'kc-other' }, query: { email: 'n@x.org' } });
    assert.equal(other.error.statusCode, 404);
});

// --------------------------------------------------------------------------
// GET /api/cases/search-users (find people by name)
// --------------------------------------------------------------------------

let searcherId = 100;
/** A fresh searcher per call, so these tests never run into the per-person rate limit. */
const searchAs = (name, role = 'user') => call('GET', '/api/cases/search-users', {
    user: { id: ++searcherId, role, keycloakSub: `kc-searcher-${searcherId}` }, query: { name },
});

test('name search matches the start of a first or last name, never the middle, and returns only the email domain', async () => {
    payloadClient = fakePayload();
    kc.directory = [
        { id: 'kc-anna', firstName: 'Anna', lastName: 'Lee', email: 'anna@x.org' },
        { id: 'kc-joanne', firstName: 'Joanne', lastName: 'Smith', email: 'joanne@x.org' },
        { id: 'kc-kim', firstName: 'Kim', lastName: 'Annis', preferredName: 'Dr. Kim Annis', email: 'kim@Uni.EDU' },
    ];
    const res = await searchAs('ann');
    assert.equal(res.body.hasMore, false);
    assert.deepEqual(res.body.users, [
        { id: 'kc-anna', name: 'Anna Lee', preferredName: null, domain: 'x.org', avatarUrl: null },
        { id: 'kc-kim', name: 'Kim Annis', preferredName: 'Dr. Kim Annis', domain: 'uni.edu', avatarUrl: null },
    ]);
});

test('every typed word has to start a name word, so a full name narrows the results', async () => {
    payloadClient = fakePayload();
    kc.directory = [
        { id: 'kc-anna-lee', firstName: 'Anna', lastName: 'Lee' },
        { id: 'kc-anna-ross', firstName: 'Anna', lastName: 'Ross' },
    ];
    const res = await searchAs('anna le');
    assert.deepEqual(res.body.users.map((u) => u.id), ['kc-anna-lee']);
    assert.deepEqual(kc.namePartCalls, ['anna']);
});

test('preferred names are shown but not searched', async () => {
    payloadClient = fakePayload();
    kc.directory = [{ id: 'kc-pat', firstName: 'Pat', lastName: 'Smith', preferredName: 'Dr. Zed' }];
    const res = await searchAs('zed');
    assert.deepEqual(res.body.users, []);
});

test('people who turned off "find me by name" are left out, except for platform admins', async () => {
    payloadClient = fakePayload({ 'user-preferences': [{ id: 1, keycloak_sub: 'kc-hidden', findable_by_name: false }] });
    kc.directory = [
        { id: 'kc-hidden', firstName: 'Robin', lastName: 'Hide' },
        { id: 'kc-default', firstName: 'Robin', lastName: 'Shown' },
    ];
    assert.deepEqual((await searchAs('robin')).body.users.map((u) => u.id), ['kc-default']);
    assert.deepEqual((await searchAs('robin', 'admin')).body.users.map((u) => u.id), ['kc-hidden', 'kc-default']);
    assert.deepEqual((await searchAs('robin', 'org-admin')).body.users.map((u) => u.id), ['kc-hidden', 'kc-default']);
});

test('disabled accounts and registrations awaiting approval are never found, even by admins', async () => {
    payloadClient = fakePayload();
    kc.directory = [
        { id: 'kc-ok', firstName: 'Casey', lastName: 'Active' },
        { id: 'kc-pending', firstName: 'Casey', lastName: 'Pending' },
        { id: 'kc-disabled', firstName: 'Casey', lastName: 'Gone' },
    ];
    kc.accountStates['kc-pending'] = { exists: true, enabled: true, realmRoles: ['offline_access'], notBefore: 0 };
    kc.accountStates['kc-disabled'] = { exists: true, enabled: false, realmRoles: ['app-user'], notBefore: 0 };
    assert.deepEqual((await searchAs('casey', 'admin')).body.users.map((u) => u.id), ['kc-ok']);
});

test('more than 5 matches shows the best 5 and says more match, counted after hidden people are removed', async () => {
    payloadClient = fakePayload({ 'user-preferences': [{ id: 1, keycloak_sub: 'kc-lee-5', findable_by_name: false }] });
    kc.directory = Array.from({ length: 6 }, (_, i) => ({ id: `kc-lee-${i}`, firstName: `Name${i}`, lastName: 'Leeson' }));
    // 6 match, one opted out: exactly 5 left, so nothing hints at the hidden sixth.
    const five = await searchAs('lees');
    assert.equal(five.body.hasMore, false);
    assert.equal(five.body.users.length, 5);
    // An admin can see all 6: the first 5, and more match.
    const admin = await searchAs('lees', 'admin');
    assert.equal(admin.body.hasMore, true);
    assert.deepEqual(admin.body.users.map((u) => u.id), ['kc-lee-0', 'kc-lee-1', 'kc-lee-2', 'kc-lee-3', 'kc-lee-4']);
});

test('whole-name matches come first, then alphabetical', async () => {
    payloadClient = fakePayload();
    kc.directory = [
        { id: 'kc-adam-leeson', firstName: 'Adam', lastName: 'Leeson' },
        { id: 'kc-zoe-lee', firstName: 'Zoe', lastName: 'Lee' },
        { id: 'kc-bea-leeds', firstName: 'Bea', lastName: 'Leeds' },
    ];
    const res = await searchAs('lee');
    assert.deepEqual(res.body.users.map((u) => u.id), ['kc-zoe-lee', 'kc-adam-leeson', 'kc-bea-leeds']);
});

test('when Keycloak has more than 50 partial matches, whole-name matches are still found', async () => {
    payloadClient = fakePayload();
    kc.directory = [
        ...Array.from({ length: 60 }, (_, i) => ({ id: `kc-leeson-${i}`, firstName: `A${String(i).padStart(2, '0')}`, lastName: 'Leeson' })),
        { id: 'kc-zoe-lee', firstName: 'Zoe', lastName: 'Lee' },
    ];
    const res = await searchAs('lee');
    assert.equal(res.body.users[0].id, 'kc-zoe-lee');
    assert.equal(res.body.users.length, 5);
    assert.equal(res.body.hasMore, true);
    assert.deepEqual(kc.namePartCalls, ['lee', 'exact:lee']);
});

test('someone who turned off "find me by name" cannot be added by account id, except by a platform admin', async () => {
    payloadClient = fakePayload({ cases: [makeCase()], 'user-preferences': [{ id: 1, keycloak_sub: 'kc-found', findable_by_name: false }] });
    foundByName();
    groupAccess.roleFromGroups['kc-collab:1'] = 'collaborator';
    const byCollab = await call('POST', '/api/cases/1/invites', { user: COLLAB_USER, body: { userId: 'kc-found' } });
    assert.equal(byCollab.error.statusCode, 404);
    const byAdmin = await call('POST', '/api/cases/1/invites', { user: SITE_ADMIN, body: { userId: 'kc-found', role: 'read_only' } });
    assert.equal(byAdmin.body.status, 'added');
});

test('an inactive account is skipped and the next match takes its place', async () => {
    payloadClient = fakePayload();
    kc.directory = Array.from({ length: 30 }, (_, i) => ({ id: `kc-sam-${i}`, firstName: 'Sam', lastName: `Surname${String(i).padStart(2, '0')}` }));
    kc.accountStates['kc-sam-1'] = { exists: true, enabled: false, realmRoles: ['app-user'], notBefore: 0 };
    const res = await searchAs('sam');
    assert.deepEqual(res.body.users.map((u) => u.id), ['kc-sam-0', 'kc-sam-2', 'kc-sam-3', 'kc-sam-4', 'kc-sam-5']);
    assert.equal(res.body.hasMore, true);
});

test('a short word is fine alongside one of 3 letters or more, but not on its own', async () => {
    payloadClient = fakePayload();
    kc.directory = [
        { id: 'kc-ann-wu', firstName: 'Ann', lastName: 'Wu' },
        { id: 'kc-ann-ross', firstName: 'Ann', lastName: 'Ross' },
    ];
    assert.deepEqual((await searchAs('ann wu')).body.users.map((u) => u.id), ['kc-ann-wu']);
    assert.equal((await searchAs('wu')).error.statusCode, 400);
    assert.equal((await searchAs('an wu')).error.statusCode, 400);
});

test('when Keycloak has more than 50 for the longest word, first and last name are also searched together', async () => {
    payloadClient = fakePayload();
    kc.directory = [
        ...Array.from({ length: 60 }, (_, i) => ({ id: `kc-chris-${i}`, firstName: `Christopher${i}`, lastName: 'Smith' })),
        { id: 'kc-christine', firstName: 'Christine', lastName: 'Wong' },
    ];
    // The mock returns Keycloak's first 50, which leaves Christine out.
    const res = await searchAs('christ wong');
    assert.deepEqual(res.body.users.map((u) => u.id), ['kc-christine']);
    assert.ok(kc.namePartCalls.includes('pair:christ+wong'));
});

test('"more matches" is only said when the list is full, not just because Keycloak had 50', async () => {
    payloadClient = fakePayload();
    kc.directory = [
        ...Array.from({ length: 60 }, (_, i) => ({ id: `kc-ash-${i}`, firstName: `Ashlee${i}`, lastName: 'Kathleen' })),
        { id: 'kc-lee', firstName: 'Lee', lastName: 'Park' },
    ];
    const res = await searchAs('lee');
    assert.deepEqual(res.body.users.map((u) => u.id), ['kc-lee']);
    assert.equal(res.body.hasMore, false);
});

test('wildcards and quotes are stripped, and fewer than 3 letters is rejected', async () => {
    payloadClient = fakePayload();
    kc.directory = [{ id: 'kc-anna', firstName: 'Anna', lastName: 'Lee' }];
    assert.equal((await searchAs('***')).error.statusCode, 400);
    assert.equal((await searchAs('a%')).error.statusCode, 400);
    const res = await searchAs('"an*n"');
    assert.deepEqual(res.body.users.map((u) => u.id), ['kc-anna']);
    assert.deepEqual(kc.namePartCalls, ['ann']);
});

test('name search is limited to 30 a minute per person', async () => {
    payloadClient = fakePayload();
    const user = { id: 42, role: 'user', keycloakSub: 'kc-name-limit' };
    for (let i = 0; i < 30; i++) {
        const ok = await call('GET', '/api/cases/search-users', { user, query: { name: 'nobody' } });
        assert.equal(ok.status, 200);
    }
    const warn = mock.method(console, 'warn', () => {});
    try {
        for (let i = 0; i < 3; i++) {
            const res = await call('GET', '/api/cases/search-users', { user, query: { name: 'nobody' } });
            assert.equal(res.error.statusCode, 429);
        }
        // Logged once, by account only: no search term.
        const lines = warn.mock.calls.map((c) => String(c.arguments[0])).filter((l) => l.startsWith('[rate-limit]'));
        assert.equal(lines.length, 1);
        assert.match(lines[0], /kc-name-limit/);
        assert.doesNotMatch(lines[0], /nobody/);
    } finally {
        warn.mock.restore();
    }
});

// --------------------------------------------------------------------------
// GET /api/cases/invites/pending-count and pending-approval
// --------------------------------------------------------------------------

const ORG_ADMIN = { id: 9, role: 'org-admin', keycloakSub: 'kc-some-org-admin' };
const invitesOnThreeCases = () => fakePayload({
    cases: [{ id: '1', owner_id: 'someone-else' }, { id: '2', owner_id: 'kc-admin' }, { id: '3', owner_id: 'someone-else' }],
    'case-invites': [
        { id: 1, case: '1', status: 'pending_approval', invitee_email: 'a@x.org', role: 'collaborator', inviter_id: 'kc-admin' },
        { id: 2, case: '2', status: 'pending_approval', invitee_email: 'b@x.org', role: 'collaborator', inviter_id: 'kc-admin' },
        { id: 3, case: '3', status: 'pending_approval', invitee_email: 'c@x.org', role: 'collaborator', inviter_id: 'kc-admin' },
        { id: 4, case: '2', status: 'accepted', invitee_email: 'd@x.org', role: 'collaborator', inviter_id: 'kc-admin' }
    ]
});
const pendingCount = async (user) => (await call('GET', '/api/cases/invites/pending-count', { user })).body.count;
const pendingIds = async (user) => (await call('GET', '/api/cases/invites/pending-approval', { user })).body.invites.map((i) => i.id).sort();

test("the bell's invite count covers the same cases as the list: those the user administers", async () => {
    payloadClient = invitesOnThreeCases();
    kc.caseRoleMap['kc-admin'] = { '1': 'admin' };
    assert.equal(await pendingCount(ADMIN_USER), 2);
    assert.equal(await pendingCount(COLLAB_USER), 0);
});

test('a site admin administers every case: every pending invite, in the count and the list', async () => {
    payloadClient = invitesOnThreeCases();
    assert.equal(await pendingCount(SITE_ADMIN), 3);
    assert.deepEqual(await pendingIds(SITE_ADMIN), ['1', '2', '3']);
});

test("an org admin is no case admin: only the cases their membership makes them admin of", async () => {
    payloadClient = invitesOnThreeCases();
    assert.equal(await pendingCount(ORG_ADMIN), 0);
    kc.caseRoleMap['kc-some-org-admin'] = { '3': 'admin' };
    assert.equal(await pendingCount(ORG_ADMIN), 1);
    assert.deepEqual(await pendingIds(ORG_ADMIN), ['3']);
});

test('pending-approval lists invites only for cases the requester admins (KC role, group role, or ownership)', async () => {
    payloadClient = fakePayload({
        cases: [{ id: '1', owner_id: 'someone-else' }, { id: '2', owner_id: 'kc-admin' }],
        'case-invites': [
            { id: 1, case: '1', status: 'pending_approval', invitee_email: 'a@x.org', role: 'collaborator', inviter_id: 'kc-admin' },
            { id: 2, case: '2', status: 'pending_approval', invitee_email: 'b@x.org', role: 'collaborator', inviter_id: 'kc-admin' },
            { id: 3, case: '3', status: 'pending_approval', invitee_email: 'c@x.org', role: 'collaborator', inviter_id: 'kc-admin' }
        ]
    });
    kc.caseRoleMap['kc-admin'] = { '1': 'admin' };
    const res = await call('GET', '/api/cases/invites/pending-approval', { user: ADMIN_USER });
    assert.deepEqual(res.body.invites.map((i) => i.id).sort(), ['1', '2']);
});

// --------------------------------------------------------------------------
// GET /api/cases/:id/collaborators
// --------------------------------------------------------------------------

test('GET collaborators 404s for an unknown case', async () => {
    payloadClient = fakePayload();
    const res = await call('GET', '/api/cases/404/collaborators', { user: ADMIN_USER });
    assert.equal(res.error.statusCode, 404);
});

test('to someone with no role on it, a case answers exactly as one that does not exist', async () => {
    payloadClient = fakePayload({ cases: [makeCase({ owner_id: 'someone-else' })] });
    const res = await call('GET', '/api/cases/1/collaborators', { user: COLLAB_USER });
    const missing = await call('GET', '/api/cases/404/collaborators', { user: COLLAB_USER });
    assert.equal(res.error.statusCode, 404);
    assert.deepEqual([res.error.message, res.error.messageKey], [missing.error.message, missing.error.messageKey]);
});

test('GET collaborators merges individual Keycloak collaborators with SlicerHub group collaborators', async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    kc.collaborators = [{ id: 'kc-collab', email: 'c@x.org', role: 'collaborator' }];
    groups['g1'] = { id: 'g1', name: 'Radiology Team', members: [{ kcSub: 'kc-member-1' }] };
    groupAccess.byCase['1'] = [{ groupId: 'g1', role: 'read_only' }];
    const res = await call('GET', '/api/cases/1/collaborators', { user: ADMIN_USER });
    assert.equal(res.status, 200);
    const types = res.body.collaborators.map((c) => c.type);
    assert.deepEqual(types.sort(), ['group', 'user']);
    const group = res.body.collaborators.find((c) => c.type === 'group');
    assert.equal(group.id, 'group:g1');
    assert.equal(group.displayName, 'Radiology Team');
    assert.equal(group.role, 'read_only');
});

function groupWithMixedMembers() {
    groups['g1'] = { id: 'g1', name: 'Students', members: [
        { kcSub: 'kc-manager', canManageGroup: true },
        { kcSub: 'kc-orgadmin' },
        { kcSub: 'kc-sharer' },
        { kcSub: 'kc-private' },
    ] };
    groupAccess.byCase['1'] = [{ groupId: 'g1', role: 'read_only' }];
    kc.realmRoleUsers['app-org-admin'] = [{ id: 'kc-orgadmin' }];
    kc.usersBySub['kc-manager'] = { firstName: 'Mo', lastName: 'Manager', email: 'mo@x.org' };
    kc.usersBySub['kc-orgadmin'] = { firstName: 'Olu', lastName: 'Org', email: 'olu@x.org' };
    kc.usersBySub['kc-sharer'] = { preferredName: 'Sam', firstName: 'Samantha', email: 'sam@x.org' };
    kc.usersBySub['kc-private'] = { firstName: 'Pat', lastName: 'Private', email: 'pat@x.org' };
}

test('a case admin sees only group managers, org/site admins and members findable by name — never emails', async () => {
    payloadClient = fakePayload({
        cases: [makeCase()],
        'user-preferences': [
            { id: 1, keycloak_sub: 'kc-sharer', findable_by_name: true },
            { id: 2, keycloak_sub: 'kc-private', findable_by_name: false },
        ]
    });
    groupWithMixedMembers();
    const res = await call('GET', '/api/cases/1/collaborators', { user: ADMIN_USER });
    const group = res.body.collaborators.find((c) => c.type === 'group');
    assert.deepEqual(group.members, [
        { id: 'kc-manager', displayName: 'Mo Manager' },
        { id: 'kc-orgadmin', displayName: 'Olu Org' },
        { id: 'kc-sharer', displayName: 'Sam' },
    ]);
    assert.equal(group.hiddenMemberCount, 1);
    assert.equal(group.memberCount, 4);
});

test('a group member who never saved preferences is findable by default, so a case admin sees their name', async () => {
    payloadClient = fakePayload({
        cases: [makeCase()],
        'user-preferences': [{ id: 2, keycloak_sub: 'kc-private', findable_by_name: false }],
    });
    groupWithMixedMembers();
    groups['g1'].members.push({ kcSub: 'kc-newcomer' });
    kc.usersBySub['kc-newcomer'] = { firstName: 'Nia', lastName: 'New', email: 'nia@x.org' };
    const res = await call('GET', '/api/cases/1/collaborators', { user: ADMIN_USER });
    const group = res.body.collaborators.find((c) => c.type === 'group');
    assert.deepEqual(group.members.map((m) => m.id), ['kc-manager', 'kc-orgadmin', 'kc-sharer', 'kc-newcomer']);
    assert.equal(group.hiddenMemberCount, 1);
});

test('an org admin sees no case they are not in', async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    const res = await call('GET', '/api/cases/1/collaborators', { user: ORG_ADMIN });
    assert.equal(res.error.statusCode, 404);
});

test('an org admin in a case sees every group member with their email, to audit membership', async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    groupWithMixedMembers();
    groupAccess.roleFromGroups['kc-some-org-admin:1'] = 'read_only';
    const res = await call('GET', '/api/cases/1/collaborators', { user: ORG_ADMIN });
    const group = res.body.collaborators.find((c) => c.type === 'group');
    assert.equal(group.hiddenMemberCount, 0);
    assert.deepEqual(group.members.find((m) => m.id === 'kc-private'), { id: 'kc-private', displayName: 'Pat Private', email: 'pat@x.org' });
});

test('a manager of the group sees every member by name', async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    groupWithMixedMembers();
    groupAccess.roleFromGroups['kc-manager:1'] = 'read_only';
    const res = await call('GET', '/api/cases/1/collaborators', { user: { id: 8, role: 'user', keycloakSub: 'kc-manager' } });
    const group = res.body.collaborators.find((c) => c.type === 'group');
    assert.equal(group.hiddenMemberCount, 0);
    assert.equal(group.members.length, 4);
    assert.ok(group.members.every((m) => !('email' in m)));
});

test('only platform admins (and each person themselves) see emails in the member list', async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    kc.usersBySub['kc-admin'] = { email: 'owner@x.org', firstName: 'Ada', lastName: 'Lovelace' };
    kc.collaborators = [
        { id: 'kc-collab', email: 'collab@x.org', username: 'collab@x.org', firstName: 'Cy', lastName: 'Collab', displayName: 'Cy Collab', role: 'collaborator' },
        { id: 'kc-noname', email: 'noname@x.org', username: 'noname@x.org', firstName: '', lastName: '', displayName: 'noname@x.org', role: 'read_only' },
    ];
    groupAccess.roleFromGroups['kc-collab:1'] = 'collaborator';

    const asCollab = await call('GET', '/api/cases/1/collaborators', { user: COLLAB_USER });
    const [self, noName] = asCollab.body.collaborators;
    assert.equal(self.email, 'collab@x.org'); // their own
    assert.equal('email' in noName, false);
    assert.equal('username' in noName, false);
    assert.equal(noName.displayName, ''); // not the email it used to fall back to; the client labels it
    assert.equal('email' in asCollab.body.owner, false);
    assert.equal(asCollab.body.owner.displayName, 'Ada Lovelace');

    const asSiteAdmin = await call('GET', '/api/cases/1/collaborators', { user: SITE_ADMIN });
    assert.equal(asSiteAdmin.body.collaborators[1].email, 'noname@x.org');
    assert.equal(asSiteAdmin.body.owner.email, 'owner@x.org');
});

test('a case admin sees the email of a member with no name yet (an invitee); collaborators do not', async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    kc.collaborators = [{ id: 'kc-new', email: 'new@x.org', username: 'new@x.org', firstName: '', lastName: '', role: 'read_only' }];
    groupAccess.roleFromGroups['kc-collab:1'] = 'collaborator';
    const asAdmin = await call('GET', '/api/cases/1/collaborators', { user: ADMIN_USER });
    assert.equal(asAdmin.body.collaborators.find((c) => c.id === 'kc-new').email, 'new@x.org');
    const asCollab = await call('GET', '/api/cases/1/collaborators', { user: COLLAB_USER });
    const unnamed = asCollab.body.collaborators.find((c) => c.id === 'kc-new');
    assert.equal('email' in unnamed, false);
    assert.equal(unnamed.displayName, '');
});

test('saving the people list returns it without other people\'s emails, as GET does', async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    kc.collaborators = [
        { id: 'kc-collab', email: 'collab@x.org', username: 'collab@x.org', firstName: 'Cy', lastName: 'Collab', role: 'collaborator' },
    ];
    const res = await call('PUT', '/api/cases/1/collaborators', {
        user: ADMIN_USER, body: { collaborators: [{ id: 'kc-collab', role: 'collaborator' }] },
    });
    assert.equal(res.status, 200);
    const collab = res.body.collaborators.find((c) => c.id === 'kc-collab');
    assert.equal('email' in collab, false);
    assert.equal('username' in collab, false);
    assert.equal(collab.displayName, 'Cy Collab');
});

test('GET collaborators includes the owner profile shape when the case has an owner', async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    kc.usersBySub['kc-admin'] = { email: 'owner@x.org', firstName: 'Ada', lastName: 'Lovelace' };
    const res = await call('GET', '/api/cases/1/collaborators', { user: ADMIN_USER });
    assert.equal(res.body.owner.id, 'kc-admin');
    assert.equal(res.body.owner.email, 'owner@x.org');
});

// --------------------------------------------------------------------------
// GET /api/cases/:id/invites — admin sees all, collaborator sees only their own
// --------------------------------------------------------------------------

test('a collaborator only sees invites they themselves submitted; an admin sees all', async () => {
    payloadClient = fakePayload({
        cases: [makeCase()],
        'case-invites': [
            { id: 1, case: 1, status: 'pending_approval', invitee_email: 'a@x.org', role: 'collaborator', inviter_id: 'kc-admin', kind: 'existing' },
            { id: 2, case: 1, status: 'pending_approval', invitee_email: 'b@x.org', role: 'collaborator', inviter_id: 'kc-collab', kind: 'existing' }
        ]
    });
    groupAccess.roleFromGroups['kc-collab:1'] = 'collaborator';

    const asCollab = await call('GET', '/api/cases/1/invites', { user: COLLAB_USER });
    assert.deepEqual(asCollab.body.invites.map((i) => i.id), [2]);

    const asAdmin = await call('GET', '/api/cases/1/invites', { user: ADMIN_USER });
    assert.deepEqual(asAdmin.body.invites.map((i) => i.id).sort(), [1, 2]);
});

// --------------------------------------------------------------------------
// POST /api/cases/:id/invites
// --------------------------------------------------------------------------

test('a read_only member cannot submit an invite', async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    const READ_ONLY_USER = { id: 9, role: 'user', keycloakSub: 'kc-reader' };
    groupAccess.roleFromGroups['kc-reader:1'] = 'read_only';
    const res = await call('POST', '/api/cases/1/invites', { user: READ_ONLY_USER, body: { email: 'x@x.org' } });
    assert.equal(res.error.statusCode, 403);
});

test('an admin inviting a known user adds them directly, with no invite record', async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    kc.usersByEmail['known@x.org'] = { id: 'kc-known', email: 'known@x.org' };
    const res = await call('POST', '/api/cases/1/invites', { user: ADMIN_USER, body: { email: 'known@x.org', role: 'collaborator' } });
    assert.equal(res.status, 201);
    assert.equal(res.body.status, 'added');
    assert.deepEqual(kc.calls.addUserToCaseGroup[0], { userId: 'kc-known', caseId: '1', role: 'collaborator' });
    assert.equal(payloadClient.rows['case-invites'].length, 0);
});

test('an admin inviting a new email creates an account that must verify and set a password, and Keycloak emails the setup link', async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    const res = await call('POST', '/api/cases/1/invites', { user: ADMIN_USER, body: { email: 'new@x.org', role: 'read_only' } });
    assert.equal(res.status, 201);
    assert.equal(res.body.status, 'signup_invite');
    assert.equal(res.body.emailSent, true);
    assert.equal(res.body.inviteUrl, undefined); // Keycloak's link only ever goes to the invitee
    assert.deepEqual(kc.calls.createOptions[0], { email: 'new@x.org', requiredActions: ['VERIFY_EMAIL', 'UPDATE_PASSWORD'] });
    // A case admin's invite is the approval: the new account passes the approval gate.
    assert.deepEqual(kc.calls.assignRealmRole, [{ id: 'kc-new-new@x.org', role: 'app-user' }]);
    assert.deepEqual(kc.calls.addUserToCaseGroup[0], { userId: 'kc-new-new@x.org', caseId: '1', role: 'read_only' });
    assert.deepEqual(kc.calls.sendExecuteActionsEmail[0].actions, ['VERIFY_EMAIL', 'UPDATE_PASSWORD']);
    const invite = payloadClient.rows['case-invites'][0];
    assert.equal(invite.status, 'pending_signup');
    assert.equal('token_hash' in invite, false);
    assert.equal(invite.keycloak_user_id, 'kc-new-new@x.org');
    assert.ok(invite.expires_at, 'expires when the setup link does');
});

test('if Keycloak cannot send the setup email the inviter is told, without any link', async () => {
    kc.setupEmailFails = true;
    payloadClient = fakePayload({ cases: [makeCase()] });
    const original = console.warn;
    console.warn = () => {};
    try {
        const res = await call('POST', '/api/cases/1/invites', { user: ADMIN_USER, body: { email: 'new@x.org' } });
        assert.equal(res.body.emailSent, false);
        assert.ok(res.body.emailError);
        assert.equal(res.body.inviteUrl, undefined);
    } finally {
        console.warn = original;
    }
});

test('a collaborator inviting someone queues a pending_approval invite instead of acting immediately', async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    groupAccess.roleFromGroups['kc-collab:1'] = 'collaborator';
    const res = await call('POST', '/api/cases/1/invites', { user: COLLAB_USER, body: { email: 'x@x.org' } });
    assert.equal(res.status, 201);
    assert.equal(res.body.status, 'pending_approval');
    assert.equal(kc.calls.addUserToCaseGroup.length, 0);
    assert.equal(payloadClient.rows['case-invites'][0].status, 'pending_approval');
});

// Someone found by name search is invited by account id; their email is never sent back.

function foundByName() {
    kc.usersBySub['kc-found'] = { id: 'kc-found', email: 'found@x.org', firstName: 'Fran', lastName: 'Found' };
}

test('an admin can add someone found by name search, by account id', async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    foundByName();
    const res = await call('POST', '/api/cases/1/invites', { user: ADMIN_USER, body: { userId: 'kc-found', role: 'read_only' } });
    assert.equal(res.body.status, 'added');
    assert.deepEqual(kc.calls.addUserToCaseGroup[0], { userId: 'kc-found', caseId: '1', role: 'read_only' });
    assert.equal(kc.calls.createKeycloakUser.length, 0);
});

test('an account id must be an active, approved account; it never creates one', async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    foundByName();
    kc.accountStates['kc-found'] = { exists: true, enabled: true, realmRoles: [], notBefore: 0 };
    const pending = await call('POST', '/api/cases/1/invites', { user: ADMIN_USER, body: { userId: 'kc-found' } });
    assert.equal(pending.error.statusCode, 404);
    const unknown = await call('POST', '/api/cases/1/invites', { user: ADMIN_USER, body: { userId: 'kc-nobody' } });
    assert.equal(unknown.error.statusCode, 404);
    assert.equal(kc.calls.addUserToCaseGroup.length + kc.calls.createKeycloakUser.length, 0);
});

test("a collaborator's invite of someone found by name shows their name, never their email", async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    foundByName();
    groupAccess.roleFromGroups['kc-collab:1'] = 'collaborator';
    const res = await call('POST', '/api/cases/1/invites', { user: COLLAB_USER, body: { userId: 'kc-found' } });
    assert.equal(res.body.status, 'pending_approval');
    assert.deepEqual(res.body.invitee, { id: 'kc-found', name: 'Fran Found' });
    assert.equal(payloadClient.rows['case-invites'][0].keycloak_user_id, 'kc-found');

    const mine = await call('GET', '/api/cases/1/invites', { user: COLLAB_USER });
    assert.equal(mine.body.invites[0].inviteeName, 'Fran Found');
    assert.equal('inviteeEmail' in mine.body.invites[0], false);

    // The same person can't be proposed twice, however they were found.
    kc.usersByEmail['found@x.org'] = kc.usersBySub['kc-found'];
    const again = await call('POST', '/api/cases/1/invites', { user: COLLAB_USER, body: { email: 'found@x.org' } });
    assert.equal(again.error.statusCode, 409);

    // The admin's approval list names them too.
    const bell = await call('GET', '/api/cases/invites/pending-approval', { user: ADMIN_USER });
    assert.equal(bell.body.invites[0].inviteeName, 'Fran Found');
    assert.equal(bell.body.invites[0].inviteeEmail, null);
});

test('a collaborator cannot propose admin access — it is silently capped to collaborator', async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    groupAccess.roleFromGroups['kc-collab:1'] = 'collaborator';
    await call('POST', '/api/cases/1/invites', { user: COLLAB_USER, body: { email: 'x@x.org', role: 'admin' } });
    assert.equal(payloadClient.rows['case-invites'][0].role, 'collaborator');
});

test('a collaborator cannot submit a second pending invite for the same email', async () => {
    payloadClient = fakePayload({
        cases: [makeCase()],
        'case-invites': [{ id: 1, case: 1, status: 'pending_approval', invitee_email: 'x@x.org', role: 'collaborator' }]
    });
    groupAccess.roleFromGroups['kc-collab:1'] = 'collaborator';
    const res = await call('POST', '/api/cases/1/invites', { user: COLLAB_USER, body: { email: 'x@x.org' } });
    assert.equal(res.error.statusCode, 409);
    assert.equal(res.error.messageKey, 'user_lookup.invite_pending');
});

test('an invite made before the person had an account still counts when they are later invited by name', async () => {
    payloadClient = fakePayload({
        cases: [makeCase()],
        'case-invites': [{ id: 1, case: 1, status: 'pending_approval', kind: 'signup', invitee_email: 'found@x.org', keycloak_user_id: null, role: 'collaborator' }],
    });
    foundByName();
    groupAccess.roleFromGroups['kc-collab:1'] = 'collaborator';
    const res = await call('POST', '/api/cases/1/invites', { user: COLLAB_USER, body: { userId: 'kc-found' } });
    assert.equal(res.error.statusCode, 409);
    assert.equal(payloadClient.rows['case-invites'].length, 1);
});

test("a collaborator's invite by email gets the same reply whether or not the email has an account", async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    foundByName();
    kc.usersByEmail['found@x.org'] = kc.usersBySub['kc-found'];
    groupAccess.roleFromGroups['kc-collab:1'] = 'collaborator';
    const known = await call('POST', '/api/cases/1/invites', { user: COLLAB_USER, body: { email: 'found@x.org' } });
    const unknown = await call('POST', '/api/cases/1/invites', { user: COLLAB_USER, body: { email: 'nobody@x.org' } });
    assert.deepEqual(known.body, { status: 'pending_approval', invitee: { email: 'found@x.org' } });
    assert.deepEqual(unknown.body, { status: 'pending_approval', invitee: { email: 'nobody@x.org' } });
});

test('invites by email are limited to 10 a minute per person; invites by account id are not counted', async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    const inviter = { id: 60, role: 'user', keycloakSub: 'kc-invite-limit' };
    groupAccess.roleFromGroups['kc-invite-limit:1'] = 'collaborator';
    for (let i = 0; i < 10; i++) {
        const ok = await call('POST', '/api/cases/1/invites', { user: inviter, body: { email: `p${i}@x.org` } });
        assert.equal(ok.status, 201);
    }
    foundByName();
    const byId = await call('POST', '/api/cases/1/invites', { user: inviter, body: { userId: 'kc-found' } });
    assert.equal(byId.status, 201);
    const warn = mock.method(console, 'warn', () => {});
    try {
        const limited = await call('POST', '/api/cases/1/invites', { user: inviter, body: { email: 'p10@x.org' } });
        assert.equal(limited.error.statusCode, 429);
    } finally {
        warn.mock.restore();
    }
});

test('inviting the case owner is rejected — they already have admin access', async () => {
    // makeCase() defaults owner_id to ADMIN_USER's own sub, so ADMIN_USER has admin access as
    // owner; "owner@x.org" is that same owner's Keycloak account under a different email.
    payloadClient = fakePayload({ cases: [makeCase()] });
    kc.usersByEmail['owner@x.org'] = { id: 'kc-admin', email: 'owner@x.org' };
    const res = await call('POST', '/api/cases/1/invites', { user: ADMIN_USER, body: { email: 'owner@x.org' } });
    assert.equal(res.status, 409);
});

test('an invalid role is rejected before any Payload or Keycloak call', async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    const res = await call('POST', '/api/cases/1/invites', { user: ADMIN_USER, body: { email: 'x@x.org', role: 'superuser' } });
    assert.equal(res.error.statusCode, 400);
    assert.equal(kc.calls.addUserToCaseGroup.length, 0);
});

// --------------------------------------------------------------------------
// POST /api/cases/:id/group-invites
// --------------------------------------------------------------------------

test('an admin proposing a group links it to the case immediately', async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    groups['g1'] = { id: 'g1', name: 'Radiology Team', members: [{ kcSub: 'kc-admin' }] };
    const res = await call('POST', '/api/cases/1/group-invites', { user: ADMIN_USER, body: { groupId: 'g1', role: 'collaborator' } });
    assert.equal(res.status, 201);
    assert.equal(res.body.status, 'added');
    assert.deepEqual(groupAccess.calls.setGroupAccessForCase[0], { caseId: '1', groupId: 'g1', role: 'collaborator' });
});

test('a collaborator proposing a group queues it for approval instead', async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    groups['g1'] = { id: 'g1', name: 'Radiology Team', members: [{ kcSub: 'kc-collab' }] };
    groupAccess.roleFromGroups['kc-collab:1'] = 'collaborator';
    const res = await call('POST', '/api/cases/1/group-invites', { user: COLLAB_USER, body: { groupId: 'g1' } });
    assert.equal(res.body.status, 'pending_approval');
    assert.equal(groupAccess.calls.setGroupAccessForCase.length, 0);
});

test('a case admin can link a group they are not a member of', async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    groups['g1'] = { id: 'g1', name: 'Students', members: [{ kcSub: 'kc-stranger' }] };
    const res = await call('POST', '/api/cases/1/group-invites', { user: ADMIN_USER, body: { groupId: 'g1' } });
    assert.equal(res.body.status, 'added');
});

test('proposing a group that does not exist 404s', async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    const res = await call('POST', '/api/cases/1/group-invites', { user: ADMIN_USER, body: { groupId: 'ghost' } });
    assert.equal(res.error.statusCode, 404);
});

test('proposing a group that is already linked to the case is rejected', async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    groups['g1'] = { id: 'g1', name: 'Radiology Team', members: [{ kcSub: 'kc-admin' }] };
    groupAccess.byCase['1'] = [{ groupId: 'g1', role: 'read_only' }];
    const res = await call('POST', '/api/cases/1/group-invites', { user: ADMIN_USER, body: { groupId: 'g1' } });
    assert.equal(res.status, 409);
});

// --------------------------------------------------------------------------
// POST /api/cases/:id/invites/:inviteId/approve and /reject
// --------------------------------------------------------------------------

test('approving an "existing" invite adds the user directly and marks the invite accepted', async () => {
    payloadClient = fakePayload({
        cases: [makeCase()],
        'case-invites': [{ id: 1, case: '1', status: 'pending_approval', kind: 'existing', invitee_email: 'x@x.org', role: 'collaborator', keycloak_user_id: 'kc-x' }]
    });
    const res = await call('POST', '/api/cases/1/invites/1/approve', { user: ADMIN_USER });
    assert.equal(res.body.status, 'approved');
    assert.deepEqual(kc.calls.addUserToCaseGroup[0], { userId: 'kc-x', caseId: '1', role: 'collaborator' });
    assert.equal(payloadClient.rows['case-invites'][0].status, 'accepted');
});

test('approving a "group" invite links the group and marks the invite accepted', async () => {
    payloadClient = fakePayload({
        cases: [makeCase()],
        'case-invites': [{ id: 1, case: '1', status: 'pending_approval', kind: 'group', group_id: 'g1', role: 'read_only' }]
    });
    groups['g1'] = { id: 'g1', name: 'Radiology Team' };
    const res = await call('POST', '/api/cases/1/invites/1/approve', { user: ADMIN_USER });
    assert.equal(res.body.status, 'approved');
    assert.deepEqual(groupAccess.calls.setGroupAccessForCase[0], { caseId: '1', groupId: 'g1', role: 'read_only' });
});

test('approving a group invite whose group was deleted deletes the request instead of linking', async () => {
    payloadClient = fakePayload({
        cases: [makeCase()],
        'case-invites': [{ id: 1, case: '1', status: 'pending_approval', kind: 'group', group_id: 'gone', role: 'read_only' }]
    });
    const res = await call('POST', '/api/cases/1/invites/1/approve', { user: ADMIN_USER });
    assert.equal(res.status, 409);
    assert.equal(groupAccess.calls.setGroupAccessForCase.length, 0);
    assert.equal(payloadClient.rows['case-invites'].length, 0);
});

test('pending-approval includes the current members of a proposed group', async () => {
    payloadClient = fakePayload({
        cases: [makeCase()],
        'case-invites': [{ id: 1, case: '1', status: 'pending_approval', kind: 'group', group_id: 'g1', role: 'collaborator' }],
        'user-preferences': [{ id: 1, keycloak_sub: 'kc-m2', findable_by_name: false }],
    });
    groups['g1'] = { id: 'g1', name: 'Radiology Team', members: [{ kcSub: 'kc-m1', canManageGroup: true }, { kcSub: 'kc-m2' }] };
    kc.usersBySub['kc-m1'] = { firstName: 'Ada', lastName: 'Lee' };
    const res = await call('GET', '/api/cases/invites/pending-approval', { user: ADMIN_USER });
    assert.deepEqual(res.body.invites[0].groupMembers, [{ id: 'kc-m1', displayName: 'Ada Lee' }]);
    assert.equal(res.body.invites[0].groupHiddenMemberCount, 1);
});

test('approving a "signup" invite creates the account and sends Keycloak account setup, moving status to pending_signup', async () => {
    payloadClient = fakePayload({
        cases: [makeCase()],
        'case-invites': [{ id: 1, case: '1', status: 'pending_approval', kind: 'signup', invitee_email: 'new@x.org', role: 'collaborator' }]
    });
    const res = await call('POST', '/api/cases/1/invites/1/approve', { user: ADMIN_USER });
    assert.equal(res.body.status, 'signup_invite');
    assert.equal(kc.calls.sendExecuteActionsEmail.length, 1);
    assert.deepEqual(kc.calls.createOptions[0].requiredActions, ['VERIFY_EMAIL', 'UPDATE_PASSWORD']);
    assert.equal(payloadClient.rows['case-invites'][0].status, 'pending_signup');
    // Approved by the case admin, so the new account passes the approval gate.
    assert.deepEqual(kc.calls.assignRealmRole, [{ id: 'kc-new-new@x.org', role: 'app-user' }]);
});

test('approving an invite that is not pending_approval is rejected', async () => {
    payloadClient = fakePayload({
        cases: [makeCase()],
        'case-invites': [{ id: 1, case: '1', status: 'accepted', kind: 'existing', invitee_email: 'x@x.org', role: 'collaborator' }]
    });
    const res = await call('POST', '/api/cases/1/invites/1/approve', { user: ADMIN_USER });
    assert.equal(res.status, 409);
});

test('only a case admin can approve an invite', async () => {
    payloadClient = fakePayload({
        cases: [makeCase()],
        'case-invites': [{ id: 1, case: '1', status: 'pending_approval', kind: 'existing', invitee_email: 'x@x.org', role: 'collaborator' }]
    });
    groupAccess.roleFromGroups['kc-collab:1'] = 'collaborator';
    const res = await call('POST', '/api/cases/1/invites/1/approve', { user: COLLAB_USER });
    assert.equal(res.error.statusCode, 403);
});

test('rejecting a pending_signup invite revokes the Keycloak group membership it was already given', async () => {
    payloadClient = fakePayload({
        cases: [makeCase()],
        'case-invites': [{ id: 1, case: '1', status: 'pending_signup', kind: 'signup', invitee_email: 'x@x.org', role: 'collaborator', keycloak_user_id: 'kc-x' }]
    });
    const res = await call('POST', '/api/cases/1/invites/1/reject', { user: ADMIN_USER });
    assert.equal(res.body.status, 'rejected');
    assert.deepEqual(kc.calls.removeUserFromAllCaseGroups[0], { userId: 'kc-x', caseId: '1' });
    assert.equal(payloadClient.rows['case-invites'][0].status, 'rejected');
    // The account made for this invite goes too, if it was never set up.
    assert.deepEqual(unusedAccounts.calls, ['kc-x']);
});

test('rejecting a pending_approval invite does not touch Keycloak group membership (none was granted yet)', async () => {
    payloadClient = fakePayload({
        cases: [makeCase()],
        'case-invites': [{ id: 1, case: '1', status: 'pending_approval', kind: 'existing', invitee_email: 'x@x.org', role: 'collaborator', keycloak_user_id: 'kc-x' }]
    });
    await call('POST', '/api/cases/1/invites/1/reject', { user: ADMIN_USER });
    assert.equal(kc.calls.removeUserFromAllCaseGroups.length, 0);
    assert.deepEqual(unusedAccounts.calls, []);
});

// --------------------------------------------------------------------------
// PUT /api/cases/:id/collaborators (bulk reconcile)
// --------------------------------------------------------------------------

test('bulk update changes roles and removes ones no longer listed', async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    kc.collaborators = [
        { id: 'kc-keep-same-role', role: 'collaborator' },
        { id: 'kc-change-role', role: 'read_only' },
        { id: 'kc-remove-me', role: 'collaborator' }
    ];
    const res = await call('PUT', '/api/cases/1/collaborators', {
        user: ADMIN_USER,
        body: { collaborators: [
            { id: 'kc-keep-same-role', role: 'collaborator' },
            { id: 'kc-change-role', role: 'admin' }
        ] }
    });
    assert.equal(res.status, 200);
    assert.deepEqual(kc.calls.removeUserFromAllCaseGroups.map((c) => c.userId), ['kc-remove-me']);
    assert.deepEqual(kc.calls.addUserToCaseGroup.map((c) => c.userId), ['kc-change-role']);
    // Unchanged role must not trigger a redundant group write.
    assert.ok(!kc.calls.addUserToCaseGroup.some((c) => c.userId === 'kc-keep-same-role'));
});

test('saving the people list adds no one (adds go through invites): a newcomer means the list is out of date', async () => {
    payloadClient = fakePayload({ cases: [makeCase()], 'user-preferences': [{ id: 1, keycloak_sub: 'kc-hidden', findable_by_name: false }] });
    kc.collaborators = [{ id: 'kc-keep', role: 'collaborator' }];
    kc.usersBySub['kc-hidden'] = { id: 'kc-hidden', firstName: 'Hidden', lastName: 'Person' };
    kc.usersBySub['kc-removed'] = { id: 'kc-removed', firstName: 'Findable', lastName: 'Person' };
    for (const id of ['kc-hidden', 'kc-nobody', 'kc-removed']) {
        const res = await call('PUT', '/api/cases/1/collaborators', {
            user: ADMIN_USER, body: { collaborators: [{ id: 'kc-keep', role: 'admin' }, { id, role: 'collaborator' }] },
        });
        assert.equal(res.error.statusCode, 409, id); // the dialog's list is out of date
    }
    // Nothing was half applied: kc-keep's role change didn't happen either.
    assert.deepEqual(kc.calls.addUserToCaseGroup, []);
});

test('bulk update reconciles SlicerHub group entries the same way as individual users', async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    groups['g1'] = { id: 'g1', name: 'Team One' };
    groups['g2'] = { id: 'g2', name: 'Team Two', members: [{ kcSub: 'kc-admin' }] };
    groupAccess.byCase['1'] = [{ groupId: 'g1', role: 'read_only' }];
    const res = await call('PUT', '/api/cases/1/collaborators', {
        user: ADMIN_USER,
        body: { collaborators: [{ id: 'group:g2', role: 'collaborator' }] }
    });
    assert.equal(res.status, 200);
    assert.deepEqual(groupAccess.calls.removeGroupAccessForCase[0], { caseId: '1', groupId: 'g1' });
    assert.deepEqual(groupAccess.calls.setGroupAccessForCase[0], { caseId: '1', groupId: 'g2', role: 'collaborator' });
});

test('bulk update rejects an unknown group id before making any changes', async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    kc.collaborators = [{ id: 'kc-a', role: 'collaborator' }];
    const res = await call('PUT', '/api/cases/1/collaborators', {
        user: ADMIN_USER,
        body: { collaborators: [{ id: 'group:ghost', role: 'collaborator' }] }
    });
    assert.equal(res.error.statusCode, 400);
    assert.equal(kc.calls.removeUserFromAllCaseGroups.length, 0);
});

test('bulk update rejects a non-array body and an invalid role', async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    const notArray = await call('PUT', '/api/cases/1/collaborators', { user: ADMIN_USER, body: { collaborators: 'nope' } });
    assert.equal(notArray.error.statusCode, 400);
    const badRole = await call('PUT', '/api/cases/1/collaborators', { user: ADMIN_USER, body: { collaborators: [{ id: 'kc-a', role: 'superuser' }] } });
    assert.equal(badRole.error.statusCode, 400);
});

test('only a case admin can bulk-update collaborators', async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    groupAccess.roleFromGroups['kc-collab:1'] = 'collaborator';
    const res = await call('PUT', '/api/cases/1/collaborators', { user: COLLAB_USER, body: { collaborators: [] } });
    assert.equal(res.error.statusCode, 403);
});

// --------------------------------------------------------------------------
// DELETE /api/cases/:id/collaborators/:collaboratorId
// --------------------------------------------------------------------------

test('deleting a plain id removes an individual from all case groups', async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    const res = await call('DELETE', '/api/cases/1/collaborators/kc-someone', { user: ADMIN_USER });
    assert.equal(res.status, 204);
    assert.deepEqual(kc.calls.removeUserFromAllCaseGroups[0], { userId: 'kc-someone', caseId: '1' });
    assert.equal(groupAccess.calls.removeGroupAccessForCase.length, 0);
});

test('deleting a "group:" prefixed id removes the group\'s case access, not a Keycloak user', async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    groupAccess.byCase['1'] = [{ groupId: 'g1', role: 'read_only' }];
    const res = await call('DELETE', '/api/cases/1/collaborators/group:g1', { user: ADMIN_USER });
    assert.equal(res.status, 204);
    assert.deepEqual(groupAccess.calls.removeGroupAccessForCase[0], { caseId: '1', groupId: 'g1' });
    assert.equal(kc.calls.removeUserFromAllCaseGroups.length, 0);
});

test('only a case admin can remove a collaborator', async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    groupAccess.roleFromGroups['kc-collab:1'] = 'collaborator';
    const res = await call('DELETE', '/api/cases/1/collaborators/kc-someone', { user: COLLAB_USER });
    assert.equal(res.error.statusCode, 403);
});

// ── Keycloak account setup on approval ──────────────────────────────────────────

test('approving a signup invite for an account left disabled by the old invite flow re-enables it for Keycloak setup', async () => {
    kc.usersByEmail['old@x.org'] = { id: 'kc-old', email: 'old@x.org' };
    payloadClient = fakePayload({
        cases: [makeCase()],
        'case-invites': [{ id: 1, case: '1', status: 'pending_approval', kind: 'signup', invitee_email: 'old@x.org', role: 'collaborator' }]
    });
    const res = await call('POST', '/api/cases/1/invites/1/approve', { user: ADMIN_USER });
    assert.equal(res.body.status, 'signup_invite');
    assert.deepEqual(kc.calls.prepareAccountSetup[0], { id: 'kc-old', actions: ['VERIFY_EMAIL', 'UPDATE_PASSWORD'] });
    assert.equal(kc.calls.createKeycloakUser.length, 0);
    assert.equal(kc.calls.sendExecuteActionsEmail.length, 1);
    assert.equal(payloadClient.rows['case-invites'][0].status, 'pending_signup');
});

test('approving a signup invite for someone who has since set up an account adds them, with no setup email or forced reset', async () => {
    kc.usersByEmail['now@x.org'] = { id: 'kc-active', email: 'now@x.org' };
    kc.activeAccounts.add('kc-active');
    payloadClient = fakePayload({
        cases: [makeCase()],
        'case-invites': [{ id: 1, case: '1', status: 'pending_approval', kind: 'signup', invitee_email: 'now@x.org', role: 'collaborator' }]
    });
    const res = await call('POST', '/api/cases/1/invites/1/approve', { user: ADMIN_USER });
    assert.equal(res.body.status, 'approved');
    assert.equal(kc.calls.sendExecuteActionsEmail.length, 0);
    assert.deepEqual(kc.calls.addUserToCaseGroup[0], { userId: 'kc-active', caseId: '1', role: 'collaborator' });
    assert.equal(payloadClient.rows['case-invites'][0].status, 'accepted');
});

// --------------------------------------------------------------------------
// Site admins on cases: the site_admin marker (backend utils/caseRoles.js)
// --------------------------------------------------------------------------

const FORMER_SITE_ADMIN = { id: 11, role: 'user', keycloakSub: 'kc-former' };

test('a former site admin keeps read only through their site_admin membership', async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    kc.userCaseRole['kc-former:1'] = 'site_admin';
    const res = await call('GET', '/api/cases/1/collaborators', { user: FORMER_SITE_ADMIN });
    assert.equal(res.status, 200);
    const share = await call('PUT', '/api/cases/1/collaborators', { user: FORMER_SITE_ADMIN, body: { collaborators: [] } });
    assert.equal(share.error.statusCode, 403);
});

test('the list labels site admins, and flags a former one as needing a role', async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    kc.collaborators = [
        { id: 'kc-site', role: 'site_admin' },
        { id: 'kc-site-before-marker', role: 'collaborator' },
        { id: 'kc-via-group', role: 'site_admin' },
        { id: 'kc-former', role: 'site_admin' },
        { id: 'kc-plain', role: 'collaborator' },
    ];
    // kc-via-group has app-admin through a Keycloak group, so the direct-role list leaves them out.
    kc.realmRoleUsers['app-admin'] = [{ id: 'kc-site' }, { id: 'kc-site-before-marker' }];
    kc.siteAdmins = new Set(['kc-site', 'kc-site-before-marker', 'kc-via-group']);
    const res = await call('GET', '/api/cases/1/collaborators', { user: ADMIN_USER });
    const flags = Object.fromEntries(res.body.collaborators.map((c) => [c.id, [c.siteAdmin, c.needsRole]]));
    assert.deepEqual(flags, {
        'kc-site': [true, false],
        'kc-site-before-marker': [true, false],
        'kc-via-group': [true, false],
        'kc-former': [false, true],
        'kc-plain': [false, false],
    });
});

test('saving keeps a site_admin marker as it is, never lets one be chosen, and re-shares a former site admin', async () => {
    payloadClient = fakePayload({ cases: [makeCase()] });
    kc.collaborators = [{ id: 'kc-site', role: 'site_admin' }, { id: 'kc-former', role: 'site_admin' }, { id: 'kc-plain', role: 'collaborator' }];
    const save = (collaborators) => call('PUT', '/api/cases/1/collaborators', { user: ADMIN_USER, body: { collaborators } });

    const chosen = await save([{ id: 'kc-plain', role: 'site_admin' }]);
    assert.equal(chosen.error.statusCode, 400);

    const res = await save([
        { id: 'kc-site', role: 'site_admin' },
        { id: 'kc-former', role: 'read_only' },
        { id: 'kc-plain', role: 'collaborator' },
    ]);
    assert.equal(res.status, 200);
    assert.deepEqual(kc.calls.addUserToCaseGroup, [{ userId: 'kc-former', caseId: '1', role: 'read_only' }]);
    assert.deepEqual(kc.calls.removeUserFromAllCaseGroups, []);
});

// --------------------------------------------------------------------------
// Sweeps: the two privacy rules, checked across every route rather than one at a time
// (notes/user-search-design.md). A route added later that returns people, or adds them by id,
// belongs in these lists.
// --------------------------------------------------------------------------

const SECRET = '@secret.example';
const person = (sub, firstName, lastName) =>
    ({ id: sub, firstName, lastName, email: `${sub}${SECRET}`, username: `${sub}${SECRET}` });

/** One case with an owner, collaborators, a linked group, a pending invite and a searchable directory. */
function peopleEverywhere() {
    const people = [
        person('kc-admin', 'Ada', 'Owner'), person('kc-collab', 'Cy', 'Collab'), person('kc-bea', 'Bea', 'Member'),
        person('kc-gm', 'Gil', 'Grouped'), person('kc-dan', 'Dan', 'Invited'), person('kc-eve', 'Eve', 'Newcomer'),
    ];
    for (const p of people) {
        kc.usersBySub[p.id] = p;
        kc.usersByEmail[p.email] = p;
    }
    kc.directory = people;
    kc.collaborators = [
        { ...kc.usersBySub['kc-collab'], displayName: 'Cy Collab', role: 'collaborator' },
        { ...kc.usersBySub['kc-bea'], displayName: 'Bea Member', role: 'read_only' },
    ];
    groups.g1 = { id: 'g1', name: 'Team', members: [{ kcSub: 'kc-gm' }] };
    groups.g2 = { id: 'g2', name: 'Other team', members: [{ kcSub: 'kc-eve' }] };
    groupAccess.byCase['1'] = [{ groupId: 'g1', role: 'read_only' }];
    groupAccess.roleFromGroups['kc-collab:1'] = 'collaborator';
    payloadClient = fakePayload({
        cases: [makeCase()],
        'case-invites': [{
            id: 1, case: '1', status: 'pending_approval', kind: 'existing', keycloak_user_id: 'kc-dan',
            invitee_email: `kc-dan${SECRET}`, role: 'read_only', inviter_id: 'kc-collab',
        }],
    });
}

/** No email in the response except the viewer's own. */
function assertNoOtherEmails(res, viewer, label) {
    assert.ok(!res.error, `${label}: ${res.error?.message}`);
    const found = JSON.stringify(res.body).match(/[\w.-]+@secret\.example/g) || [];
    assert.deepEqual(found.filter((e) => e !== `${viewer.keycloakSub}${SECRET}`), [], label);
}

test('sweep: no case route shows a non-platform-admin anyone else\'s email', async () => {
    // [label, viewer, method, path, options]: every case route that returns people.
    const routes = [
        ['collaborators (collaborator)', COLLAB_USER, 'GET', '/api/cases/1/collaborators'],
        ['collaborators (case admin)', ADMIN_USER, 'GET', '/api/cases/1/collaborators'],
        ['invites (collaborator)', COLLAB_USER, 'GET', '/api/cases/1/invites'],
        ['invites (case admin)', ADMIN_USER, 'GET', '/api/cases/1/invites'],
        ['pending approval (case admin)', ADMIN_USER, 'GET', '/api/cases/invites/pending-approval'],
        ['name search', COLLAB_USER, 'GET', '/api/cases/search-users', { query: { name: 'eve' } }],
        ['invite by id (collaborator)', COLLAB_USER, 'POST', '/api/cases/1/invites', { body: { userId: 'kc-eve' } }],
        ['invite by id (case admin)', ADMIN_USER, 'POST', '/api/cases/1/invites', { body: { userId: 'kc-eve', role: 'read_only' } }],
        ['save people list', ADMIN_USER, 'PUT', '/api/cases/1/collaborators', { body: { collaborators: [
            { id: 'kc-collab', role: 'collaborator' }, { id: 'kc-bea', role: 'read_only' }, { id: 'group:g1', role: 'read_only' },
        ] } }],
        ['add group (case admin)', ADMIN_USER, 'POST', '/api/cases/1/group-invites', { body: { groupId: 'g2', role: 'read_only' } }],
        ['approve invite (case admin)', ADMIN_USER, 'POST', '/api/cases/1/invites/1/approve'],
    ];
    for (const [label, viewer, method, path, options = {}] of routes) {
        peopleEverywhere();
        assertNoOtherEmails(await call(method, path, { user: viewer, ...options }), viewer, label);
    }
});

test('sweep: no case route adds someone by id who name search could not have returned', async () => {
    const cannotBeAdded = {
        'opted out of name search': (id) => {
            payloadClient.rows['user-preferences'] = [{ id: 1, keycloak_sub: id, findable_by_name: false }];
        },
        'awaiting approval': (id) => { kc.accountStates[id] = { exists: true, enabled: true, realmRoles: [], notBefore: 0 }; },
        'disabled': (id) => { kc.accountStates[id] = { exists: true, enabled: false, realmRoles: ['app-user'], notBefore: 0 }; },
        'unknown': () => {},
    };
    for (const [why, setUp] of Object.entries(cannotBeAdded)) {
        const id = why === 'unknown' ? 'kc-nobody' : 'kc-eve';
        const attempts = [
            ['invite (collaborator)', COLLAB_USER, 'POST', '/api/cases/1/invites', { userId: id }],
            ['invite (case admin)', ADMIN_USER, 'POST', '/api/cases/1/invites', { userId: id, role: 'read_only' }],
            ['save people list', ADMIN_USER, 'PUT', '/api/cases/1/collaborators', { collaborators: [{ id, role: 'read_only' }] }],
        ];
        for (const [label, viewer, method, path, body] of attempts) {
            peopleEverywhere();
            kc.accountStates = {};
            setUp(id);
            const res = await call(method, path, { user: viewer, body });
            assert.equal(res.error?.statusCode, method === 'PUT' ? 409 : 404, `${label}, ${why}`); // PUT: the list is out of date
            assert.deepEqual(kc.calls.addUserToCaseGroup.filter((c) => c.userId === id), [], `${label}, ${why}`);
            assert.equal(payloadClient.rows['case-invites'].filter((r) => r.keycloak_user_id === id).length, 0, `${label}, ${why}`);
        }
    }
});
