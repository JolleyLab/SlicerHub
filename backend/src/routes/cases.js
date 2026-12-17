import path from 'path';
import { authenticateToken } from '../middleware/authMiddleware.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { getPayloadClient, requirePayload } from '../payload/index.js';
import { ValidationError, NotFoundError, ForbiddenError, InternalError } from '../utils/errors.js';
import storage from '../storage/index.js';
import { attachmentOpenFlags } from '../utils/attachmentFlags.js';
import { assertCaseAccess, getCaseRoleForSub, visibleCases } from '../utils/caseAccess.js';
import { canChangeSubject, currentSubjectId, subjectForNewCase, subjectForCreatedCase } from '../services/subjects.js';
import { isDocId } from '../utils/validation.js';
import { removeAllGroupAccessForCase } from '../services/caseGroupAccess.js';
import { getKeycloakUser } from '../services/keycloakAdmin.js';
import { displayNameWithoutEmail, isPlatformAdmin } from '../services/personPrivacy.js';
import { avatarUrlFor } from '../services/avatars.js';
import { listRecentActivityKC } from '../services/recentActivity.js';
import { createNotification } from '../services/notifications.js';
import { stageCachedFileForSlicerGui, readSlicerGuiBusyStatus } from '../slicerGui/stageFile.js';
import { buildSlicerGuiViewerPath, writeLastLoadedFile, readLoadResultFile } from '../slicerGui/paths.js';
import {
    ensureSlicerGuiSession,
    touchSlicerGuiSessionHeartbeat,
    releaseSlicerGuiSession,
} from '../slicerGui/sessionManager.js';
import { patchSessionMetadata } from '../sessions/leaseRegistry.js';
import { getSessionTtlSeconds, getWarmIdleTtlSeconds } from '../sessions/index.js';
import { normalizeViewerReleaseMode } from '../sessions/config.js';
import { SESSION_KINDS } from '../sessions/kinds.js';
import { msg } from '../i18n/index.js';
import { sanitizeStartupConfig, SIMPLIFIED_VIEWER_MODULE } from '../services/workflows.js';
import { enforceCaseAccessOnAllSeats, enforceCaseAccessOnHeartbeat, noteFileReplaced } from '../slicerGui/caseAccessGuard.js';

const MENTION_RE = /(?:^|[^/\w])@([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;

/** Keycloak subs @mentioned in a comment body, lowercased. */
function mentionedSubs(body) {
    return [...String(body || '').matchAll(MENTION_RE)].map(m => m[1].toLowerCase());
}

/**
 * { sub: displayName } for a comment's mentions, resolved server-side so the
 * client can show names for anyone mentioned — including people later removed
 * from the case — without depending on its current collaborator list.
 */
function mentionNames(body, nameMap) {
    const out = {};
    for (const sub of mentionedSubs(body)) {
        if (nameMap[sub]) out[sub] = nameMap[sub];
    }
    return out;
}

/**
 * Whether a mentioned user should get a mention notification for this case.
 * The notification carries the case title and part of the comment, so only people
 * who can open the case receive one.
 *
 * This is the single place mention delivery is decided: a per-user opt-out
 * (e.g. a "Mentions" preference read via getPreferencesByKcSub) belongs here.
 */
async function shouldNotifyMention(caseDoc, kcSub) {
    const role = await getCaseRoleForSub(caseDoc, kcSub).catch(() => null);
    return Boolean(role);
}

function parseOptionalSeatId(raw) {
    if (raw == null || raw === '') return null;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1) return null;
    return n;
}


/**
 * Delete an attachment's stored file, then its record. If the file can't be deleted the record
 * stays, so it's still listed and can be deleted again, rather than left on disk unseen.
 * @returns {Promise<boolean>} whether it's gone
 */
async function removeAttachment(payload, att) {
    try {
        await storage.delete(att.storage_key);
    } catch (err) {
        console.error(`[cases] couldn't delete the stored file of attachment ${att.id}:`, err?.code || err?.message);
        return false;
    }
    await payload.delete({ collection: 'attachments', id: att.id });
    return true;
}

export default function casesRoutes(app) {
    const auth = [authenticateToken, requirePayload];

    // ── Full Slicer session management ─────────────────────────────────────
    // Must be registered before /api/cases/:id to avoid the static segments
    // being captured as the id parameter.

    app.get('/api/cases/full-slicer-status', authenticateToken, asyncHandler(async (req, res) => {
        const seatId = parseOptionalSeatId(req.query?.seatId) || 1;
        const userId = String(req.user.id);
        const status = readSlicerGuiBusyStatus(userId, seatId);
        if (!status.busy) {
            const loadResult = readLoadResultFile(userId, seatId);
            return res.json({ ...status, loadResult: loadResult || null });
        }
        res.json(status);
    }));

    app.post('/api/cases/full-slicer-heartbeat', authenticateToken, asyncHandler(async (req, res) => {
        const sessionToken = String(req.body?.sessionToken || '').trim();
        if (!sessionToken) {
            throw new ValidationError(msg('viewer.session_token_missing'), null, 'viewer.session_token_missing');
        }

        const userId = String(req.user.id);
        const lease = touchSlicerGuiSessionHeartbeat({
            userId,
            sessionToken,
            seatId: parseOptionalSeatId(req.body?.seatId),
        });
        if (!lease) {
            return res.status(404).json({
                error: { message: msg('viewer.session_ended') },
            });
        }

        // Removed from the case (or a group that had it) while the viewer is open.
        const seat = lease.metadata?.seatId ?? parseOptionalSeatId(req.body?.seatId) ?? 1;
        const lostCaseIds = await enforceCaseAccessOnHeartbeat(req.user, seat);
        if (lostCaseIds.length) {
            return res.status(403).json({
                error: { code: 'CASE_ACCESS_LOST', message: msg('viewer.case_access_lost'), caseIds: lostCaseIds },
            });
        }

        res.json({
            success: true,
            seatId: lease.metadata?.seatId ?? null,
            leaseExpiresAt: new Date(lease.leaseExpiresAt).toISOString(),
            sessionTtlSeconds: getSessionTtlSeconds(),
        });
    }));

    app.post('/api/cases/full-slicer-stop', authenticateToken, asyncHandler(async (req, res) => {
        const sessionToken = String(req.body?.sessionToken || '').trim();
        if (!sessionToken) {
            throw new ValidationError(msg('viewer.session_token_missing'), null, 'viewer.session_token_missing');
        }

        const mode = normalizeViewerReleaseMode(req.body?.mode, { supportsSoft: true });
        const result = await releaseSlicerGuiSession({
            userId: String(req.user.id),
            sessionToken,
            mode,
        });

        res.json({ success: true, ...result });
    }));

    // ── Cases CRUD ─────────────────────────────────────────────────────────

    /**
     * List cases. Admins see all; regular users see their own + cases they collaborate on.
     */
    app.get('/api/cases', ...auth, asyncHandler(async (req, res) => {
        const payload = getPayloadClient();
        const limit = Math.min(Number(req.query.limit) || 50, 200);
        const page  = Math.max(Number(req.query.page)  || 1,  1);

        const { where, roleOf } = await visibleCases(req);
        // ?subject=<id>: only that subject's cases (of those the requester can see); a merged
        // subject's id gives the one it was merged into. meta.subject says which, only to someone
        // with cases of that one: they may hold the old code, and can find it by it anyway
        // (GET /api/subjects?q=). Others learn nothing about merges from an empty result.
        if (req.query.subject != null && !isDocId(req.query.subject)) throw NotFoundError.fromKey('subject.not_found');
        const subjectId = req.query.subject != null ? await currentSubjectId(req.query.subject) : null;
        const bySubject = subjectId != null ? { subject: { equals: subjectId } } : null;
        const result = await payload.find({
            collection: 'cases',
            where: bySubject ? { and: [where, bySubject].filter((w) => Object.keys(w).length) } : where,
            limit,
            page,
            sort: '-createdAt',
        });

        // Annotate each case with the current user's effective role, and what it lets them do
        const cases = result.docs.map((doc) => {
            const myRole = roleOf(doc);
            return { ...doc, myRole, canChangeSubject: canChangeSubject(myRole) };
        });

        res.set('Cache-Control', 'no-store');
        res.json({
            cases,
            meta: {
                total:      result.totalDocs,
                page:       result.page,
                totalPages: result.totalPages,
                source:     'payload:case',
                ...(subjectId != null && result.totalDocs ? { subject: subjectId } : {}),
            },
        });
    }));

    /**
     * Recent invite activity (INVITE_SENT) on cases the current user owns or collaborates on.
     */
    app.get('/api/cases/activity/recent', ...auth, asyncHandler(async (req, res) => {
        const payload = getPayloadClient();
        const kcSub = req.user.keycloakSub;
        if (!kcSub) {
            return res.json({ events: [] });
        }
        const limit = Math.min(Number(req.query.limit) || 20, 100);
        const events = await listRecentActivityKC({ kcSub, limit, payload, seesAllEmails: isPlatformAdmin(req) });
        res.set('Cache-Control', 'no-store');
        res.json({ events });
    }));

    /**
     * Get a single case by ID. Any collaborator can read.
     */
    app.get('/api/cases/:id', ...auth, asyncHandler(async (req, res) => {
        const payload = getPayloadClient();
        const doc = await payload.findByID({ collection: 'cases', id: req.params.id });
        if (!doc) throw new NotFoundError('Case not found');
        const myRole = await assertCaseAccess(doc, req, 'read_only');

        // Annotated like the list, so a case outside the list's first page can be opened (subject page).
        res.set('Cache-Control', 'no-store');
        res.json({ case: { ...doc, myRole, canChangeSubject: canChangeSubject(myRole) } });
    }));

    /**
     * Create a case owned by the logged-in user.
     * Body: { title: string, description?: string, status?: 'active'|'archived',
     *         subjectId?: an existing subject the creator can see, or newSubject?: true }
     */
    app.post('/api/cases', ...auth, asyncHandler(async (req, res) => {
        const title = String(req.body?.title || '').trim();
        if (!title) throw new ValidationError('Title is required');

        const payload = getPayloadClient();
        const ownerSub = req.user.keycloakSub;
        if (!ownerSub) throw new ForbiddenError('A Keycloak identity is required to create cases');
        const subjectChoice = await subjectForNewCase(req, req.body);

        const newCase = await payload.create({
            collection: 'cases',
            data: {
                title,
                description: String(req.body?.description || '').trim() || undefined,
                status:      req.body?.status || 'active',
                owner_id:    ownerSub,
                subject:     subjectChoice?.id ?? null, // a new one is made below, once the case exists
                // New cases start with no workflows; only cases from before workflows get SlicerHeart.
                workflows_seeded: true,
            },
        });

        // The case is saved: if its new subject then fails, say so rather than fail the request,
        // or a retry would make a second case. The subject can be added from the case page.
        let subject = null;
        let subjectFailed = false;
        try {
            subject = await subjectForCreatedCase(newCase, subjectChoice, ownerSub);
        } catch (err) {
            console.warn('[cases] New case saved without its subject:', err.message);
            subjectFailed = true;
        }

        // As GET /api/cases has them: the creator owns it, so is its admin.
        res.status(201).json({
            case: { ...newCase, subject, myRole: 'admin', canChangeSubject: canChangeSubject('admin') },
            ...(subjectFailed ? { subjectFailed: true } : {}),
        });
    }));

    /**
     * Update a case. Owner or admin only.
     * Body: any subset of { title, description, status }
     */
    app.patch('/api/cases/:id', ...auth, asyncHandler(async (req, res) => {
        const payload  = getPayloadClient();
        const existing = await payload.findByID({ collection: 'cases', id: req.params.id });
        if (!existing) throw new NotFoundError('Case not found');
        await assertCaseAccess(existing, req, 'admin');

        const updates = {};
        if (req.body?.title       !== undefined) updates.title       = String(req.body.title).trim();
        if (req.body?.description !== undefined) updates.description = req.body.description;
        if (req.body?.status      !== undefined) updates.status      = req.body.status;

        if (Object.keys(updates).length === 0) {
            return res.json({ case: existing });
        }

        const updated = await payload.update({ collection: 'cases', id: req.params.id, data: updates });
        res.json({ case: updated });
    }));

    /**
     * Delete a case. Owner or admin only.
     * Also deletes all attachments and their stored files; the case stays if any file can't be deleted.
     */
    app.delete('/api/cases/:id', ...auth, asyncHandler(async (req, res) => {
        const payload  = getPayloadClient();
        const existing = await payload.findByID({ collection: 'cases', id: req.params.id });
        if (!existing) throw new NotFoundError('Case not found');
        await assertCaseAccess(existing, req, 'admin');

        const attachments = await payload.find({
            collection: 'attachments',
            where: { case: { equals: req.params.id } },
            depth: 0,
            pagination: false,
        });
        let allRemoved = true;
        for (const att of attachments.docs) {
            if (!await removeAttachment(payload, att)) allRemoved = false;
        }
        if (!allRemoved) throw InternalError.fromKey('file.case_delete_failed');

        // These `case` columns are NOT NULL with ON DELETE SET NULL, so leftover rows block the delete.
        const caseWhere = { case: { equals: Number(req.params.id) } };
        for (const collection of ['attachments', 'case-comments', 'case-invites', 'case-workflows', 'case-workflow-requesters']) {
            await payload.delete({ collection, where: caseWhere });
        }
        await removeAllGroupAccessForCase(req.params.id);

        await payload.delete({ collection: 'cases', id: req.params.id });
        res.status(204).end();
    }));

    // ── Attachment endpoints ────────────────────────────────────────────────

    /**
     * List attachments for a case. Any collaborator can read.
     */
    app.get('/api/cases/:id/attachments', ...auth, asyncHandler(async (req, res) => {
        const payload = getPayloadClient();
        const doc = await payload.findByID({ collection: 'cases', id: req.params.id });
        if (!doc) throw new NotFoundError('Case not found');
        await assertCaseAccess(doc, req, 'read_only');

        const result = await payload.find({
            collection: 'attachments',
            where: { case: { equals: req.params.id } },
            sort: 'createdAt',
            limit: 500,
        });

        const attachments = result.docs.map((att) => ({
            ...att,
            ...attachmentOpenFlags(att.original_filename, att.mime_type),
        }));

        res.set('Cache-Control', 'no-store');
        res.json({ attachments });
    }));

    /**
     * Download a single attachment. Owner or admin only.
     * Returns a presigned URL redirect (object backend) or streams bytes (local).
     */
    app.get('/api/cases/:id/attachments/:attachmentId', ...auth, asyncHandler(async (req, res) => {
        const payload = getPayloadClient();

        const caseDoc = await payload.findByID({ collection: 'cases', id: req.params.id });
        if (!caseDoc) throw new NotFoundError('Case not found');
        await assertCaseAccess(caseDoc, req, 'read_only');

        const att = await payload.findByID({ collection: 'attachments', id: req.params.attachmentId });
        if (!att || String(att.case?.id ?? att.case) !== String(req.params.id)) {
            throw new NotFoundError('Attachment not found');
        }

        // Case files may hold identifying details: browsers keep no copy in their cache, so
        // nothing is left behind on a shared computer after sign-out.
        res.setHeader('Cache-Control', 'no-store');
        const presigned = await storage.getPresignedReadUrl(att.storage_key, 300);
        if (presigned) {
            return res.redirect(302, presigned);
        }

        const stream = await storage.openReadStream(att.storage_key).catch((err) => {
            throw err?.code === 'ENOENT' ? NotFoundError.fromKey('file.missing_on_server') : err;
        });
        res.setHeader('Content-Type',        att.mime_type || 'application/octet-stream');
        res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(att.original_filename)}"`);
        if (att.size_bytes) res.setHeader('Content-Length', att.size_bytes);
        stream.on('error', () => res.destroy()); // cut short, so the browser sees a failed download
        res.on('close', () => stream.destroy()); // cancelled: let go of the file
        stream.pipe(res);
    }));

    /**
     * Delete an attachment. Its uploader (while they can still edit the case) or a case admin.
     * ?replacedBy=<attachment id>: a save replaced it with that file of the same case, so Full Slicer
     * seats that have it open carry on (caseAccessGuard.js).
     */
    app.delete('/api/cases/:id/attachments/:attachmentId', ...auth, asyncHandler(async (req, res) => {
        const payload = getPayloadClient();

        const caseDoc = await payload.findByID({ collection: 'cases', id: req.params.id });
        if (!caseDoc) throw new NotFoundError('Case not found');
        const role = await assertCaseAccess(caseDoc, req, 'collaborator');

        const att = await payload.findByID({ collection: 'attachments', id: req.params.attachmentId });
        if (!att || String(att.case?.id ?? att.case) !== String(req.params.id)) {
            throw new NotFoundError('Attachment not found');
        }

        if (role !== 'admin' && (!req.user.keycloakSub || att.uploaded_by !== req.user.keycloakSub)) throw new ForbiddenError();

        if (isDocId(req.query?.replacedBy)) {
            const newer = await payload.findByID({ collection: 'attachments', id: req.query.replacedBy, depth: 0, disableErrors: true });
            if (newer && String(newer.case?.id ?? newer.case) === String(req.params.id)) noteFileReplaced(att.id, newer.id);
        }

        if (!await removeAttachment(payload, att)) throw InternalError.fromKey('file.delete_failed');
        res.status(204).end();
    }));

    // ── Comment endpoints ───────────────────────────────────────────────────

    /**
     * List comments for a case. Any collaborator can read.
     * Author display names are resolved from Keycloak at read time.
     */
    app.get('/api/cases/:id/comments', ...auth, asyncHandler(async (req, res) => {
        const payload = getPayloadClient();
        const doc = await payload.findByID({ collection: 'cases', id: req.params.id });
        if (!doc) throw new NotFoundError('Case not found');
        await assertCaseAccess(doc, req, 'read_only');

        const result = await payload.find({
            collection: 'case-comments',
            where: { case: { equals: req.params.id } },
            sort: 'createdAt',
            limit: 500,
        });

        // Resolve author and @mentioned names from Keycloak in one pass (skip sqlite: bridge IDs)
        const uniqueSubs = [...new Set([
            ...result.docs.map(c => c.author_id).filter(id => id && !id.startsWith('sqlite:')),
            ...result.docs.flatMap(c => mentionedSubs(c.body)),
        ])];
        const nameMap = {};
        const avatarMap = {};
        const authorSubs = new Set(result.docs.map(c => c.author_id));
        await Promise.all(uniqueSubs.map(async (sub) => {
            const [user, avatarUrl] = await Promise.all([
                getKeycloakUser(sub),
                authorSubs.has(sub) ? avatarUrlFor(sub) : null,
            ]);
            if (user) nameMap[sub] = displayNameWithoutEmail(user) || null; // never the email (username)
            avatarMap[sub] = avatarUrl;
        }));

        const comments = result.docs.map(c => {
            const isKcSub = c.author_id && !c.author_id.startsWith('sqlite:');
            const name = nameMap[c.author_id] || null;
            const author = (isKcSub || name)
                ? { name, avatarUrl: isKcSub ? avatarMap[c.author_id] || null : null }
                : undefined;
            return { ...c, author, mentions: mentionNames(c.body, nameMap) };
        });

        res.set('Cache-Control', 'no-store');
        res.json({ comments });
    }));

    /**
     * Post a comment on a case. Any collaborator may comment.
     * Body: { text: string }
     */
    app.post('/api/cases/:id/comments', ...auth, asyncHandler(async (req, res) => {
        const payload = getPayloadClient();
        const doc = await payload.findByID({ collection: 'cases', id: req.params.id });
        if (!doc) throw new NotFoundError('Case not found');
        await assertCaseAccess(doc, req, 'read_only');

        const body = String(req.body?.text || req.body?.comment || '').trim();
        if (!body) throw new ValidationError('Comment text is required');
        if (body.length > 5000) throw new ValidationError('Comment is too long (max 5000 characters)');

        const authorId = req.user.keycloakSub;
        if (!authorId) throw new ForbiddenError('A Keycloak identity is required to comment on cases');

        const comment = await payload.create({
            collection: 'case-comments',
            data: {
                case:      parseInt(req.params.id, 10),
                body,
                author_id: authorId,
            },
        });

        // Resolve author name so the frontend can display it immediately
        const kcUser = await getKeycloakUser(authorId);
        const authorName = displayNameWithoutEmail(kcUser) || null;

        // Fire mention notifications for any @<kc-sub-uuid> patterns in the comment body
        const mentioned = new Set(mentionedSubs(body));
        const uuidNameMap = new Map();
        if (mentioned.size > 0) {
            const caseTitle = doc.title || 'a case';

            // Resolve @uuid → @DisplayName in the notification body so recipients see names
            for (const sub of mentioned) {
                try {
                    const kcUser = await getKeycloakUser(sub);
                    if (kcUser) {
                        const name = displayNameWithoutEmail(kcUser) || msg('user_lookup.unnamed_member');
                        uuidNameMap.set(sub, name);
                    }
                } catch { /* keep uuid on lookup failure */ }
            }
            let resolvedBody = body;
            for (const [uuid, name] of uuidNameMap) {
                resolvedBody = resolvedBody.replace(new RegExp(`@${uuid}`, 'gi'), `@${name}`);
            }
            const notifBody = resolvedBody.slice(0, 200);

            for (const sub of mentioned) {
                if (sub === authorId) continue; // don't notify yourself
                try {
                    if (!(await shouldNotifyMention(doc, sub))) continue;
                    // App user id = Keycloak sub (what /api/notifications reads).
                    await createNotification({
                        userId: sub,
                        type: 'mention',
                        title: `${authorName || 'Someone'} mentioned you in "${caseTitle}"`,
                        body: notifBody,
                        caseId: String(req.params.id),
                    });
                } catch (err) {
                    console.warn('[cases] mention notification skipped:', err.message);
                }
            }
        }

        res.status(201).json({
            comment: {
                ...comment,
                author: authorName ? { name: authorName, avatarUrl: await avatarUrlFor(authorId) } : undefined,
                mentions: mentionNames(body, Object.fromEntries(uuidNameMap)),
            },
        });
    }));

    /**
     * Stage a case attachment (stored under caseFiles/{uploadId}) into a local Full Slicer
     * seat and return the viewer URL.
     */
    app.post('/api/cases/:id/attachments/:attachmentId/open-local-full-slicer', ...auth, asyncHandler(async (req, res) => {
        console.log(`[cases] open-local-full-slicer caseId=${req.params.id} attachmentId=${req.params.attachmentId} userId=${req.user?.id}`);
        const payload = getPayloadClient();

        const caseDoc = await payload.findByID({ collection: 'cases', id: req.params.id });
        if (!caseDoc) throw new NotFoundError('Case not found');
        await assertCaseAccess(caseDoc, req, 'read_only');

        const att = await payload.findByID({ collection: 'attachments', id: req.params.attachmentId });
        if (!att || String(att.case?.id ?? att.case) !== String(req.params.id)) {
            throw new NotFoundError('Attachment not found');
        }

        const { canOpenInSlicer } = attachmentOpenFlags(att.original_filename, att.mime_type);
        if (!canOpenInSlicer) {
            throw new ValidationError('This file type cannot be opened in Slicer');
        }

        // FileStore writes files flat: storage_key = 'caseFiles/{uploadId}' → resolve from CWD
        const sourcePath = path.resolve(att.storage_key);
        const fileName = att.original_filename;

        // The workflow's startup configuration, checked like a saved workflow's. SimplifiedViewer
        // starts through the seat's own simplified mode; any other module is selected after loading.
        const startupConfig = sanitizeStartupConfig(req.body?.startupConfig);
        const useSimplifiedViewer = startupConfig.module === SIMPLIFIED_VIEWER_MODULE;
        const startModule = useSimplifiedViewer ? null : startupConfig.module || null;
        const launcherUserId = String(req.user.id);
        const seatId = parseOptionalSeatId(req.body?.seatId);
        // Never reuse a seat (or its folder) holding copies from a case they've lost.
        await enforceCaseAccessOnAllSeats(req.user);

        let session;
        try {
            session = await ensureSlicerGuiSession({
                userId: launcherUserId,
                seatId,
                useSimplifiedViewer,
                requireSlicerUiReady: false,
            });
        } catch (err) {
            console.warn('[cases] Full Slicer seat failed:', err.message || err);
            throw new ValidationError("Couldn't start the viewer. Please try again in a moment.");
        }

        const stagedKey = `pl-${att.id}`;
        const staged = await stageCachedFileForSlicerGui({
            sourcePath,
            stagedKey,
            fileName,
            launcherUserId,
            useSimplifiedViewer,
            startModule,
            seatId: session.seatId,
        });
        patchSessionMetadata(SESSION_KINDS.SLICER_GUI, session.sessionKey, {
            lastLoadedFileId: stagedKey,
            lastLoadedFileName: staged.fileName,
            sceneLoaded: false,
        });
        writeLastLoadedFile(launcherUserId, {
            fileId: stagedKey,
            fileName: staged.fileName,
            useSimplifiedViewer,
            sceneLoaded: false,
            seatId: session.seatId,
        });

        const viewerPath = buildSlicerGuiViewerPath(launcherUserId, session.seatId);
        // The browser's origin (nginx forwards it; Express trusts one proxy hop for req.protocol).
        const origin = `${req.protocol}://${req.get('x-forwarded-host') || req.get('host')}`;
        const slicerGuiUrl = `${origin}${viewerPath.startsWith('/') ? viewerPath : `/${viewerPath}`}`;

        res.json({
            slicerGuiUrl,
            vncPath: viewerPath,
            sessionId: session.containerName,
            sessionToken: session.sessionToken,
            // The browser hands this to noVNC in a URL fragment, never a query (kept out of logs).
            vncPassword: session.vncPassword,
            seatId: session.seatId,
            maxSeats: session.maxSeats,
            userId: launcherUserId,
            fileName: staged.fileName,
            containerPath: staged.containerPath || null,
            useSimplifiedViewer,
            sessionReused: session.reused === true,
            sceneReloaded: true,
            stagedKey,
            sessionTtlSeconds: getSessionTtlSeconds(),
            warmIdleSeconds: getWarmIdleTtlSeconds(),
        });
    }));

}
