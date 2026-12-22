/**
 * Storage backend contract (local disk today; object storage, Azure Blob or S3, later).
 *
 * Stored paths (e.g. attachments.storage_key) are always object keys, never absolute host paths.
 * Example:
 *   caseFiles/abc-123/def-456-report.pdf
 *
 * Required methods:
 * - relativeDbPathForCase(caseId, fileName) -> key
 * - avatarKeyForSub(kcSub, ext) -> key
 * - workflowIconKey(workflowId, version, ext) -> key
 * - normalizeKey(filePath) -> key
 * - exists(key) -> boolean
 * - write({ key, buffer, contentType? })
 * - writeStream({ key, stream, contentType? }) -> { key, bytes }
 *   For large files (a scene saved from Full Slicer): never held in memory. Nothing is left at the
 *   key if the stream fails. Azure: BlockBlobClient.uploadStream; S3: @aws-sdk/lib-storage Upload.
 * - openReadStream(key) -> Readable
 * - stat(key) -> { size }
 * - delete(key)
 * - listByPrefix(prefix) -> key[]   (object store: prefix list; local: readdir filter)
 * - getPresignedReadUrl(key, expiresInSeconds?) -> url | null
 *   (null = backend must stream bytes itself, e.g. local disk)
 */

export const CASE_KEY_PREFIX    = 'caseFiles';
export const AVATAR_KEY_PREFIX  = 'avatars';
export const WORKFLOW_ICON_KEY_PREFIX = 'workflowIcons';

/** All roots that resolvePath() considers valid. */
export const ALLOWED_KEY_ROOTS = [CASE_KEY_PREFIX, AVATAR_KEY_PREFIX, WORKFLOW_ICON_KEY_PREFIX];
