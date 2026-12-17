import test from 'node:test';
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { mocks } from './helpers/caseRouteMocks.mjs';
import { makeApp, dispatch } from './helpers/routeHarness.mjs';
import { ADMIN, MEMBER, READER, STRANGER, seedWorkflows } from './helpers/workflowFixtures.mjs';

const replaced = [];
mock.module(new URL('../../../backend/src/slicerGui/caseAccessGuard.js', import.meta.url).href, {
    namedExports: {
        enforceCaseAccessOnAllSeats: async () => {},
        enforceCaseAccessOnHeartbeat: async () => [],
        noteFileReplaced: (oldId, newId) => { replaced.push([oldId, newId]); },
    },
});
const deletedKeys = [];
const stuckKeys = new Set();
mock.module(new URL('../../../backend/src/storage/index.js', import.meta.url).href, {
    defaultExport: {
        delete: async (key) => {
            if (stuckKeys.has(key)) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
            deletedKeys.push(key);
        },
    },
});
const { default: caseRoutes } = await import('../../../backend/src/routes/cases.js');

const app = makeApp();
caseRoutes(app);
const remove = (id, user, query) => dispatch(app, 'DELETE', `/api/cases/1/attachments/${id}`, { user, query });
const left = () => mocks.payload.rows.attachments.map((a) => a.id);

test.beforeEach(() => {
    deletedKeys.length = 0;
    replaced.length = 0;
    stuckKeys.clear();
    seedWorkflows();
    mocks.payload.rows.attachments = [
        { id: 30, case: 1, storage_key: 'caseFiles/a', uploaded_by: 'kc-member' },
        { id: 31, case: 1, storage_key: 'caseFiles/b', uploaded_by: 'kc-admin' },
        { id: 32, case: 1, storage_key: 'caseFiles/c', uploaded_by: 'kc-reader' },
        { id: 33, case: 2, storage_key: 'caseFiles/d', uploaded_by: 'kc-member' },
    ];
});

test('a collaborator removes their own file, not someone else\'s', async () => {
    assert.equal((await remove(30, MEMBER)).status, 204);
    assert.equal((await remove(31, MEMBER)).status, 403);
    assert.deepEqual(left(), [31, 32, 33]);
    assert.deepEqual(deletedKeys, ['caseFiles/a']);
});

test('a case admin removes any file of the case, but not another case\'s through it', async () => {
    assert.equal((await remove(30, ADMIN)).status, 204);
    assert.equal((await remove(33, ADMIN)).status, 404);
    assert.deepEqual(left(), [31, 32, 33]);
});

test('a save says which file took its place, if that is in the same case', async () => {
    await remove(30, ADMIN, { replacedBy: '31' });
    assert.deepEqual(replaced, [[30, 31]]);
    await remove(31, ADMIN, { replacedBy: '33' }); // another case's
    await remove(32, ADMIN);
    assert.deepEqual(replaced, [[30, 31]]);
    assert.deepEqual(left(), [33]);
});

test("a file that can't be deleted from storage keeps its record, and can be deleted later", async () => {
    stuckKeys.add('caseFiles/a');
    const res = await remove(30, ADMIN);
    assert.equal(res.status, 500);
    assert.equal(res.error.messageKey, 'file.delete_failed');
    assert.deepEqual(left(), [30, 31, 32, 33]);
    stuckKeys.clear();
    assert.equal((await remove(30, ADMIN)).status, 204);
    assert.deepEqual(left(), [31, 32, 33]);
});

test('deleting a case stops if one of its files stays, keeping that record and the case', async () => {
    stuckKeys.add('caseFiles/b');
    const removeCase = () => dispatch(app, 'DELETE', '/api/cases/1', { user: ADMIN });
    const res = await removeCase();
    assert.equal(res.error.messageKey, 'file.case_delete_failed');
    assert.deepEqual(left(), [31, 33]);
    assert.equal(mocks.payload.rows.cases.length, 1);
    stuckKeys.clear();
    assert.equal((await removeCase()).status, 204);
    assert.deepEqual(left(), [33]);
    assert.equal(mocks.payload.rows.cases.length, 0);
});

test('read-only members and strangers remove nothing, even a file they once uploaded', async () => {
    assert.equal((await remove(32, READER)).status, 403);
    assert.equal((await remove(30, STRANGER)).status, 404);
    assert.equal((await remove(30, { id: 9, role: 'user' })).status, 404);
    assert.deepEqual(left(), [30, 31, 32, 33]);
});
