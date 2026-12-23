/**
 * Save or discard the scene open in a Full Slicer seat.
 *
 * Save: the seat writes an MRB in its folder
 * (slicerGui/seatRequests.js) and it's added to the case as a new file, which with `overwrite` replaces
 * the one opened. Same rules as a SlicerWeb save: collaborators add files; replacing one is for its
 * uploader or a case admin.
 *
 * The scene is streamed into storage, never held in memory, so the same path works for object
 * storage. Once seats run on separate GPU hosts (docs/hosting.md) the stream comes from that
 * host's service rather than the seat folder; de-identification checks go where it's stored.
 */

import fs from 'fs';
import path from 'path';
import { authenticateToken } from '../middleware/authMiddleware.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { getPayloadClient, requirePayload } from '../payload/index.js';
import { ForbiddenError, NotFoundError, ValidationError } from '../utils/errors.js';
import { assertCaseAccess } from '../utils/caseAccess.js';
import { attachmentOpenFlags } from '../utils/attachmentFlags.js';
import { addStreamToCase, removeAttachment } from '../services/attachments.js';
import { noteFileReplaced } from '../slicerGui/caseAccessGuard.js';
import { normalizeSlicerGuiSeatId, readLastLoadedFile, slicerGuiSessionKey, writeLastLoadedFile } from '../slicerGui/paths.js';
import { emptySeatFolder } from '../slicerGui/stageFile.js';
import { stopSlicerGuiSession } from '../slicerGui/sessionManager.js';
import { openSeatFileStream } from '../slicerGui/seatFiles.js';
import { resetSeatScene, writeSeatScene } from '../slicerGui/seatRequests.js';
import { patchSessionMetadata } from '../sessions/leaseRegistry.js';
import { SESSION_KINDS } from '../sessions/kinds.js';

const SAVE_MODES = new Set(['overwrite', 'saveAsNew']);
// What the seat itself keeps current, left in place when a running seat is emptied.
const SEAT_STATUS_FILES = ['.slicer-ready', '.scene-state.json'];
const MAX_NAME_LENGTH = 255;

/** The file name to save under: always an .mrb, since that's what the seat writes. */
function sceneFileName(requested) {
    const name = path.basename(String(requested ?? '').trim());
    if (!name || /[\u0000-\u001f]/.test(name)) throw ValidationError.fromKey('viewer.save_name_required');
    const withExtension = /\.mrb$/i.test(name) ? name : `${name}.mrb`;
    if (withExtension.length > MAX_NAME_LENGTH) throw ValidationError.fromKey('viewer.save_name_too_long', { max: MAX_NAME_LENGTH });
    return withExtension;
}

function parseSeatId(raw) {
    try {
        return normalizeSlicerGuiSeatId(raw);
    } catch {
        throw ValidationError.fromKey('viewer.save_seat_missing');
    }
}

/** Have the seat write its scene, and add it to the case. The seat's copy is removed either way. */
async function storeSeatScene(payload, { userId, seatId, ...fields }) {
    const scenePath = await writeSeatScene(userId, seatId);
    try {
        const { stream } = openSeatFileStream(scenePath);
        return await addStreamToCase(payload, { ...fields, stream });
    } finally {
        fs.rmSync(scenePath, { force: true });
    }
}

/** The seat now shows `att`: a later save replaces it, and reopening it needs no reload. */
function noteSeatShows(userId, seatId, att, useSimplifiedViewer) {
    const fileId = `pl-${att.id}`;
    writeLastLoadedFile(userId, { fileId, fileName: att.original_filename, useSimplifiedViewer, sceneLoaded: true, seatId });
    patchSessionMetadata(SESSION_KINDS.SLICER_GUI, slicerGuiSessionKey(userId, seatId), {
        lastLoadedFileId: fileId,
        lastLoadedFileName: att.original_filename,
        sceneLoaded: true,
    });
}

export default function caseFullSlicerSaveRoutes(app) {
    /**
     * Body: { seatId, saveMode: 'overwrite' | 'saveAsNew', name, adopt? }. `adopt` (always, for an
     * overwrite): the viewer carries on with the new file. Answers { attachment, replaced }, like a
     * SlicerWeb save; `replaced` is false if the old file couldn't be removed and is still listed.
     */
    app.post('/api/cases/:id/attachments/:attachmentId/full-slicer-save', authenticateToken, requirePayload, asyncHandler(async (req, res) => {
        const payload = getPayloadClient();
        const saveMode = req.body?.saveMode;
        if (!SAVE_MODES.has(saveMode)) throw new ValidationError('saveMode must be overwrite or saveAsNew');
        const name = sceneFileName(req.body?.name);
        const seatId = parseSeatId(req.body?.seatId);

        const caseDoc = await payload.findByID({ collection: 'cases', id: req.params.id });
        if (!caseDoc) throw new NotFoundError('Case not found');
        const role = await assertCaseAccess(caseDoc, req, 'collaborator');

        const att = await payload.findByID({ collection: 'attachments', id: req.params.attachmentId });
        if (!att || String(att.case?.id ?? att.case) !== String(req.params.id)) {
            throw new NotFoundError('Attachment not found');
        }
        const uploaderSub = req.user.keycloakSub;
        if (!uploaderSub) throw new ForbiddenError();
        if (saveMode === 'overwrite' && role !== 'admin' && att.uploaded_by !== uploaderSub) throw new ForbiddenError();

        // Only the scene of the file opened from this case, in one of the caller's own seats.
        const userId = String(req.user.id);
        const shown = readLastLoadedFile(userId, seatId);
        if (shown?.fileId !== `pl-${att.id}`) throw ValidationError.fromKey('viewer.save_other_file');

        const saved = await storeSeatScene(payload, {
            userId,
            seatId,
            caseId: req.params.id,
            filename: name,
            mimeType: 'application/octet-stream',
            uploaderSub,
            openWith: att.open_with, // the saved file keeps the source's default viewer
        });

        let replaced = false;
        if (saveMode === 'overwrite') {
            noteFileReplaced(att.id, saved.id); // before deleting, so the seat's copies stay
            replaced = await removeAttachment(payload, att);
        }
        // Unless a file was opened in the seat while the scene was being stored (another one, or
        // this one again: each open rewrites the record, so it's compared whole by time too).
        const now = readLastLoadedFile(userId, seatId);
        const stillShown = now?.fileId === shown.fileId && now?.updatedAt === shown.updatedAt;
        if (stillShown && (saveMode === 'overwrite' || req.body?.adopt === true)) {
            noteSeatShows(userId, seatId, saved, shown.useSimplifiedViewer);
        }

        res.status(201).json({
            attachment: { ...saved, ...attachmentOpenFlags(saved.original_filename, saved.mime_type) },
            replaced,
        });
    }));

    /**
     * Discard (Close › Discard & Close): clear the seat's scene and empty its folder, but keep it
     * running, so the next open is quick. A seat that can't be reset is stopped instead, which
     * empties it too; one busy saving is left alone (409). Body: { seatId }; always the caller's own seat.
     */
    app.post('/api/cases/full-slicer-discard', authenticateToken, asyncHandler(async (req, res) => {
        const userId = String(req.user.id);
        const seatId = parseSeatId(req.body?.seatId);
        try {
            await resetSeatScene(userId, seatId);
        } catch (err) {
            if (err.messageKey === 'viewer.save_in_progress') throw err;
            console.warn(`[full-slicer] reset failed, stopping the seat (user ${userId}, seat ${seatId}):`, err.message);
            await stopSlicerGuiSession({ userId, seatId });
            return res.json({ reset: false, stopped: true });
        }
        emptySeatFolder(userId, seatId, { keep: SEAT_STATUS_FILES });
        patchSessionMetadata(SESSION_KINDS.SLICER_GUI, slicerGuiSessionKey(userId, seatId), {
            lastLoadedFileId: null,
            lastLoadedFileName: null,
            sceneLoaded: false,
        });
        res.json({ reset: true });
    }));
}
