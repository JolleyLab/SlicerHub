import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Seat folders live under <cwd>/data/slicer-gui (slicerGui/paths.js): work in a temporary one.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-file-'));
const startDir = process.cwd();
process.chdir(root);
const { stageCachedFileForSlicerGui, emptySeatFolder, listSeatWork } = await import('../../../backend/src/slicerGui/stageFile.js');

test.after(() => {
    process.chdir(startDir);
    fs.rmSync(root, { recursive: true, force: true });
});

const source = path.join(root, 'heart.mrb');
fs.writeFileSync(source, 'scene');
const readRequest = (seat = 1) => JSON.parse(fs.readFileSync(
    path.join(root, 'data', 'slicer-gui', 'users', 'u1', `seat${seat}`, '.open-request.json'), 'utf8',
));
const stage = (options) => stageCachedFileForSlicerGui({ sourcePath: source, stagedKey: 'pl-1', fileName: 'heart.mrb', launcherUserId: 'u1', ...options });

test("the open request carries a workflow's start module for the seat to select", async () => {
    await stage({ startModule: 'SegmentEditor' });
    const request = readRequest();
    assert.equal(request.startModule, 'SegmentEditor');
    assert.equal(request.useSimplifiedViewer, false);
});

test('with no start module, the request has none; Simplified still uses its own flag', async () => {
    await stage({ useSimplifiedViewer: true });
    const request = readRequest();
    assert.equal('startModule' in request, false);
    assert.equal(request.useSimplifiedViewer, true);
});

test('an attachment whose file is missing from disk is a 404 the person can read', async () => {
    await assert.rejects(stage({ sourcePath: path.join(root, 'gone.mrb') }), (err) => {
        assert.equal(err.statusCode, 404);
        assert.equal(err.messageKey, 'file.missing_on_server');
        assert.match(err.message, /missing from the server/);
        return true;
    });
});

test("the seat's work: copies changed in Slicer and files saved under other names, not unchanged copies", async () => {
    const dir = path.join(root, 'data', 'slicer-gui', 'users', 'u2', 'seat1');
    const open = (id) => stage({ launcherUserId: 'u2', stagedKey: `pl-${id}` });
    for (const id of [1, 2, 3]) await open(id);
    assert.deepEqual(listSeatWork('u2', 1), { count: 0, files: [] });

    fs.writeFileSync(path.join(dir, 'pl-2-heart.mrb'), 'a longer scene, saved over');
    fs.writeFileSync(path.join(dir, 'pl-3-heart.mrb'), 'SCENE'); // same size, later
    fs.utimesSync(path.join(dir, 'pl-3-heart.mrb'), new Date(), new Date(Date.now() + 60_000));
    fs.writeFileSync(path.join(dir, 'mine.mrb'), 'saved here');
    fs.writeFileSync(path.join(dir, 'slicer-session.log'), 'log');
    fs.writeFileSync(path.join(dir, '.scene-state.json'), '{}');
    const copy = (name) => ({ name, changedCopy: true });
    assert.deepEqual(listSeatWork('u2', 1), { count: 3, files: [copy('heart.mrb'), copy('heart.mrb'), { name: 'mine.mrb', changedCopy: false }] });
    assert.deepEqual(listSeatWork('u2', 1, { limit: 1 }), { count: 3, files: [copy('heart.mrb')] });
    assert.deepEqual(listSeatWork('never-opened', 1), { count: 0, files: [] });
});

test('reopening a file keeps a copy changed in Slicer under another name, rather than overwrite it', async () => {
    const dir = path.join(root, 'data', 'slicer-gui', 'users', 'u3', 'seat1');
    const open = () => stage({ launcherUserId: 'u3', stagedKey: 'pl-7', fileName: 'heart.seg.nrrd' });
    await open();
    fs.writeFileSync(path.join(dir, 'pl-7-heart.seg.nrrd'), 'edited in Slicer');
    await open();
    fs.writeFileSync(path.join(dir, 'pl-7-heart.seg.nrrd'), 'edited again');
    await open();
    await open(); // unchanged since: nothing to keep
    const files = fs.readdirSync(dir).filter((n) => !n.startsWith('.')).sort();
    // The prefix stays, so the copies still go if access to the case is lost (caseAccessGuard.js).
    assert.deepEqual(files, ['pl-7-heart (changed in Slicer 2).seg.nrrd', 'pl-7-heart (changed in Slicer).seg.nrrd', 'pl-7-heart.seg.nrrd']);
    assert.equal(fs.readFileSync(path.join(dir, 'pl-7-heart (changed in Slicer).seg.nrrd'), 'utf8'), 'edited in Slicer');
    assert.equal(fs.readFileSync(path.join(dir, 'pl-7-heart.seg.nrrd'), 'utf8'), 'scene'); // the case's version
    assert.deepEqual(listSeatWork('u3', 1).files.map((f) => f.name).sort(), ['heart (changed in Slicer 2).seg.nrrd', 'heart (changed in Slicer).seg.nrrd']);
});

test("a seat file that isn't a regular file, left where a copy was, is kept aside rather than read", async () => {
    const dir = path.join(root, 'data', 'slicer-gui', 'users', 'u6', 'seat1');
    fs.mkdirSync(path.join(dir, 'pl-1-heart.mrb'), { recursive: true }); // not in .staged-copies.json
    await stage({ launcherUserId: 'u6' });
    assert.ok(fs.statSync(path.join(dir, 'pl-1-heart (changed in Slicer).mrb')).isDirectory());
    assert.equal(fs.readFileSync(path.join(dir, 'pl-1-heart.mrb'), 'utf8'), 'scene');
});

test('when the seat stops, its folder is emptied: copies, work, folders and markers', async () => {
    const dir = path.join(root, 'data', 'slicer-gui', 'users', 'u4', 'seat1');
    await stage({ launcherUserId: 'u4' });
    fs.writeFileSync(path.join(dir, 'mine.mrb'), 'saved here');
    fs.mkdirSync(path.join(dir, 'exports', 'deep'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'exports', 'deep', 'seg.nrrd'), 'x');
    assert.ok(emptySeatFolder('u4', 1) >= 4);
    assert.deepEqual(fs.readdirSync(dir), []);
    assert.equal(emptySeatFolder('u4', 1), 0);
    assert.equal(emptySeatFolder('never-opened', 1), 0);
});

test('a copy from before copies were recorded, still matching the case file, is just replaced', async () => {
    const dir = path.join(root, 'data', 'slicer-gui', 'users', 'u5', 'seat1');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'pl-1-heart.mrb'), 'scene'); // same bytes, but not in .staged-copies.json
    await stage({ launcherUserId: 'u5' });
    assert.deepEqual(fs.readdirSync(dir).filter((n) => !n.startsWith('.')), ['pl-1-heart.mrb']);
    assert.deepEqual(listSeatWork('u5', 1), { count: 0, files: [] });
});
