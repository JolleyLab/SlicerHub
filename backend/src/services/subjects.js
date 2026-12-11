/**
 * Subjects: the person (patient or research participant) cases are about, known only by a code
 * SlicerHub generates (collections.js › Subjects). Routes: routes/subjects.js.
 */

import { randomInt } from 'node:crypto';
import { getPayloadClient } from '../payload/index.js';
import { ForbiddenError, InternalError, NotFoundError, ValidationError } from '../utils/errors.js';
import { isDocId } from '../utils/validation.js';
import { caseAdminSubs, getCaseRoleForSub, isSiteAdmin, loadCaseWithAccess, roleAtLeast, visibleCases } from '../utils/caseAccess.js';
import { createNotification } from './notifications.js';
import { msg } from '../i18n/index.js';

export const SUBJECTS = 'subjects';

// ── Who may do what ──────────────────────────────────────────────────────────
// Every subject permission is decided here, so a rework of case permissions changes this section
// only. Today a subject has no access rules of its own: it follows the cases linked to it.

/** The role on a case needed to change its subject: start a new one for it, link it, or unlink it. */
export const SUBJECT_LINK_MIN_ROLE = 'admin';

/** Whether someone with `role` on a case may change its subject; sent with the case list, so the page doesn't repeat the rule. */
export const canChangeSubject = (role) => roleAtLeast(role, SUBJECT_LINK_MIN_ROLE);

/**
 * Whether the requester may manage subjects (the Subjects admin page: find any subject, merge
 * duplicates): site admins only, for now (an IT / records role after the permissions overhaul).
 * A merge regroups every case of a subject and makes its code lead to another for everyone, so it
 * isn't a case admin's call; they can move their own cases one by one. Sent by GET /api/auth/me.
 */
export const canManageSubjects = (req) => isSiteAdmin(req.user);

/** A case the requester may change the subject of. Throws NotFoundError / ForbiddenError otherwise. */
export async function loadCaseForSubjectChange(caseId, req) {
    const { caseDoc } = await loadCaseWithAccess(caseId, req, SUBJECT_LINK_MIN_ROLE);
    return caseDoc;
}

/** subjectForNewCase's answer for `{ newSubject: true }`: make one once the case exists. */
export const START_NEW_SUBJECT = Object.freeze({ startNew: true });

/**
 * The subject a new case asks for, from POST /api/cases, checked before the case is made (so a
 * refused subject makes no case): an existing one the creator can see (`{ subjectId }`),
 * START_NEW_SUBJECT (`{ newSubject: true }`; made by subjectForCreatedCase once the case exists,
 * so a failed case leaves no unused code behind), or null for neither. The creator owns the case
 * and so is its admin, which SUBJECT_LINK_MIN_ROLE allows.
 */
export async function subjectForNewCase(req, { newSubject, subjectId } = {}) {
    const wantsOne = newSubject === true || (subjectId != null && subjectId !== '');
    if (!wantsOne) return null;
    if (!canChangeSubject(CREATOR_ROLE)) throw new ForbiddenError();
    if (newSubject === true) return START_NEW_SUBJECT;
    return (await loadVisibleSubject(req, subjectId)).subject;
}

/** A case's creator owns it, and so has this role on it. */
const CREATOR_ROLE = 'admin';

/** The subject of a just-created case, as subjectForNewCase chose: { id, code } or null. */
export async function subjectForCreatedCase(caseDoc, choice, createdBy) {
    if (choice !== START_NEW_SUBJECT) return choice ? { id: choice.id, code: choice.code } : null;
    const subject = await startSubjectForCase(caseDoc, createdBy);
    return { id: subject.id, code: subject.code };
}

/**
 * The requester's cases whose subject meets `condition` (`{ equals: id }`, or `{ exists: true }`
 * for any), newest first, each with their role on it as `myRole`. Seeing one of a subject's cases
 * is what lets someone see the subject, and they see only those of its cases.
 */
export async function visibleSubjectCases(req, condition) {
    const { where, roleOf } = await visibleCases(req);
    const { docs } = await getPayloadClient().find({
        collection: 'cases',
        where: { and: [where, { subject: condition }].filter((w) => Object.keys(w).length) },
        sort: '-createdAt',
        depth: 0,
        pagination: false,
    });
    return docs.map((doc) => ({ ...doc, myRole: roleOf(doc) }));
}

/**
 * A subject the requester can see, with the cases of it they can see; to view it, or to link
 * another case to it. Not found otherwise, the same as for a subject that doesn't exist.
 */
export async function loadVisibleSubject(req, id) {
    const notFound = () => NotFoundError.fromKey('subject.not_found');
    if (!isDocId(id)) throw notFound();
    const currentId = await currentSubjectId(id);
    const cases = await visibleSubjectCases(req, { equals: currentId });
    const subject = cases.length
        ? await getPayloadClient().findByID({ collection: SUBJECTS, id: currentId, depth: 0, disableErrors: true })
        : null;
    if (!subject) throw notFound();
    return { subject, cases };
}

// ── Codes ────────────────────────────────────────────────────────────────────

/** Crockford base32: digits and capitals without I, L, O and U, so a code can't be misread. */
const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_LENGTH = 6; // ~10⁹ codes; the unique index catches the rare repeat (createSubject)

/**
 * A new random code, e.g. "S-4F7-K2Q". Random, not counted, so it says nothing about the person or
 * when they were added. A label, not a secret: knowing a code gives no access (see above).
 */
export function newSubjectCode() {
    const chars = Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
    return `S-${chars.slice(0, 3)}-${chars.slice(3)}`;
}

/**
 * A code as people type it, for matching: any case, dashes and spaces ignored, and O, I and L read
 * as the digits 0 and 1 (Crockford). Apply to both sides, so "s4f7k2q" and "4f7 k2q" both find "S-4F7-K2Q".
 */
export const normalizeSubjectCode = (text) => String(text ?? '')
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');

// ── Changes ──────────────────────────────────────────────────────────────────

/** A new subject. Another try if the code is already taken (the unique index refuses it). */
export async function createSubject() {
    for (let attempt = 1; ; attempt++) {
        try {
            return await getPayloadClient().create({ collection: SUBJECTS, data: { code: newSubjectCode() } });
        } catch (err) {
            if (attempt >= 3) throw err;
        }
    }
}

const MAX_MERGE_HOPS = 20; // a guard: merges never make a loop (a merged subject has no cases to merge again)

/**
 * The subject `id` is now: itself, or, if it was merged into another (`merged_into`), that one
 * (following later merges too). So an old code from a site's records still finds the person.
 */
export async function currentSubjectId(id) {
    let current = Number(id);
    for (let hops = 0; hops < MAX_MERGE_HOPS; hops++) {
        const subject = await getPayloadClient().findByID({ collection: SUBJECTS, id: current, depth: 0, disableErrors: true });
        const next = subject?.merged_into?.id ?? subject?.merged_into;
        if (next == null) break;
        current = Number(next);
    }
    return current;
}

/**
 * Merge subject `fromId` into `intoId`: two codes made for one person. Only for those who may
 * (canManageSubjects). Every case of `from` they may change the subject of moves to `into`; for a
 * site admin that's all of them. Once `from` has no cases, it's marked merged into `into`, so its
 * code leads there. Both must be subjects the requester can see. Returns { into, movedIds,
 * keptVisible } (cases they can see but couldn't move, should the rule ever allow less than all;
 * never a count of cases they can't see).
 *
 * Tells no one: like linking, a merge splits no grouping (every case stays with the others), and
 * the old code still finds them. Should the rule ever leave cases behind, tell their admins once
 * per merge then, not once per moved case.
 */
export async function mergeSubject(req, fromId, intoId) {
    if (!canManageSubjects(req)) throw new ForbiddenError();
    if (intoId == null || intoId === '') throw ValidationError.fromKey('subject.merge_into_required');
    const [from, into] = await Promise.all([loadVisibleSubject(req, fromId), loadVisibleSubject(req, intoId)]);
    if (String(from.subject.id) === String(into.subject.id)) throw ValidationError.fromKey('subject.merge_same');
    const movable = from.cases.filter((doc) => canChangeSubject(doc.myRole));
    if (!movable.length) throw new ForbiddenError();
    // One case at a time; if one fails, say how many moved. Merging again moves the rest (the old
    // subject still has them, so it's still found), and only then is it marked merged.
    let moved = 0;
    try {
        for (const doc of movable) {
            await setCaseSubject(doc, into.subject, req.user.keycloakSub, { notify: false });
            moved += 1;
        }
    } catch (err) {
        console.warn('[subjects] merge stopped partway:', err.message);
        throw InternalError.fromKey('subject.merge_partial', { moved, total: movable.length, from: from.subject.code });
    }

    // Mark it where `into` leads now: another merge at the same moment may have moved `into` on,
    // or (merging the other way) back to `from`, which would make a loop; leave it unmarked then.
    const payload = getPayloadClient();
    const [{ totalDocs: left }, intoNow] = await Promise.all([
        payload.count({ collection: 'cases', where: { subject: { equals: from.subject.id } } }),
        currentSubjectId(into.subject.id),
    ]);
    if (!left && String(intoNow) !== String(from.subject.id)) {
        await payload.update({ collection: SUBJECTS, id: from.subject.id, data: { merged_into: intoNow } });
    }
    return { into: into.subject, movedIds: movable.map((doc) => doc.id), keptVisible: from.cases.length - movable.length };
}

/**
 * A new subject for a case (moving it off any it had), by `changedBy`. If linking fails, the new
 * subject is removed: never linked, nothing refers to its code (the one time a subject is deleted).
 */
export async function startSubjectForCase(caseDoc, changedBy) {
    const subject = await createSubject();
    try {
        await setCaseSubject(caseDoc, subject, changedBy);
    } catch (err) {
        await getPayloadClient().delete({ collection: SUBJECTS, id: subject.id }).catch(() => {});
        throw err;
    }
    return subject;
}

/** A case's subject id, whether the case was loaded with its subject or just the id; null for none. */
export const subjectIdOf = (caseDoc) => caseDoc?.subject?.id ?? caseDoc?.subject ?? null;

/**
 * Link a case to a subject ({ id, code }; null: unlink it), by the person with Keycloak sub
 * `changedBy`. The subject it leaves is kept, even with no cases left: its code may be in a site's
 * records or the audit log, and keeping it means a code is never handed out twice. Removing
 * unused subjects, if ever, is a retention rule (services/dataRetention.js), not a side effect.
 * Leaving a subject tells those who relied on it (notifyCaseLeftSubject), unless `notify` is false
 * (a merge, which keeps every case together).
 */
export async function setCaseSubject(caseDoc, subject, changedBy, { notify = true } = {}) {
    const previous = subjectIdOf(caseDoc);
    if (String(previous) === String(subject?.id ?? null)) return;
    await getPayloadClient().update({ collection: 'cases', id: caseDoc.id, data: { subject: subject?.id ?? null } });
    if (previous != null && notify) await notifyCaseLeftSubject(caseDoc, previous, subject, changedBy);
}

/**
 * A case left a subject (unlinked, or moved to `now`): tell whoever may have relied on the two
 * being grouped. That's the admins of the subject's remaining cases who can also see this case:
 * anyone else never saw it under the subject, and telling them would reveal a case they can't
 * see. Codes only, never case titles. Linking tells no one (it's checked when it's done).
 * Never throws: a failed notification mustn't undo the change.
 */
async function notifyCaseLeftSubject(caseDoc, leftId, now, changedBy) {
    try {
        const payload = getPayloadClient();
        const [left, { docs: remaining }] = await Promise.all([
            payload.findByID({ collection: SUBJECTS, id: leftId, depth: 0, disableErrors: true }),
            payload.find({ collection: 'cases', where: { subject: { equals: leftId } }, depth: 0, pagination: false }),
        ]);
        const admins = new Set((await Promise.all(remaining.map(caseAdminSubs))).flat());
        admins.delete(changedBy);
        const subs = [...admins];
        const seesCase = await Promise.all(subs.map((sub) => getCaseRoleForSub(caseDoc, sub)));
        const title = msg('subject.case_left_title', { code: left?.code ?? '' });
        const body = now ? msg('subject.case_left_moved', { code: now.code }) : msg('subject.case_left_unlinked');
        await Promise.all(subs.filter((_, i) => seesCase[i]).map((userId) => createNotification({
            userId, type: 'subject_case_left', title, body, caseId: String(caseDoc.id),
        })));
    } catch (err) {
        console.warn('[subjects] case-left notification skipped:', err.message);
    }
}
