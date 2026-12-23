import test from 'node:test';
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mocks } from './helpers/caseRouteMocks.mjs';
import { makeApp, dispatch } from './helpers/routeHarness.mjs';
import { ADMIN, MEMBER, READER, STRANGER, seedWorkflows } from './helpers/workflowFixtures.mjs';

// Seat folders live under <cwd>/data/slicer-gui (slicerGui/paths.js): work in a temporary one.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'full-slicer-save-'));
const startDir = process.cwd();
process.chdir(root);
test.after(() => {
    process.chdir(startDir);
    fs.rmSync(root, { recursive: true, force: true });
});

const src = (p) => new URL(`../../../backend/src/${p}`, import.meta.url).href;

// The seat writes "scene" for each save asked of it, and clears its scene when reset.
const seatSaves = [];
const seat = { resets: [], resetFails: null, stopped: [], duringSave: null };
mock.module(src('slicerGui/seatRequests.js'), {
    namedExports: {
        writeSeatScene: async (userId, seatId) => {
            const scenePath = path.join(root, `.save-${seatSaves.length}.mrb`);
            fs.writeFileSync(scenePath, 'scene');
            await seat.duringSave?.();
            seatSaves.push({ userId, seatId, scenePath });
            return scenePath;
        },
        resetSeatScene: async (userId, seatId) => {
            if (seat.resetFails) throw seat.resetFails;
            seat.resets.push([userId, seatId]);
        },
        clearSeatRequests: () => {},
    },
});
mock.module(src('slicerGui/sessionManager.js'), {
    namedExports: { stopSlicerGuiSession: async ({ userId, seatId }) => { seat.stopped.push([userId, seatId]); } },
});
const stored = new Map();
mock.module(src('storage/index.js'), {
    defaultExport: {
        writeStream: async ({ key, stream }) => {
            const bytes = Buffer.concat(await stream.toArray());
            stored.set(key, bytes.toString());
            return { key, bytes: bytes.length };
        },
        delete: async (key) => { stored.delete(key); },
    },
});
const replaced = [];
mock.module(src('slicerGui/caseAccessGuard.js'), {
    namedExports: { noteFileReplaced: (oldId, newId) => { replaced.push([oldId, newId]); } },
});
mock.module(src('sessions/leaseRegistry.js'), {
    namedExports: { patchSessionMetadata: () => {} },
});

const { default: routes } = await import('../../../backend/src/routes/caseFullSlicerSave.js');
const { readLastLoadedFile, writeLastLoadedFile } = await import('../../../backend/src/slicerGui/paths.js');
const { ConflictError } = await import('../../../backend/src/utils/errors.js');

const app = makeApp();
routes(app);
const save = (id, user, body) => dispatch(app, 'POST', `/api/cases/1/attachments/${id}/full-slicer-save`, {
    user, body: { seatId: 1, saveMode: 'overwrite', name: 'heart.mrb', ...body },
});
/** The seat of `user` shows attachment `id`, as after opening it. */
const showing = (user, id) => writeLastLoadedFile(String(user.id), { fileId: `pl-${id}`, fileName: 'heart.mrb', seatId: 1 });
const attachmentIds = () => mocks.payload.rows.attachments.map((a) => a.id);

test.beforeEach(() => {
    seatSaves.length = 0;
    Object.assign(seat, { resets: [], resetFails: null, stopped: [], duringSave: null });
    replaced.length = 0;
    stored.clear();
    seedWorkflows();
    mocks.payload.rows.attachments = [
        { id: 30, case: 1, storage_key: 'caseFiles/a', original_filename: 'heart.mrb', uploaded_by: 'kc-member', open_with: 'case:7' },
        { id: 31, case: 1, storage_key: 'caseFiles/b', original_filename: 'scan.nrrd', uploaded_by: 'kc-admin' },
        { id: 33, case: 2, storage_key: 'caseFiles/d', original_filename: 'other.mrb', uploaded_by: 'kc-member' },
    ];
    for (const user of [ADMIN, MEMBER, READER, STRANGER]) showing(user, 30);
});

test('saving over their own file replaces it with the seat\'s scene, and the seat carries on with it', async () => {
    const res = await save(30, MEMBER);
    assert.equal(res.status, 201);
    const saved = res.body.attachment;
    assert.equal(res.body.replaced, true);
    assert.deepEqual(attachmentIds(), [31, 33, saved.id]);
    assert.equal(saved.original_filename, 'heart.mrb');
    assert.equal(saved.uploaded_by, 'kc-member');
    assert.equal(saved.open_with, 'case:7'); // keeps the source's default viewer
    assert.equal(saved.canOpenInSlicer, true);
    assert.match(saved.storage_key, /^caseFiles\/[0-9a-f-]{36}$/);
    assert.deepEqual([...stored.entries()], [[saved.storage_key, 'scene']]);
    assert.deepEqual(replaced, [[30, saved.id]]);
    assert.equal(readLastLoadedFile('2', 1).fileId, `pl-${saved.id}`);
    assert.equal(fs.existsSync(seatSaves[0].scenePath), false); // the seat's copy is removed
    assert.deepEqual(seatSaves.map((s) => [s.userId, s.seatId]), [['2', 1]]);
});

test("someone else's file is replaced only by a case admin; a collaborator saves a copy", async () => {
    showing(MEMBER, 31);
    assert.equal((await save(31, MEMBER)).status, 403);
    const copy = await save(31, MEMBER, { saveMode: 'saveAsNew', name: 'scan copy' });
    assert.equal(copy.status, 201);
    assert.equal(copy.body.replaced, false);
    assert.equal(copy.body.attachment.original_filename, 'scan copy.mrb');
    assert.equal(readLastLoadedFile('2', 1).fileId, 'pl-31'); // not adopted

    showing(ADMIN, 31);
    assert.equal((await save(31, ADMIN)).status, 201);
    assert.equal(attachmentIds().includes(31), false);
});

test('saving as new can move the viewer on to the new file', async () => {
    const res = await save(30, MEMBER, { saveMode: 'saveAsNew', name: 'copy.mrb', adopt: true });
    assert.equal(readLastLoadedFile('2', 1).fileId, `pl-${res.body.attachment.id}`);
    assert.equal(attachmentIds().includes(30), true);
});

test('a save that ends after another file was opened in the seat leaves that file as the one shown', async () => {
    seat.duringSave = () => showing(MEMBER, 31);
    const res = await save(30, MEMBER);
    assert.equal(res.status, 201);
    assert.equal(readLastLoadedFile('2', 1).fileId, 'pl-31');
});

test('a save that ends after the same file was opened again leaves that fresh open as what the seat shows', async () => {
    seat.duringSave = async () => {
        await new Promise((resolve) => { setTimeout(resolve, 5); }); // a later open, so a later record
        showing(MEMBER, 30);
    };
    const res = await save(30, MEMBER);
    assert.equal(res.status, 201);
    assert.equal(readLastLoadedFile('2', 1).fileId, 'pl-30'); // not the saved file, which it isn't showing
});

test('read-only members and outsiders cannot save; neither can anyone into another case', async () => {
    assert.equal((await save(30, READER)).status, 403);
    assert.equal((await save(30, STRANGER)).status, 404); // the case isn't shown to exist
    assert.equal((await save(33, ADMIN)).status, 404);
    assert.equal(seatSaves.length, 0);
});

test('only the file the seat is showing is saved', async () => {
    showing(MEMBER, 31);
    const res = await save(30, MEMBER, { saveMode: 'saveAsNew' });
    assert.equal(res.status, 400);
    assert.equal(res.error.messageKey, 'viewer.save_other_file');
    assert.equal(seatSaves.length, 0);
});

test('a save needs a mode, a name and a seat', async () => {
    assert.equal((await save(30, MEMBER, { saveMode: 'append' })).status, 400);
    assert.equal((await save(30, MEMBER, { name: '  ' })).error.messageKey, 'viewer.save_name_required');
    assert.equal((await save(30, MEMBER, { name: 'x'.repeat(260) })).error.messageKey, 'viewer.save_name_too_long');
    assert.equal((await save(30, MEMBER, { seatId: 99 })).error.messageKey, 'viewer.save_seat_missing');
    assert.equal((await save(30, MEMBER, { name: '../../etc/heart' })).body.attachment.original_filename, 'heart.mrb');
});

test("a record that can't be created leaves nothing in storage, and the old file in place", async () => {
    const create = mocks.payload.create;
    mocks.payload.create = async () => { throw new Error('database down'); };
    try {
        assert.equal((await save(30, MEMBER)).status, 500);
    } finally {
        mocks.payload.create = create;
    }
    assert.equal(stored.size, 0);
    assert.deepEqual(attachmentIds(), [30, 31, 33]);
    assert.equal(fs.existsSync(seatSaves[0].scenePath), false);
});

const discard = (user, body = { seatId: 1 }) => dispatch(app, 'POST', '/api/cases/full-slicer-discard', { user, body });
const seatDir = (user) => path.join(root, 'data', 'slicer-gui', 'users', String(user.id), 'seat1');

test("discarding empties the caller's seat folder and clears its scene, keeping it running", async () => {
    const dir = seatDir(MEMBER);
    fs.writeFileSync(path.join(dir, 'mine.mrb'), 'saved in Slicer');
    fs.writeFileSync(path.join(dir, '.slicer-ready'), '{"ready":true}');
    const res = await discard(MEMBER);
    assert.deepEqual(res.body, { reset: true });
    assert.deepEqual(seat.resets, [['2', 1]]);
    assert.deepEqual(seat.stopped, []);
    assert.deepEqual(fs.readdirSync(dir), ['.slicer-ready']); // the seat's own status stays
    assert.equal(fs.existsSync(path.join(seatDir(ADMIN), '.last-loaded.json')), true); // others' untouched
});

test("a seat that can't be cleared is stopped instead", async () => {
    seat.resetFails = new Error('seat not answering');
    const res = await discard(MEMBER);
    assert.deepEqual(res.body, { reset: false, stopped: true });
    assert.deepEqual(seat.stopped, [['2', 1]]);
});

test('a seat busy saving is left alone: nothing emptied, nothing stopped', async () => {
    const dir = seatDir(MEMBER);
    fs.writeFileSync(path.join(dir, 'mine.mrb'), 'saved in Slicer');
    seat.resetFails = ConflictError.fromKey('viewer.save_in_progress');
    const res = await discard(MEMBER);
    assert.equal(res.status, 409);
    assert.equal(res.error.messageKey, 'viewer.save_in_progress');
    assert.deepEqual(seat.stopped, []);
    assert.equal(fs.existsSync(path.join(dir, 'mine.mrb')), true);
});

test('discarding needs a seat', async () => {
    assert.equal((await discard(MEMBER, {})).error.messageKey, 'viewer.save_seat_missing');
    assert.equal(seat.resets.length, 0);
});
