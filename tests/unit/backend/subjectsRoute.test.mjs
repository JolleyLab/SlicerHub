import test from 'node:test';
import assert from 'node:assert/strict';
import { mocks } from './helpers/caseRouteMocks.mjs';
import { makeApp, dispatch, fakePayload } from './helpers/routeHarness.mjs';

const { default: subjectRoutes, SUBJECT_LIST_LIMIT, ADMIN_SUBJECT_PAGE_SIZE } = await import('../../../backend/src/routes/subjects.js');
const {
    newSubjectCode, normalizeSubjectCode, canChangeSubject, canManageSubjects,
    subjectForNewCase, subjectForCreatedCase, START_NEW_SUBJECT,
} = await import('../../../backend/src/services/subjects.js');

const { default: caseRoutes } = await import('../../../backend/src/routes/cases.js');

const app = makeApp();
caseRoutes(app); // POST /api/cases (a new case's subject), GET /api/cases?subject=
subjectRoutes(app);
const call = (method, path, opts) => dispatch(app, method, path, opts);

const ADMIN = { id: 1, role: 'user', keycloakSub: 'kc-admin' };   // owns cases 1, 2 and 5
const OTHER = { id: 2, role: 'user', keycloakSub: 'kc-other' };   // owns cases 3 and 4
const MEMBER = { id: 3, role: 'user', keycloakSub: 'kc-member' }; // collaborator on case 1
const STRANGER = { id: 4, role: 'user', keycloakSub: 'kc-stranger' };
const SITE_ADMIN = { id: 5, role: 'admin', keycloakSub: 'kc-site' };

const at = (day) => `2026-12-0${day}T00:00:00.000Z`;
const CODE_RE = /^S-[0-9A-HJKMNP-TV-Z]{3}-[0-9A-HJKMNP-TV-Z]{3}$/;

// Subject 900 has cases 1 and 2 (ADMIN's) and 3 (OTHER's); subject 901 has case 4 (OTHER's); case 5 has none.
test.beforeEach(() => {
    mocks.reset(fakePayload({
        subjects: [{ id: 900, code: 'S-4F7-K2Q' }, { id: 901, code: 'S-ABC-DEF' }],
        cases: [
            { id: 1, title: 'Pre-op', owner_id: 'kc-admin', subject: 900, status: 'active', createdAt: at(1) },
            { id: 2, title: 'Post-op', owner_id: 'kc-admin', subject: 900, status: 'active', createdAt: at(2) },
            { id: 3, title: 'Elsewhere', owner_id: 'kc-other', subject: 900, status: 'active', createdAt: at(3) },
            { id: 4, title: 'Other patient', owner_id: 'kc-other', subject: 901, status: 'active', createdAt: at(4) },
            { id: 5, title: 'Unlinked', owner_id: 'kc-admin', status: 'active', createdAt: at(5) },
        ],
    }));
    mocks.caseRoles['kc-member:1'] = 'collaborator';
});

const caseRow = (id) => mocks.payload.rows.cases.find((c) => c.id === id);
const subjectIds = () => mocks.payload.rows.subjects.map((s) => s.id);
const caseIds = (res) => res.body.cases.map((c) => c.id);

// ── viewing ────────────────────────────────────────────────────────────────

test('a subject lists only the cases of it the requester can see, newest first', async () => {
    const own = await call('GET', '/api/subjects/900', { user: ADMIN });
    assert.equal(own.status, 200);
    assert.deepEqual(own.body.subject, { id: 900, code: 'S-4F7-K2Q' });
    assert.deepEqual(caseIds(own), [2, 1]); // not OTHER's case 3
    assert.equal(own.body.cases[0].myRole, 'admin');

    const member = await call('GET', '/api/subjects/900', { user: MEMBER });
    assert.deepEqual(member.body.cases.map((c) => [c.id, c.myRole]), [[1, 'collaborator']]);

    assert.deepEqual(caseIds(await call('GET', '/api/subjects/900', { user: SITE_ADMIN })), [3, 2, 1]);
});

test('a subject with none of the requester\'s cases is not found, like one that doesn\'t exist', async () => {
    for (const path of ['/api/subjects/901', '/api/subjects/999', '/api/subjects/abc']) {
        const res = await call('GET', path, { user: ADMIN });
        assert.equal(res.status, 404, path);
        assert.equal(res.error.messageKey, 'subject.not_found');
    }
    assert.equal((await call('GET', '/api/subjects/900', { user: STRANGER })).status, 404);
});

test('the list has the requester\'s subjects, with how many of their cases each has', async () => {
    const res = await call('GET', '/api/subjects', { user: ADMIN });
    assert.deepEqual(res.body, { subjects: [{ id: 900, code: 'S-4F7-K2Q', caseCount: 2 }], more: false });

    const site = await call('GET', '/api/subjects', { user: SITE_ADMIN });
    assert.deepEqual(site.body.subjects.map((s) => [s.id, s.caseCount]), [[901, 1], [900, 3]]); // by most recent case
    assert.deepEqual((await call('GET', '/api/subjects', { user: STRANGER })).body, { subjects: [], more: false });
});

test('the list can be searched by part of a code, typed loosely', async () => {
    const search = async (q) => (await call('GET', '/api/subjects', { user: SITE_ADMIN, query: { q } })).body.subjects.map((s) => s.id);
    assert.deepEqual(await search('s4f7k2q'), [900]);
    assert.deepEqual(await search('4f7 k2q'), [900]);
    assert.deepEqual(await search('abc-'), [901]);
    assert.deepEqual(await search('zzz'), []);
});

test('the list stops at its limit and says there are more', async () => {
    const subjects = Array.from({ length: SUBJECT_LIST_LIMIT + 1 }, (_, i) => ({ id: 1000 + i, code: `S-AAA-${String(i).padStart(3, '0')}` }));
    mocks.reset(fakePayload({
        subjects,
        cases: subjects.map((s, i) => ({ id: 100 + i, title: 'C', owner_id: 'kc-admin', subject: s.id, createdAt: at(1) })),
    }));
    const res = await call('GET', '/api/subjects', { user: ADMIN });
    assert.equal(res.body.subjects.length, SUBJECT_LIST_LIMIT);
    assert.equal(res.body.more, true);
});

// ── creating and linking ───────────────────────────────────────────────────

test('a case admin can start a new subject for a case; others cannot', async () => {
    const res = await call('POST', '/api/subjects', { user: ADMIN, body: { caseId: 5 } });
    assert.equal(res.status, 201);
    assert.match(res.body.subject.code, CODE_RE);
    assert.equal(caseRow(5).subject, res.body.subject.id);

    assert.equal((await call('POST', '/api/subjects', { user: MEMBER, body: { caseId: 1 } })).status, 403);
    assert.equal((await call('POST', '/api/subjects', { user: STRANGER, body: { caseId: 5 } })).status, 404);
    assert.equal((await call('POST', '/api/subjects', { user: ADMIN, body: {} })).status, 404);
});

test('a case admin can link a case to a subject they can see, and only one they can see', async () => {
    const link = (user, caseId, subjectId) => call('PUT', `/api/cases/${caseId}/subject`, { user, body: { subjectId } });
    const res = await link(ADMIN, 5, 900);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.subject, { id: 900, code: 'S-4F7-K2Q' });
    assert.equal(caseRow(5).subject, 900);

    assert.equal((await link(ADMIN, 5, 901)).status, 404); // only OTHER can see 901
    assert.equal(caseRow(5).subject, 900);
    assert.equal((await link(ADMIN, 5, undefined)).status, 400);
    assert.equal((await link(MEMBER, 1, 900)).status, 403);
    assert.equal((await link(STRANGER, 5, 900)).status, 404);
});

// ── leaving a subject ──────────────────────────────────────────────────────

test('a case admin can unlink a case; the subject is kept, even after its last case', async () => {
    const unlink = (user, caseId) => call('DELETE', `/api/cases/${caseId}/subject`, { user });
    assert.equal((await unlink(MEMBER, 1)).status, 403);
    assert.equal((await unlink(ADMIN, 1)).status, 204);
    assert.equal(caseRow(1).subject, null);

    await unlink(OTHER, 4);
    assert.deepEqual(subjectIds(), [900, 901]);
    // With no cases, no one sees it: not even the site admin.
    assert.equal((await call('GET', '/api/subjects/901', { user: SITE_ADMIN })).status, 404);
    assert.deepEqual((await call('GET', '/api/subjects', { user: OTHER })).body.subjects.map((s) => s.id), [900]);
});

test('moving the last case of a subject to another one keeps the subject it left', async () => {
    const res = await call('PUT', '/api/cases/4/subject', { user: OTHER, body: { subjectId: 900 } });
    assert.equal(res.status, 200);
    assert.equal(caseRow(4).subject, 900);
    assert.deepEqual(subjectIds(), [900, 901]);
});

test('starting a new subject for a linked case moves it and keeps the old subject', async () => {
    const res = await call('POST', '/api/subjects', { user: ADMIN, body: { caseId: 1 } });
    assert.equal(caseRow(1).subject, res.body.subject.id);
    assert.deepEqual(subjectIds(), [900, 901, res.body.subject.id]);
});

// ── telling people ─────────────────────────────────────────────────────────

/** OTHER (admin of case 3) can see case 2; MEMBER is admin of case 3 but can't see case 2. */
function shareAroundSubject900() {
    mocks.caseRoles['kc-other:2'] = 'read_only';
    mocks.caseRoles['kc-member:3'] = 'admin';
}

test('unlinking tells the admins of the subject\'s other cases who can see the case, by code only', async () => {
    shareAroundSubject900();
    await call('DELETE', '/api/cases/2/subject', { user: ADMIN });
    assert.deepEqual(mocks.notifications, [{
        userId: 'kc-other', // not MEMBER (can't see case 2), nor ADMIN (made the change)
        type: 'subject_case_left',
        title: 'A case was removed from subject S-4F7-K2Q',
        body: 'It’s no longer linked to a subject.',
        caseId: '2',
    }]);
    assert.ok(!JSON.stringify(mocks.notifications).includes('Post-op')); // never the case's title
});

test('moving a case to another subject says which, by code', async () => {
    shareAroundSubject900();
    const res = await call('POST', '/api/subjects', { user: ADMIN, body: { caseId: 2 } });
    assert.deepEqual(mocks.notifications.map((n) => [n.userId, n.body]), [
        ['kc-other', `It’s now with subject ${res.body.subject.code}.`],
    ]);
});

test('linking a case tells no one', async () => {
    shareAroundSubject900();
    await call('PUT', '/api/cases/5/subject', { user: ADMIN, body: { subjectId: 900 } });
    await call('PUT', '/api/cases/5/subject', { user: ADMIN, body: { subjectId: 900 } }); // and nor does linking it again
    assert.deepEqual(mocks.notifications, []);
});

// ── a new case's subject (POST /api/cases) ─────────────────────────────────

test('a new case can start with no subject, a new one, or one its creator can see', async () => {
    assert.equal(await subjectForNewCase({ user: ADMIN }, {}), null);
    assert.equal(await subjectForNewCase({ user: ADMIN }, { subjectId: '' }), null);

    assert.equal(await subjectForNewCase({ user: ADMIN }, { newSubject: true }), START_NEW_SUBJECT);
    assert.deepEqual(subjectIds(), [900, 901]); // nothing made until the case exists
    const existing = await subjectForNewCase({ user: ADMIN }, { subjectId: 900 });
    assert.deepEqual(existing, { id: 900, code: 'S-4F7-K2Q' });
});

test('once the case is made, a new subject is made and linked to it', async () => {
    const made = await subjectForCreatedCase(caseRow(5), START_NEW_SUBJECT, 'kc-admin');
    assert.match(made.code, CODE_RE);
    assert.equal(caseRow(5).subject, made.id);
    assert.deepEqual(await subjectForCreatedCase(caseRow(1), { id: 900, code: 'S-4F7-K2Q', merged_into: null }, 'kc-admin'), { id: 900, code: 'S-4F7-K2Q' });
    assert.equal(await subjectForCreatedCase(caseRow(1), null, 'kc-admin'), null);
});

test('a new case can\'t start with a subject its creator can\'t see, and nothing is made', async () => {
    await assert.rejects(subjectForNewCase({ user: ADMIN }, { subjectId: 901 }), (err) => err.statusCode === 404);
    await assert.rejects(subjectForNewCase({ user: STRANGER }, { subjectId: 900 }), (err) => err.statusCode === 404);
    assert.deepEqual(subjectIds(), [900, 901]);
});

test('the case list\'s canChangeSubject follows the linking rule', () => {
    assert.deepEqual(['admin', 'collaborator', 'read_only', null].map(canChangeSubject), [true, false, false, false]);
});

// ── codes ──────────────────────────────────────────────────────────────────

test('codes are random, readable and match however they are typed', () => {
    const codes = new Set(Array.from({ length: 200 }, newSubjectCode));
    assert.ok([...codes].every((c) => CODE_RE.test(c)));
    assert.ok(codes.size > 190);
    assert.equal(normalizeSubjectCode(' s-4f7-k2q '), 'S4F7K2Q');
    assert.equal(normalizeSubjectCode('S-1O0-IL1'), 'S100111'); // O, I and L read as 0 and 1
});

// ── merging duplicates ─────────────────────────────────────────────────────

const merge = (user, fromId, intoId) => call('POST', `/api/subjects/${fromId}/merge`, { user, body: { intoId } });
const mergedInto = (id) => mocks.payload.rows.subjects.find((s) => s.id === id).merged_into ?? null;

test('only site admins manage subjects (the Subjects admin page)', () => {
    assert.equal(canManageSubjects({ user: SITE_ADMIN }), true);
    for (const user of [ADMIN, OTHER, { ...OTHER, role: 'org-admin' }]) assert.equal(canManageSubjects({ user }), false);
});

test("a subject's cases say whether the requester may change their subject (and merge them away)", async () => {
    mocks.caseRoles['kc-member:2'] = 'admin';
    const res = await call('GET', '/api/subjects/900', { user: MEMBER });
    assert.deepEqual(res.body.cases.map((c) => [c.id, c.canChangeSubject]), [[2, true], [1, false]]);
});

test('only site admins can merge subjects, even case admins of every case involved', async () => {
    for (const id of [3, 4]) mocks.payload.rows.cases.find((c) => c.id === id).owner_id = 'kc-admin'; // ADMIN owns every case of both
    const res = await merge(ADMIN, 901, 900);
    assert.equal(res.status, 403);
    assert.equal(caseRow(4).subject, 901);
    assert.equal(mergedInto(901), null);
    assert.equal((await merge(OTHER, 901, 900)).status, 403);
});

test("a site admin's merge moves every case and marks the old subject", async () => {
    mocks.payload.rows.cases.find((c) => c.id === 5).subject = 901;
    const res = await merge(SITE_ADMIN, 901, 900);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { subject: { id: 900, code: 'S-4F7-K2Q' }, movedIds: [5, 4], keptVisible: 0 });
    assert.equal(caseRow(4).subject, 900);
    assert.equal(caseRow(5).subject, 900);
    assert.equal(mergedInto(901), 900);
    assert.deepEqual(subjectIds(), [900, 901]); // kept, as always
});

test('merging needs two different subjects', async () => {
    assert.equal((await merge(SITE_ADMIN, 900, 900)).status, 400);
    assert.equal((await merge(SITE_ADMIN, 900, '')).status, 400);
    assert.equal((await merge(SITE_ADMIN, 900, 999)).status, 404);
    assert.equal(caseRow(1).subject, 900);
});

test('merging tells no one: every case stays together, and the old code still finds them', async () => {
    mocks.payload.rows.cases.find((c) => c.id === 5).subject = 901;
    mocks.caseRoles['kc-other:5'] = 'read_only'; // OTHER (admin of case 4) can see case 5
    await merge(SITE_ADMIN, 901, 900);
    assert.deepEqual(mocks.notifications, []);
});

test('an old code leads to the subject it was merged into: by id, and in a search', async () => {
    await merge(SITE_ADMIN, 901, 900);
    assert.equal(mergedInto(901), 900);

    const byId = await call('GET', '/api/subjects/901', { user: OTHER });
    assert.equal(byId.status, 200);
    assert.deepEqual(byId.body.subject, { id: 900, code: 'S-4F7-K2Q' });

    const found = await call('GET', '/api/subjects', { user: OTHER, query: { q: 'abc def' } });
    assert.deepEqual(found.body.subjects, [{ id: 900, code: 'S-4F7-K2Q', caseCount: 2, mergedFrom: 'S-ABC-DEF' }]);
    // Only for someone who can see where it leads.
    assert.deepEqual((await call('GET', '/api/subjects', { user: STRANGER, query: { q: 'abc' } })).body.subjects, []);
    assert.equal((await call('GET', '/api/subjects/901', { user: STRANGER })).status, 404);

    // Linking to the old id links to where it leads.
    const link = await call('PUT', '/api/cases/5/subject', { user: ADMIN, body: { subjectId: 901 } });
    assert.deepEqual(link.body.subject, { id: 900, code: 'S-4F7-K2Q' });
});

// ── the admin list ─────────────────────────────────────────────────────────

const adminList = (user, query) => call('GET', '/api/admin/subjects', { user, query });

test('the admin list is for site admins only', async () => {
    assert.equal((await adminList(ADMIN)).status, 403);
    assert.equal((await adminList(SITE_ADMIN)).status, 200);
});

test('the admin list has every subject with cases: counts and latest case date, never titles', async () => {
    const res = await adminList(SITE_ADMIN);
    assert.deepEqual(res.body, {
        subjects: [
            { id: 901, code: 'S-ABC-DEF', caseCount: 1, latestCaseAt: at(4), mergedInto: null },
            { id: 900, code: 'S-4F7-K2Q', caseCount: 3, latestCaseAt: at(3), mergedInto: null },
        ],
        total: 2,
        hasMore: false,
    });
    assert.deepEqual((await adminList(SITE_ADMIN, { sort: 'code' })).body.subjects.map((s) => s.id), [900, 901]);
    // Unknown or inherited names fall back to the defaults.
    const odd = await adminList(SITE_ADMIN, { status: 'constructor', sort: '__proto__' });
    assert.deepEqual(odd.body.subjects.map((s) => s.id), [901, 900]);
});

test('the admin list can show subjects with no cases, and merged ones with where they went', async () => {
    mocks.payload.rows.subjects.push({ id: 902, code: 'S-EMP-TY0' });
    await merge(SITE_ADMIN, 901, 900);
    const ids = async (status) => (await adminList(SITE_ADMIN, { status })).body.subjects.map((s) => s.id);
    assert.deepEqual(await ids('active'), [900]);
    assert.deepEqual(await ids('empty'), [902]);
    assert.deepEqual(await ids('all'), [900, 901, 902]); // ones with no cases after, then by code
    const merged = (await adminList(SITE_ADMIN, { status: 'merged' })).body.subjects;
    assert.deepEqual(merged, [{ id: 901, code: 'S-ABC-DEF', caseCount: 0, latestCaseAt: null, mergedInto: { id: 900, code: 'S-4F7-K2Q' } }]);
});

test('the admin list comes in pages', async () => {
    const subjects = Array.from({ length: ADMIN_SUBJECT_PAGE_SIZE + 1 }, (_, i) => ({ id: 1000 + i, code: `S-AAA-${String(i).padStart(3, '0')}` }));
    mocks.reset(fakePayload({ subjects, cases: [] }));
    const first = await adminList(SITE_ADMIN, { status: 'all', sort: 'code' });
    assert.equal(first.body.subjects.length, ADMIN_SUBJECT_PAGE_SIZE);
    assert.equal(first.body.hasMore, true);
    const second = await adminList(SITE_ADMIN, { status: 'all', sort: 'code', page: 2 });
    assert.deepEqual(second.body.subjects.map((s) => s.id), [1000 + ADMIN_SUBJECT_PAGE_SIZE]);
    assert.equal(second.body.hasMore, false);
});

// ── through the case routes ────────────────────────────────────────────────

const newCase = (user, body) => call('POST', '/api/cases', { user, body: { title: 'New', ...body } });
/** Make the fake Payload's `method` throw for `collection` (a DB failure partway through), after `after` calls succeed. */
function failing(method, collection, { after = 0 } = {}) {
    const real = mocks.payload[method].bind(mocks.payload);
    let calls = 0;
    mocks.payload[method] = async (args) => {
        if (args.collection === collection && calls++ >= after) throw new Error(`${method} ${collection} failed`);
        return real(args);
    };
}

test('a new case can start with a new subject, made once the case exists', async () => {
    const res = await newCase(ADMIN, { newSubject: true });
    assert.equal(res.status, 201);
    assert.match(res.body.case.subject.code, CODE_RE);
    assert.equal(caseRow(res.body.case.id).subject, res.body.case.subject.id);
    assert.equal(res.body.subjectFailed, undefined);
});

test("a new case can start with a subject its creator can see, and none they can't", async () => {
    const res = await newCase(ADMIN, { subjectId: 900 });
    assert.deepEqual(res.body.case.subject, { id: 900, code: 'S-4F7-K2Q' });
    const before = mocks.payload.rows.cases.length;
    assert.equal((await newCase(ADMIN, { subjectId: 901 })).status, 404);
    assert.equal(mocks.payload.rows.cases.length, before); // no case made
});

test("if the new subject can't be made, the case is still made and says so (a retry would duplicate it)", async () => {
    failing('create', 'subjects');
    const res = await newCase(ADMIN, { newSubject: true });
    assert.equal(res.status, 201);
    assert.equal(res.body.subjectFailed, true);
    assert.equal(res.body.case.subject, null);
    assert.ok(caseRow(res.body.case.id));
    assert.deepEqual(subjectIds(), [900, 901]);
});

test('if linking the new subject fails, its code is removed rather than left unused', async () => {
    failing('update', 'cases');
    const res = await newCase(ADMIN, { newSubject: true });
    assert.equal(res.body.subjectFailed, true);
    assert.deepEqual(subjectIds(), [900, 901]);
});

test('the case list filtered by an old, merged subject gives the current one, only to those with cases of it', async () => {
    await merge(SITE_ADMIN, 901, 900);
    const own = await call('GET', '/api/cases', { user: OTHER, query: { subject: '901' } });
    assert.deepEqual(own.body.cases.map((c) => c.id).sort(), [3, 4]);
    assert.equal(own.body.meta.subject, 900);

    const none = await call('GET', '/api/cases', { user: STRANGER, query: { subject: '901' } });
    assert.deepEqual(none.body.cases, []);
    assert.equal(none.body.meta.subject, undefined);
    assert.equal((await call('GET', '/api/cases', { user: ADMIN, query: { subject: 'abc' } })).status, 404);
});

test('starting a new subject for a case removes its code if linking fails', async () => {
    failing('update', 'cases');
    const res = await call('POST', '/api/subjects', { user: ADMIN, body: { caseId: 5 } });
    assert.equal(res.status, 500);
    assert.deepEqual(subjectIds(), [900, 901]);
});

test('a merge that stops partway says how many moved, and merging again finishes it', async () => {
    mocks.payload.rows.cases.find((c) => c.id === 5).subject = 901;
    const realUpdate = mocks.payload.update;
    failing('update', 'cases', { after: 1 });
    const res = await merge(SITE_ADMIN, 901, 900);
    assert.equal(res.status, 500);
    assert.equal(res.error.messageKey, 'subject.merge_partial');
    assert.deepEqual(res.error.vars, { moved: 1, total: 2, from: 'S-ABC-DEF' });
    assert.equal(mergedInto(901), null); // not marked while it still has cases

    mocks.payload.update = realUpdate;
    const again = await merge(SITE_ADMIN, 901, 900);
    assert.equal(again.status, 200);
    assert.equal(caseRow(4).subject, 900);
    assert.equal(caseRow(5).subject, 900);
    assert.equal(mergedInto(901), 900);
});

test('two merges the opposite way at once never make a loop: the second stays unmarked', async () => {
    // While 901 merges into 900, another merge marks 900 as merged into 901 (just before the count).
    const realCount = mocks.payload.count.bind(mocks.payload);
    mocks.payload.count = async (args) => {
        mocks.payload.rows.subjects.find((s) => s.id === 900).merged_into = 901;
        return realCount(args);
    };
    await merge(SITE_ADMIN, 901, 900);
    assert.equal(caseRow(4).subject, 900);
    assert.equal(mergedInto(901), null);
});
