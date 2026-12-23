/**
 * Reads and writes in a seat's folder. Whoever uses the seat controls that folder (Slicer has a
 * Python console), and the backend runs as root, so nothing here follows a link they left in
 * place of a file, or waits on one that isn't a regular file (a pipe would block the backend).
 */

import fs from 'fs';

// Windows (unit tests) has neither flag.
const NO_FOLLOW = (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
const MAX_MARKER_BYTES = 1024 * 1024;

/** Run fn(fd, stat) on the regular file at filePath; throws if it's anything else. */
function withRegularFile(filePath, flags, fn) {
    const fd = fs.openSync(filePath, flags | NO_FOLLOW);
    try {
        const stat = fs.fstatSync(fd);
        if (!stat.isFile()) throw new Error('not a regular file');
        return fn(fd, stat);
    } finally {
        fs.closeSync(fd);
    }
}

/** Run fn(fd, stat) on a file in the seat's folder, opened to read; throws if it isn't a regular file. */
export const readSeatFile = (filePath, fn) => withRegularFile(filePath, fs.constants.O_RDONLY, fn);

/** Parse a small JSON marker file. Throws if it's missing, malformed or not a regular file. */
export function readSeatJson(filePath) {
    return readSeatFile(filePath, (fd, stat) => {
        if (stat.size > MAX_MARKER_BYTES) throw new Error('marker file too large');
        const buffer = Buffer.alloc(stat.size);
        const length = fs.readSync(fd, buffer, 0, stat.size, 0);
        return JSON.parse(buffer.toString('utf8', 0, length));
    });
}

/** Replace a JSON marker file, writable by the seat's own user too. */
export function writeSeatJson(filePath, data) {
    const tmp = `${filePath}.tmp`;
    fs.rmSync(tmp, { force: true });
    const fd = fs.openSync(tmp, 'wx', 0o666); // only ever a new file
    try {
        fs.writeFileSync(fd, JSON.stringify(data, null, 2));
        makeSeatWritable(fd);
    } finally {
        fs.closeSync(fd);
    }
    fs.renameSync(tmp, filePath);
}

/** Copy a file in, writable by the seat's own user. Returns its { size, mtime } (whole seconds). */
export function copyIntoSeat(sourcePath, destPath) {
    fs.rmSync(destPath, { force: true });
    fs.copyFileSync(sourcePath, destPath, fs.constants.COPYFILE_EXCL);
    return withRegularFile(destPath, fs.constants.O_RDWR, (fd, stat) => {
        makeSeatWritable(fd);
        const mtime = Math.floor(Date.now() / 1000);
        fs.futimesSync(fd, mtime, mtime);
        return { size: stat.size, mtime };
    });
}

/**
 * A stream of a file the seat wrote (a saved scene), to copy out. Refused unless it's a regular
 * file with no other name: a hard link could stand in for a file the seat's user can't read.
 */
export function openSeatFileStream(filePath) {
    const fd = fs.openSync(filePath, fs.constants.O_RDONLY | NO_FOLLOW);
    try {
        const stat = fs.fstatSync(fd);
        if (!stat.isFile() || stat.nlink !== 1) throw new Error('not a regular file');
        return { stream: fs.createReadStream(null, { fd }), size: stat.size };
    } catch (err) {
        fs.closeSync(fd);
        throw err;
    }
}

function makeSeatWritable(fd) {
    try {
        fs.fchmodSync(fd, 0o666);
    } catch {
        /* best effort: Docker Desktop on Windows may ignore mode bits */
    }
}
