import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Seat folders live under <cwd>/data/slicer-gui (slicerGui/paths.js): work in a temporary one.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-file-'));
const startDir = process.cwd();
process.chdir(root);
const { stageCachedFileForSlicerGui, removeUnchangedCopies } = await import('../../../backend/src/slicerGui/stageFile.js');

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

test('when the seat stops, unchanged copies go; changed ones and other files stay', async () => {
    const dir = path.join(root, 'data', 'slicer-gui', 'users', 'u2', 'seat1');
    const open = (id) => stage({ launcherUserId: 'u2', stagedKey: `pl-${id}` });
    for (const id of [1, 2, 3]) await open(id);
    fs.writeFileSync(path.join(dir, 'pl-2-heart.mrb'), 'a longer scene, saved over');
    fs.writeFileSync(path.join(dir, 'pl-3-heart.mrb'), 'SCENE'); // same size
    fs.utimesSync(path.join(dir, 'pl-3-heart.mrb'), new Date(), new Date(Date.now() + 60_000));
    fs.writeFileSync(path.join(dir, 'mine.mrb'), 'saved here');
    const files = () => fs.readdirSync(dir).filter((n) => !n.startsWith('.')).sort();

    assert.equal(removeUnchangedCopies('u2', 1), 1);
    assert.deepEqual(files(), ['mine.mrb', 'pl-2-heart.mrb', 'pl-3-heart.mrb']);
    assert.equal(removeUnchangedCopies('u2', 1), 0);
    assert.deepEqual(files(), ['mine.mrb', 'pl-2-heart.mrb', 'pl-3-heart.mrb']);

    await open(1); // copied again from the case
    assert.equal(fs.readFileSync(path.join(dir, 'pl-1-heart.mrb'), 'utf8'), 'scene');
    assert.equal(removeUnchangedCopies('u2', 1), 1);
    assert.equal(removeUnchangedCopies('never-opened', 1), 0);
});
