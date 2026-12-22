import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

// Seat folders live under <cwd>/data/slicer-gui (slicerGui/paths.js): work in a temporary one.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'seat-requests-'));
const startDir = process.cwd();
process.chdir(root);
const { writeSeatScene, resetSeatScene, clearSeatRequests } = await import('../../../backend/src/slicerGui/seatRequests.js');

test.after(() => {
    process.chdir(startDir);
    fs.rmSync(root, { recursive: true, force: true });
});

let nextUser = 0;
/** A running seat's folder, for a user of its own. */
function seat() {
    const userId = `u${(nextUser += 1)}`;
    const dir = path.join(root, 'data', 'slicer-gui', 'users', userId, 'seat1');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '.slicer-ready'), JSON.stringify({ ready: true }));
    const requestFile = path.join(dir, '.save-request.json');
    return {
        userId,
        dir,
        requestFile,
        /** Wait for the save request, as slicer_session.py polls for it, and claim it. */
        async claim() {
            while (!fs.existsSync(requestFile)) await sleep(10);
            const { requestId } = JSON.parse(fs.readFileSync(requestFile, 'utf8'));
            fs.rmSync(requestFile);
            return requestId;
        },
        answer(requestId, { success = true, error = null } = {}) {
            if (success) fs.writeFileSync(path.join(dir, `.save-${requestId}.mrb`), 'scene');
            fs.writeFileSync(path.join(dir, '.save-result.json'), JSON.stringify({ requestId, success, error }));
        },
    };
}

test('resolves to the scene the seat wrote for this request', async () => {
    const s = seat();
    const saving = writeSeatScene(s.userId, 1);
    const requestId = await s.claim();
    s.answer('an-older-request-id'); // a result for another request is ignored
    await sleep(50);
    s.answer(requestId);
    const written = await saving;
    assert.equal(written, path.join(s.dir, `.save-${requestId}.mrb`));
    assert.equal(fs.readFileSync(written, 'utf8'), 'scene');
});

test('a failed save is a 500 the person can read', async () => {
    const s = seat();
    const saving = writeSeatScene(s.userId, 1);
    s.answer(await s.claim(), { success: false, error: 'disk full' });
    await assert.rejects(saving, (err) => {
        assert.equal(err.statusCode, 500);
        assert.equal(err.messageKey, 'viewer.save_failed');
        return true;
    });
});

test('one save at a time per seat', async () => {
    const s = seat();
    const first = writeSeatScene(s.userId, 1);
    await assert.rejects(writeSeatScene(s.userId, 1), { statusCode: 409, messageKey: 'viewer.save_in_progress' });
    s.answer(await s.claim());
    await first;
});

test('a seat that is not running is a 409', async () => {
    const s = seat();
    fs.rmSync(path.join(s.dir, '.slicer-ready'));
    await assert.rejects(writeSeatScene(s.userId, 1), { statusCode: 409, messageKey: 'viewer.session_ended' });
    assert.equal(fs.existsSync(s.requestFile), false);
});

test('stopping the seat ends the wait and removes its saves', async () => {
    const s = seat();
    fs.writeFileSync(path.join(s.dir, '.save-left-from-before.mrb'), 'old scene');
    fs.writeFileSync(path.join(s.dir, 'mine.mrb'), 'saved here');
    const saving = writeSeatScene(s.userId, 1);
    await s.claim();
    clearSeatRequests(s.userId, 1);
    await assert.rejects(saving, { statusCode: 409, messageKey: 'viewer.session_ended' });
    assert.deepEqual(fs.readdirSync(s.dir).sort(), ['.slicer-ready', 'mine.mrb']);
});

test("a request the seat doesn't claim in time is withdrawn", async () => {
    const s = seat();
    await assert.rejects(writeSeatScene(s.userId, 1, { timeoutMs: 100 }), { statusCode: 500 });
    assert.equal(fs.existsSync(s.requestFile), false);
});

test("a saved scene is read out only if it's a plain file of its own, not a link to another", async () => {
    const { openSeatFileStream } = await import('../../../backend/src/slicerGui/seatFiles.js');
    const s = seat();
    const scene = path.join(s.dir, '.save-plain.mrb');
    fs.writeFileSync(scene, 'scene');
    const { stream, size } = openSeatFileStream(scene);
    assert.equal(size, 5);
    assert.equal(Buffer.concat(await stream.toArray()).toString(), 'scene');

    const secret = path.join(root, 'someone-elses.mrb');
    fs.writeFileSync(secret, 'not theirs');
    fs.linkSync(secret, path.join(s.dir, '.save-linked.mrb'));
    assert.throws(() => openSeatFileStream(path.join(s.dir, '.save-linked.mrb')), /not a regular file/);
});

test("the seat's scene state: whether it changed, and Save Data chosen in Slicer; null when not known", async () => {
    const { readSceneState } = await import('../../../backend/src/slicerGui/paths.js');
    const s = seat();
    const state = path.join(s.dir, '.scene-state.json');
    const unknown = { sceneModified: null, saveAsks: null };
    assert.deepEqual(readSceneState(s.userId, 1), unknown); // a seat from before it was reported
    fs.writeFileSync(state, JSON.stringify({ modified: true, saveAsks: 2 }));
    assert.deepEqual(readSceneState(s.userId, 1), { sceneModified: true, saveAsks: 2 });
    fs.writeFileSync(state, JSON.stringify({ modified: false }));
    assert.deepEqual(readSceneState(s.userId, 1), { sceneModified: false, saveAsks: null });
    fs.writeFileSync(state, JSON.stringify({ modified: 'yes', saveAsks: -1 }));
    assert.deepEqual(readSceneState(s.userId, 1), unknown);
    fs.writeFileSync(state, '{"modified": "yes"');
    assert.deepEqual(readSceneState(s.userId, 1), unknown);
});

test('a reset is its own request, answered like a save, and one at a time with saves', async () => {
    const s = seat();
    const resetFile = path.join(s.dir, '.reset-request.json');
    const resetting = resetSeatScene(s.userId, 1);
    await assert.rejects(writeSeatScene(s.userId, 1), { statusCode: 409 });
    while (!fs.existsSync(resetFile)) await sleep(10);
    const { requestId } = JSON.parse(fs.readFileSync(resetFile, 'utf8'));
    fs.rmSync(resetFile);
    fs.writeFileSync(path.join(s.dir, '.reset-result.json'), JSON.stringify({ requestId, success: true }));
    await resetting;
    assert.equal(fs.existsSync(s.requestFile), false); // no save was asked for
});
