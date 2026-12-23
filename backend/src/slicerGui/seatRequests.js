/**
 * Requests to a running Full Slicer seat, answered by slicer_session.py (poll_seat_requests): the
 * backend writes `.<action>-request.json` in the seat folder, the seat claims it and answers in
 * `.<action>-result.json`. One request at a time per seat.
 *   save:  write the open scene as `.save-<requestId>.mrb`, for the backend to add to the case.
 *   reset: discard the open scene, leaving the seat running and empty.
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { ConflictError, InternalError } from '../utils/errors.js';
import { readSeatJson, writeSeatJson } from './seatFiles.js';
import { readSlicerReadyFile, slicerGuiUserDir } from './paths.js';

const POLL_MS = 250;
const SAVE_TIMEOUT_MS = 10 * 60 * 1000; // a large scene takes a while to compress
const RESET_TIMEOUT_MS = 30 * 1000;
const ACTIONS = ['save', 'reset'];
const SAVED_SCENE = /^\.save-[A-Za-z0-9-]+\.mrb$/;

const requestPath = (dir, action) => path.join(dir, `.${action}-request.json`);
const resultPath = (dir, action) => path.join(dir, `.${action}-result.json`);
const scenePath = (dir, requestId) => path.join(dir, `.save-${requestId}.mrb`);

// `${userId}:${seatId}` -> AbortController of the request being waited for.
const waiting = new Map();

function readResult(dir, action, requestId) {
    try {
        const result = readSeatJson(resultPath(dir, action));
        return result?.requestId === requestId ? result : null;
    } catch {
        return null; // not written yet, or mid-write
    }
}

const pause = (ms, signal) => new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
});

/**
 * Remove the seat's requests, results and written scenes, and end any wait for them.
 * When the seat stops, and before each request (a timed-out one may have finished since).
 */
export function clearSeatRequests(userId, seatId) {
    waiting.get(`${userId}:${seatId}`)?.abort();
    const dir = slicerGuiUserDir(userId, seatId);
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return; }
    const ours = new Set(ACTIONS.flatMap((a) => [`.${a}-request.json`, `.${a}-result.json`]));
    for (const name of names) {
        if (SAVED_SCENE.test(name) || ours.has(name)) fs.rmSync(path.join(dir, name), { force: true });
    }
}

/** Ask the seat to do `action` and wait for its answer. Resolves to the request id. */
async function askSeat(userId, seatId, action, { timeoutMs, failedKey }) {
    const key = `${userId}:${seatId}`;
    if (waiting.has(key)) throw ConflictError.fromKey('viewer.save_in_progress');
    if (!readSlicerReadyFile(userId, seatId)) throw ConflictError.fromKey('viewer.session_ended');

    clearSeatRequests(userId, seatId);
    const dir = slicerGuiUserDir(userId, seatId);
    const requestId = crypto.randomUUID();
    const abort = new AbortController();
    waiting.set(key, abort);
    try {
        writeSeatJson(requestPath(dir, action), { requestId, requestedAt: new Date().toISOString() });
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline && !abort.signal.aborted) {
            const result = readResult(dir, action, requestId);
            if (result?.success === true) return requestId;
            if (result) {
                console.warn(`[full-slicer] ${action} failed (user ${userId}, seat ${seatId}):`, result.error);
                break;
            }
            await pause(POLL_MS, abort.signal);
        }
        if (abort.signal.aborted) throw ConflictError.fromKey('viewer.session_ended');
        fs.rmSync(requestPath(dir, action), { force: true }); // not claimed in time: don't act later
        throw InternalError.fromKey(failedKey);
    } finally {
        waiting.delete(key);
    }
}

/**
 * Have the seat write its scene. Resolves to the written MRB's path in the seat folder: the
 * caller reads it with seatFiles.js (the seat's user controls that folder) and then deletes it.
 */
export async function writeSeatScene(userId, seatId, { timeoutMs = SAVE_TIMEOUT_MS } = {}) {
    const requestId = await askSeat(userId, seatId, 'save', { timeoutMs, failedKey: 'viewer.save_failed' });
    return scenePath(slicerGuiUserDir(userId, seatId), requestId);
}

/** Have the seat discard its open scene; it stays running, for a quick next open. */
export async function resetSeatScene(userId, seatId, { timeoutMs = RESET_TIMEOUT_MS } = {}) {
    await askSeat(userId, seatId, 'reset', { timeoutMs, failedKey: 'viewer.reset_failed' });
}
