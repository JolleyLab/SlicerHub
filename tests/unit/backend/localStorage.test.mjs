import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { default: storage } = await import('../../../backend/src/storage/index.js');

// Keys are paths under the working directory.
const home = process.cwd();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-'));
test.before(() => { process.chdir(root); fs.mkdirSync('caseFiles'); });
test.after(() => { process.chdir(home); fs.rmSync(root, { recursive: true, force: true }); });

test("deleting removes the file and the upload's details beside it; a missing file is fine", async () => {
    for (const name of ['abc', 'abc.json', 'other', 'other.json']) fs.writeFileSync(`caseFiles/${name}`, 'x');
    await storage.delete('caseFiles/abc');
    await storage.delete('caseFiles/abc');
    assert.deepEqual(fs.readdirSync('caseFiles').sort(), ['other', 'other.json']);
});

test('opening a missing file is an error the caller can catch', async () => {
    await assert.rejects(storage.openReadStream('caseFiles/missing'), { code: 'ENOENT' });
    fs.writeFileSync('caseFiles/here', 'scan');
    assert.equal(Buffer.concat(await (await storage.openReadStream('caseFiles/here')).toArray()).toString(), 'scan');
});

test('a file that stays on disk is an error', async () => {
    fs.mkdirSync('caseFiles/stuck'); // rm without recursive refuses a folder
    await assert.rejects(storage.delete('caseFiles/stuck'));
});

test('a streamed write lands at its key; a failed one leaves nothing behind', async () => {
    const { Readable } = await import('node:stream');
    const written = await storage.writeStream({ key: 'caseFiles/scene', stream: Readable.from(['big ', 'scene']) });
    assert.deepEqual(written, { key: 'caseFiles/scene', bytes: 9, contentType: undefined });
    assert.equal(fs.readFileSync('caseFiles/scene', 'utf8'), 'big scene');

    const failing = Readable.from((async function* () { yield 'half'; throw new Error('seat went away'); })());
    await assert.rejects(storage.writeStream({ key: 'caseFiles/broken', stream: failing }), /seat went away/);
    assert.equal(fs.readdirSync('caseFiles').some((n) => n.startsWith('broken')), false);
});
