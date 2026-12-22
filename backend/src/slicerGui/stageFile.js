import fs from 'fs';
import path from 'path';
import { NotFoundError } from '../utils/errors.js';
import { msg } from '../i18n/index.js';
import { copyIntoSeat, readSeatFile, readSeatJson, writeSeatJson } from './seatFiles.js';
import {
    ensureSlicerGuiUserDir,
    slicerGuiUserDir,
    requestFilePath,
    busyFilePath
} from './paths.js';

function unlinkQuiet(filePath) {
    try {
        if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
        }
    } catch {
        /* best effort */
    }
}

/** The seat's copies as they were staged ({ name: { size, mtime in whole seconds } }), to tell whether one was changed since. */
const stagedRecordPath = (dir) => path.join(dir, '.staged-copies.json');

function readStagedRecord(dir) {
    try {
        return readSeatJson(stagedRecordPath(dir)) || {};
    } catch {
        return {};
    }
}

function isUnchangedCopy(filePath, staged) {
    try {
        const stat = fs.lstatSync(filePath);
        return Boolean(staged) && stat.isFile() && stat.size === staged.size && Math.floor(stat.mtimeMs / 1000) === staged.mtime;
    } catch {
        return false;
    }
}

// Slicer's log in the folder (slicer_session.py); markers and saves are hidden (dot) files.
const SEAT_LOG = 'slicer-session.log';
// A copy of a case file: `pl-<attachment id>-<its name>`.
const STAGED_PREFIX = /^pl-\d+-/;

/**
 * When a seat stops: delete everything in its folder, so nothing from a case stays on the host.
 * Case files are copied in again at the next open. Work not saved to the case was pointed out
 * when the viewer closed (listSeatWork). `keep`: names to leave, for a seat that carries on.
 */
export function emptySeatFolder(userId, seatId = 1, { keep = [] } = {}) {
    const dir = slicerGuiUserDir(userId, seatId);
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return 0; }
    let removed = 0;
    for (const name of names.filter((n) => !keep.includes(n))) {
        try {
            // Removes links themselves, never what they point to.
            fs.rmSync(path.join(dir, name), { recursive: true, force: true });
            removed += 1;
        } catch (err) {
            console.warn(`Full Slicer: couldn't remove ${name} (user ${userId}, seat ${seatId}):`, err.code || err.message);
        }
    }
    if (removed) console.log(`Full Slicer: emptied the seat folder, ${removed} entries (user ${userId}, seat ${seatId})`);
    return removed;
}

/**
 * What's in the seat's folder that isn't in the case: copies changed in Slicer, and anything saved
 * there under another name. All of it goes when the seat stops. `files`: at most `limit`, sorted, as
 * the person knows them (without a copy's `pl-<id>-` prefix); `changedCopy` marks the copy of a case
 * file that was saved over in Slicer, which otherwise reads as the case file itself.
 */
export function listSeatWork(userId, seatId = 1, { limit = 5 } = {}) {
    const dir = slicerGuiUserDir(userId, seatId);
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return { count: 0, files: [] }; }
    const record = readStagedRecord(dir);
    const work = names.filter((name) => !name.startsWith('.') && name !== SEAT_LOG
        && !isUnchangedCopy(path.join(dir, name), record[name]));
    const files = work
        .map((name) => ({ name: name.replace(STAGED_PREFIX, ''), changedCopy: Object.hasOwn(record, name) }))
        .sort((a, b) => a.name.localeCompare(b.name));
    return { count: work.length, files: files.slice(0, limit) };
}

/** Whether a file in the seat's folder holds the same bytes as the case's file. Throws if it isn't a regular file. */
function sameContent(sourcePath, seatPath) {
    return readSeatFile(seatPath, (fdB, b) => {
        const a = fs.statSync(sourcePath);
        if (a.size !== b.size) return false;
        const chunk = 1024 * 1024;
        const [bufA, bufB] = [Buffer.alloc(chunk), Buffer.alloc(chunk)];
        const fdA = fs.openSync(sourcePath, 'r');
        try {
            for (let pos = 0; pos < a.size; pos += chunk) {
                const n = fs.readSync(fdA, bufA, 0, chunk, pos);
                if (fs.readSync(fdB, bufB, 0, chunk, pos) !== n || !bufA.subarray(0, n).equals(bufB.subarray(0, n))) return false;
            }
            return true;
        } finally {
            fs.closeSync(fdA);
        }
    });
}

/**
 * Before a case file is copied in again: rename a copy changed in Slicer, so it isn't overwritten.
 * One that still matches the case's file (a copy from before copies were recorded) is just replaced.
 * The new name keeps the `pl-<id>-` prefix, so the copy still goes if access to the case is lost.
 */
function keepChangedCopy(filePath, sourcePath) {
    try {
        fs.lstatSync(filePath);
    } catch {
        return; // not there
    }
    let same = false;
    try { same = sameContent(sourcePath, filePath); } catch { /* can't tell: keep it */ }
    if (same) return;
    const [, stem, ext] = path.basename(filePath).match(/^(.*?)(\.nii\.gz|\.seg\.nrrd|\.[^.]+)?$/i);
    const dir = path.dirname(filePath);
    for (let n = 1; n < 100; n += 1) {
        const name = `${stem} (changed in Slicer${n > 1 ? ` ${n}` : ''})${ext || ''}`;
        if (fs.existsSync(path.join(dir, name))) continue;
        fs.renameSync(filePath, path.join(dir, name));
        return;
    }
}

/** Clear open/busy markers so a prior launch cannot race a new session. */
export function clearSlicerGuiPendingOpen(userId, seatId = 1) {
    const destDir = ensureSlicerGuiUserDir(userId, seatId);
    unlinkQuiet(requestFilePath(userId, seatId));
    unlinkQuiet(busyFilePath(userId, seatId));
    unlinkQuiet(path.join(destDir, '.open-request.json.tmp'));
    return destDir;
}

/**
 * Stage a file already on the host (e.g. a case attachment) into the per-seat
 * Full Slicer data directory and write open-request + busy markers.
 */
export async function stageCachedFileForSlicerGui({
    sourcePath,
    stagedKey,
    fileName,
    launcherUserId,
    useSimplifiedViewer = false,
    startModule = null, // a workflow's start module, selected once the file has loaded
    seatId = 1
}) {
    const src = String(sourcePath || '').trim();
    if (!src || !fs.existsSync(src)) {
        throw new NotFoundError(msg('file.missing_on_server'), null, 'file.missing_on_server');
    }

    const key = String(stagedKey || '').trim();
    if (!key) {
        throw new Error('stagedKey is required');
    }

    const safeName = path.basename(fileName || src);
    const stagedName = `${key}-${safeName}`;
    const destDir = ensureSlicerGuiUserDir(launcherUserId, seatId);
    const destPath = path.join(destDir, stagedName);

    const record = readStagedRecord(destDir);
    if (!isUnchangedCopy(destPath, record[stagedName])) {
        keepChangedCopy(destPath, src);
        record[stagedName] = copyIntoSeat(src, destPath);
        writeSeatJson(stagedRecordPath(destDir), record);
    }

    const containerPath = `/home/slicer/data/${stagedName}`;
    const requestFile = requestFilePath(launcherUserId, seatId);
    const busyFile = busyFilePath(launcherUserId, seatId);
    const requestPayload = {
        fileId: key,
        fileName: safeName,
        stagedName,
        containerPath,
        useSimplifiedViewer: useSimplifiedViewer === true,
        ...(startModule ? { startModule } : {}),
        requestedAt: new Date().toISOString()
    };

    writeSeatJson(busyFile, {
        busy: true,
        message: 'staging',
        fileId: key,
        updatedAt: new Date().toISOString()
    });
    writeSeatJson(requestFile, requestPayload);

    return {
        fileName: safeName,
        stagedName,
        containerPath,
        useSimplifiedViewer: requestPayload.useSimplifiedViewer,
        dataDir: destDir,
        stagedKey: key,
        seatId
    };
}

export function readSlicerGuiBusyStatus(userId, seatId = 1) {
    ensureSlicerGuiUserDir(userId, seatId);
    const busyFile = busyFilePath(userId, seatId);
    const requestFile = requestFilePath(userId, seatId);
    let busy = false;
    let message = '';
    let updatedAt = null;

    if (fs.existsSync(busyFile)) {
        busy = true;
        try {
            const payload = readSeatJson(busyFile);
            message = payload.message || 'loading';
            updatedAt = payload.updatedAt || null;
        } catch {
            message = 'loading';
        }
    } else if (fs.existsSync(requestFile)) {
        busy = true;
        message = 'queued';
    }

    return { busy, message, updatedAt, seatId };
}
