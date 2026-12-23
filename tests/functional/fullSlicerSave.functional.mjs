#!/usr/bin/env node
/**
 * Functional test: saving from Full Slicer, against a live stack with real seats.
 *
 * Opens a real seat (Docker, Slicer), so it takes a minute or two. What it can't do is change
 * the scene the way a person does in Slicer: there's no input from here, so the saves below
 * save an unedited scene, and a file "saved in Slicer" is written into the seat folder from
 * outside. Those parts still need trying by hand (see notes/full-slicer-save-back.md).
 *
 * Requires the stack running (docker compose up) and tests/functional/.env.local with
 * FUNC_ADMIN_USER / FUNC_ADMIN_PASSWORD (see caseCollaborators.functional.mjs). Optional:
 *   FUNC_SEAT_ID   seat to use (default 2, so a viewer open in seat 1 is left alone)
 *
 * Usage: node tests/functional/fullSlicerSave.functional.mjs
 *
 * Cleanup: the test case (and with it every file saved into it) is deleted and the seat
 * stopped, best-effort, even after a failure. Signing out is the last step.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { signIn } from '../lib/signIn.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
for (const line of (fs.existsSync(path.join(here, '.env.local')) ? fs.readFileSync(path.join(here, '.env.local'), 'utf8') : '').split('\n')) {
    const m = line.trim().match(/^([A-Z_]+)=(.*)$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].trim();
}

const BASE_URL = process.env.FUNC_BASE_URL || 'http://localhost:8000';
const SEAT = Number(process.env.FUNC_SEAT_ID || 2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function check(cond, message) {
    if (!cond) throw new Error(message);
}

let cookie = '';
async function call(method, urlPath, { body, headers, raw } = {}) {
    const res = await fetch(`${BASE_URL}${urlPath}`, {
        method,
        headers: { Origin: BASE_URL, Cookie: cookie, ...(raw ? {} : { 'Content-Type': 'application/json' }), ...headers },
        body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
    });
    const text = await res.text();
    let parsed = text;
    try { parsed = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    return { status: res.status, body: parsed, headers: res.headers };
}
async function expect(method, urlPath, status, opts) {
    const res = await call(method, urlPath, opts);
    check(res.status === status, `${method} ${urlPath}: expected ${status}, got ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
}

/** A 16³ unsigned-char volume (a gradient): small, made up, and loads in Slicer. */
function tinyVolume() {
    const n = 16;
    const header = `NRRD0004\ntype: uchar\ndimension: 3\nsizes: ${n} ${n} ${n}\nspacings: 1 1 1\nencoding: raw\n\n`;
    const voxels = Buffer.alloc(n ** 3);
    for (let i = 0; i < voxels.length; i++) voxels[i] = i % 256;
    return Buffer.concat([Buffer.from(header, 'ascii'), voxels]);
}

/** Upload through the case's tus endpoint, as the page does; returns the new attachment. */
async function upload(caseId, fileName, bytes) {
    const tus = { 'Tus-Resumable': '1.0.0' };
    const meta = `filename ${Buffer.from(fileName).toString('base64')},filetype ${Buffer.from('application/octet-stream').toString('base64')}`;
    const created = await call('POST', `/api/cases/${caseId}/files/tus`, {
        raw: '', headers: { ...tus, 'Upload-Length': String(bytes.length), 'Upload-Metadata': meta },
    });
    check(created.status === 201, `tus create: ${created.status} ${JSON.stringify(created.body)}`);
    const location = new URL(created.headers.get('location'), BASE_URL).pathname;
    const sent = await call('PATCH', location, {
        raw: bytes, headers: { ...tus, 'Upload-Offset': '0', 'Content-Type': 'application/offset+octet-stream' },
    });
    check(sent.status === 204, `tus patch: ${sent.status} ${JSON.stringify(sent.body)}`);
    return (await attachments(caseId)).find((a) => a.original_filename === fileName);
}

async function attachments(caseId) {
    const body = await expect('GET', `/api/cases/${caseId}/attachments`, 200);
    return body.attachments ?? body.docs ?? body;
}

const status = () => expect('GET', `/api/cases/full-slicer-status?seatId=${SEAT}`, 200);

/** Open in Full Slicer and wait for the seat to report this file loaded. */
async function open(caseId, attachmentId) {
    const started = Date.now();
    const opened = await expect('POST', `/api/cases/${caseId}/attachments/${attachmentId}/open-local-full-slicer`, 200, { body: { seatId: SEAT } });
    for (;;) {
        const s = await status();
        const r = s.loadResult;
        if (!s.busy && r?.fileId === `pl-${attachmentId}` && Date.parse(r.updatedAt) >= started - 2000) {
            check(r.success, `load failed: ${r.error}`);
            return { ...opened, seconds: (Date.now() - started) / 1000, state: s };
        }
        check(Date.now() - started < 240_000, 'the seat did not load the file within 4 minutes');
        await sleep(1000);
    }
}

const save = (caseId, attachmentId, body) =>
    call('POST', `/api/cases/${caseId}/attachments/${attachmentId}/full-slicer-save`, { body: { seatId: SEAT, ...body } });

function seatRunning(userId) {
    const out = execFileSync('docker', ['ps', '--filter', `name=slicer-gui-${userId}-seat${SEAT}`, '--format', '{{.Names}}'], { encoding: 'utf8' });
    return out.trim().length > 0;
}

async function main() {
    const results = [];
    const step = async (name, fn) => {
        try {
            const note = await fn();
            results.push(true);
            console.log(`  ok  - ${name}${note ? ` (${note})` : ''}`);
        } catch (err) {
            results.push(false);
            console.log(`FAIL  - ${name}\n        ${err.message}`);
            throw err;
        }
    };

    const user = process.env.FUNC_ADMIN_USER;
    const password = process.env.FUNC_ADMIN_PASSWORD;
    if (!user || !password) {
        console.log('Skipping: set FUNC_ADMIN_USER and FUNC_ADMIN_PASSWORD in tests/functional/.env.local.');
        return;
    }

    let caseId;
    let session;
    let seatDir;
    let shown; // the attachment the seat shows
    let replacedId;
    let finished = false;
    try {
        await step('sign in', async () => {
            cookie = (await signIn(BASE_URL, user, password)).cookie;
        });
        await step('create a case and upload a small volume', async () => {
            caseId = (await expect('POST', '/api/cases', 201, { body: { title: `Full Slicer save test ${new Date().toISOString()}` } })).case.id;
            shown = await upload(caseId, 'tiny.nrrd', tinyVolume());
            check(shown?.id, 'the upload made no attachment');
        });
        await step(`open it in Full Slicer, seat ${SEAT}`, async () => {
            session = await open(caseId, shown.id);
            seatDir = path.join(repoRoot, 'data', 'slicer-gui', 'users', session.userId, `seat${SEAT}`);
            check(session.state.sceneModified === false, `a freshly loaded scene counts as changed: ${session.state.sceneModified}`);
            check(session.state.seatWork.count === 0, `unexpected seat work: ${JSON.stringify(session.state.seatWork)}`);
            return `${session.seconds.toFixed(0)} s, ${session.sessionReused ? 'warm' : 'cold'}`;
        });
        await step('save in place replaces the file with the scene, as an .mrb', async () => {
            const res = await save(caseId, shown.id, { saveMode: 'overwrite', name: 'tiny scene' });
            check(res.status === 201, `${res.status} ${JSON.stringify(res.body)}`);
            check(res.body.replaced === true, 'not replaced');
            check(res.body.attachment.original_filename === 'tiny scene.mrb', res.body.attachment.original_filename);
            const ids = (await attachments(caseId)).map((a) => a.id);
            check(!ids.includes(shown.id) && ids.includes(res.body.attachment.id), `case files: ${ids}`);
            replacedId = shown.id;
            shown = res.body.attachment;
            check((await status()).sceneModified === false, 'the saved scene still counts as changed');
        });
        await step('saving the old, replaced file is refused', async () => {
            const res = await save(caseId, replacedId, { saveMode: 'overwrite', name: 'x' });
            check(res.status === 404, `${res.status} ${JSON.stringify(res.body)}`);
        });
        let copy;
        await step('save as new adds a copy and keeps the original; the seat stays on the original', async () => {
            const res = await save(caseId, shown.id, { saveMode: 'saveAsNew', name: 'tiny copy.mrb' });
            check(res.status === 201 && res.body.replaced === false, `${res.status} ${JSON.stringify(res.body)}`);
            copy = res.body.attachment;
            const ids = (await attachments(caseId)).map((a) => a.id);
            check(ids.includes(shown.id) && ids.includes(copy.id), `case files: ${ids}`);
            const other = await save(caseId, copy.id, { saveMode: 'overwrite', name: 'x' });
            check(other.body?.error?.messageKey === 'viewer.save_other_file', `saving the copy: ${other.status} ${JSON.stringify(other.body)}`);
        });
        await step('save as new with "carry on with the copy" moves the seat to it', async () => {
            const res = await save(caseId, shown.id, { saveMode: 'saveAsNew', name: 'tiny copy 2', adopt: true });
            check(res.status === 201, `${res.status} ${JSON.stringify(res.body)}`);
            const again = await save(caseId, res.body.attachment.id, { saveMode: 'overwrite', name: 'tiny copy 2' });
            check(again.status === 201, `saving the adopted copy: ${again.status} ${JSON.stringify(again.body)}`);
            shown = again.body.attachment;
        });
        await step('save checks: mode, name, seat', async () => {
            for (const [body, key] of [
                [{ saveMode: 'sideways', name: 'x' }, null],
                [{ saveMode: 'overwrite', name: '  ' }, 'viewer.save_name_required'],
                [{ saveMode: 'overwrite', name: 'x', seatId: undefined }, 'viewer.save_seat_missing'],
            ]) {
                const res = await save(caseId, shown.id, body);
                check(res.status === 400 && (!key || res.body?.error?.messageKey === key), `${JSON.stringify(body)}: ${res.status} ${JSON.stringify(res.body)}`);
            }
        });
        await step('a file saved into the seat folder shows as unsaved work', async () => {
            // Stands in for an export from Slicer (Save Data itself saves to the case): Slicer writes into this same folder.
            fs.writeFileSync(path.join(seatDir, 'Saved in Slicer.mrb'), 'not a real scene');
            const s = await status();
            check(s.seatWork.count === 1 && s.seatWork.files[0]?.name === 'Saved in Slicer.mrb', JSON.stringify(s.seatWork));
        });
        await step('discard empties the folder and clears the scene, and the seat keeps running', async () => {
            const res = await expect('POST', '/api/cases/full-slicer-discard', 200, { body: { seatId: SEAT } });
            check(res.reset === true, JSON.stringify(res));
            const left = fs.readdirSync(seatDir);
            check(!left.includes('Saved in Slicer.mrb') && !left.some((f) => f.startsWith('pl-')), `left: ${left}`);
            const s = await status();
            check(s.seatWork.count === 0 && s.sceneModified === false, JSON.stringify(s));
            check(seatRunning(session.userId), 'the seat stopped');
        });
        await step('reopening after a discard is quick', async () => {
            const again = await open(caseId, shown.id);
            check(again.sessionReused, 'the seat was started again');
            return `${again.seconds.toFixed(1)} s`;
        });
        finished = true;
    } finally {
        if (caseId) await call('DELETE', `/api/cases/${caseId}`).catch(() => {});
        // Stopped by the sign-out step otherwise.
        if (!finished && session) await call('POST', '/api/cases/full-slicer-stop', { body: { sessionToken: session.sessionToken, mode: 'hard' } }).catch(() => {});
    }

    await step('signing out stops the seat, unless signed in elsewhere', async () => {
        await expect('POST', '/api/auth/logout', 200);
        await sleep(3000);
        return seatRunning(session.userId)
            ? 'still running: this account is signed in elsewhere, so it is left to the lease timeout'
            : 'stopped';
    });

    console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
}

main().catch((err) => {
    console.error(`\n${err.message}`);
    process.exitCode = 1;
});
