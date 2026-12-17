import fs from 'fs';
import path from 'path';
import { NotFoundError } from '../utils/errors.js';
import { msg } from '../i18n/index.js';
import { copyIntoSeat, readSeatJson, writeSeatJson } from './seatFiles.js';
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

/**
 * When a seat stops: delete its copies of case files, which are copied from the case again at the
 * next open. One changed in Slicer (saved over) stays: it may be the only place that work exists.
 * So does anything else in the folder.
 */
export function removeUnchangedCopies(userId, seatId = 1) {
    const dir = slicerGuiUserDir(userId, seatId);
    const record = readStagedRecord(dir);
    const kept = {};
    let removed = 0;
    for (const [name, staged] of Object.entries(record)) {
        const filePath = path.join(dir, path.basename(name));
        if (!fs.existsSync(filePath)) continue;
        if (isUnchangedCopy(filePath, staged)) unlinkQuiet(filePath);
        if (fs.existsSync(filePath)) kept[name] = staged;
        else removed += 1;
    }
    if (Object.keys(kept).length) writeSeatJson(stagedRecordPath(dir), kept);
    else unlinkQuiet(stagedRecordPath(dir));
    if (removed) console.log(`Full Slicer: removed ${removed} unchanged file copies (user ${userId}, seat ${seatId})`);
    return removed;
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
