import fs from 'fs';
import path from 'path';
import { NotFoundError } from '../utils/errors.js';
import { msg } from '../i18n/index.js';
import {
    ensureSlicerGuiUserDir,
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

function chmodQuiet(filePath, mode) {
    try {
        fs.chmodSync(filePath, mode);
    } catch {
        /* best effort */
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

    let copied = false;
    try {
        const srcStat = fs.statSync(src);
        if (!(fs.existsSync(destPath) && fs.statSync(destPath).size === srcStat.size)) {
            fs.copyFileSync(src, destPath);
            copied = true;
        }
    } catch {
        fs.copyFileSync(src, destPath);
        copied = true;
    }
    if (copied) {
        chmodQuiet(destPath, 0o666);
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

    fs.writeFileSync(busyFile, JSON.stringify({
        busy: true,
        message: 'staging',
        fileId: key,
        updatedAt: new Date().toISOString()
    }, null, 2));
    chmodQuiet(busyFile, 0o666);

    fs.writeFileSync(`${requestFile}.tmp`, JSON.stringify(requestPayload, null, 2));
    fs.renameSync(`${requestFile}.tmp`, requestFile);
    chmodQuiet(requestFile, 0o666);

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
            const payload = JSON.parse(fs.readFileSync(busyFile, 'utf8'));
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
