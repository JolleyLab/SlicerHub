/**
 * Case attachments: a Payload record per file, the bytes in storage under `storage_key`
 * (docs/files-and-uploads.md). Files arrive by TUS upload (routes/caseTus.js) or are saved from a
 * Full Slicer seat (routes/caseFullSlicerSave.js).
 */

import crypto from 'crypto';
import storage from '../storage/index.js';
import { CASE_KEY_PREFIX } from '../storage/contract.js';
import { isOpenWithKey } from './workflows.js';

/** The record for a file already in storage. `openWith`: its default viewer; anything malformed is dropped. */
export function createAttachmentRecord(payload, { caseId, storageKey, filename, mimeType, size, uploaderSub, openWith }) {
    return payload.create({
        collection: 'attachments',
        data: {
            case:              parseInt(caseId, 10),
            storage_key:       storageKey,
            original_filename: filename,
            mime_type:         mimeType || 'application/octet-stream',
            size_bytes:        size ?? null,
            uploaded_by:       uploaderSub,
            open_with:         isOpenWithKey(openWith) ? openWith : null,
        },
    });
}

/**
 * Store a stream as a new file of the case. If the record can't be created, the stored file is
 * deleted again, so nothing is left in storage unlisted.
 */
export async function addStreamToCase(payload, { stream, ...fields }) {
    const storageKey = `${CASE_KEY_PREFIX}/${crypto.randomUUID()}`;
    const { bytes } = await storage.writeStream({ key: storageKey, stream, contentType: fields.mimeType });
    try {
        return await createAttachmentRecord(payload, { ...fields, storageKey, size: bytes });
    } catch (err) {
        await storage.delete(storageKey).catch((e) => console.error(`[attachments] stored file left at ${storageKey}:`, e?.code || e?.message));
        throw err;
    }
}

/**
 * Delete an attachment's stored file, then its record. If the file can't be deleted the record
 * stays, so it's still listed and can be deleted again, rather than left in storage unseen.
 * @returns {Promise<boolean>} whether it's gone
 */
export async function removeAttachment(payload, att) {
    try {
        await storage.delete(att.storage_key);
    } catch (err) {
        console.error(`[attachments] couldn't delete the stored file of attachment ${att.id}:`, err?.code || err?.message);
        return false;
    }
    await payload.delete({ collection: 'attachments', id: att.id });
    return true;
}
