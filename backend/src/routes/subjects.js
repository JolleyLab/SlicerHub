/**
 * Subjects (services/subjects.js): grouping cases by the person they're about. Who may do what is
 * decided in the service ("Who may do what"); today, seeing one of a subject's cases lets someone
 * see the subject, and changing a case's subject needs SUBJECT_LINK_MIN_ROLE on that case
 * (GET /api/cases sends canChangeSubject for each case). When a case leaves a subject, the admins
 * of its remaining cases who can see that case are told (setCaseSubject).
 *
 *   GET    /api/subjects?q=        subjects of the requester's cases, most recent case first (`q`: part of a code)
 *   GET    /api/subjects/:id       a subject and the cases of it the requester can see
 *   POST   /api/subjects           { caseId }: a new subject, with that case linked to it
 *   PUT    /api/cases/:id/subject  { subjectId }: link the case to a subject the requester can see
 *   DELETE /api/cases/:id/subject  unlink the case
 *   POST   /api/subjects/:id/merge { intoId }: move its cases to another (canManageSubjects: site admins)
 *   GET    /api/admin/subjects?status=&sort=&page=  every subject, for the Subjects admin page (canManageSubjects)
 *
 * A subject merged into another (merged_into) leads to that one wherever an id is given, and a
 * search by its old code finds that one too (`mergedFrom`).
 */

import { authenticateToken } from '../middleware/authMiddleware.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { getPayloadClient, requirePayload } from '../payload/index.js';
import { ForbiddenError, ValidationError } from '../utils/errors.js';
import {
    SUBJECTS, startSubjectForCase, normalizeSubjectCode, setCaseSubject, mergeSubject, canChangeSubject, canManageSubjects,
    loadCaseForSubjectChange, loadVisibleSubject, visibleSubjectCases,
} from '../services/subjects.js';

/** How many subjects the list returns; `more` says there are others (narrow it with `q`). */
export const SUBJECT_LIST_LIMIT = 20;

/** The admin list: a page's size, and its filters (by status) and orders. */
export const ADMIN_SUBJECT_PAGE_SIZE = 50;
const ADMIN_STATUS = Object.freeze({
    active: (s) => s.caseCount > 0,
    empty: (s) => s.caseCount === 0 && !s.mergedInto,
    merged: (s) => !!s.mergedInto,
    all: () => true,
});
const byCode = (a, b) => a.code.localeCompare(b.code);
const ADMIN_SORT = Object.freeze({
    // Latest case first; subjects with none after, newest subject first.
    recent: (a, b) => String(b.latestCaseAt ?? '').localeCompare(String(a.latestCaseAt ?? ''))
        || String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')) || byCode(a, b),
    code: byCode,
});

const subjectSummary = (subject) => ({ id: subject.id, code: subject.code });
const caseSummary = (doc) => ({
    id: doc.id, title: doc.title, status: doc.status, createdAt: doc.createdAt,
    myRole: doc.myRole, canChangeSubject: canChangeSubject(doc.myRole),
});

/**
 * For a search: the requester's subjects that a merged subject whose old code matches `q` now leads
 * to, not already in `listed`, each with `mergedFrom` (the old code). Every step of a merge chain is
 * a merged subject, so the chains are followed in the rows already loaded (no query per match).
 */
async function subjectsByOldCode(q, visibleById, listed) {
    const { docs: merged } = await getPayloadClient().find({
        collection: SUBJECTS, where: { merged_into: { exists: true } }, depth: 0, pagination: false,
    });
    const intoOf = new Map(merged.map((s) => [String(s.id), String(s.merged_into?.id ?? s.merged_into)]));
    const currentOf = (id) => {
        let current = id;
        for (let hops = 0; intoOf.has(current) && hops < merged.length; hops++) current = intoOf.get(current);
        return current;
    };
    const found = [];
    const seen = new Set(listed.map((s) => String(s.id)));
    for (const old of merged.filter((s) => normalizeSubjectCode(s.code).includes(q))) {
        const current = visibleById.get(currentOf(String(old.id)));
        if (!current || seen.has(String(current.id))) continue;
        seen.add(String(current.id));
        found.push({ ...current, mergedFrom: old.code });
    }
    return found;
}

/**
 * Every subject with its number of cases, latest case date and where it was merged to: codes and
 * counts only, never case titles (those show once one is picked). Worked out in memory from all
 * cases' subject links, fine at an institution's scale; move it into SQL if that grows large.
 */
async function adminSubjectRows(req) {
    const [cases, { docs: subjects }] = await Promise.all([
        visibleSubjectCases(req, { exists: true }),
        getPayloadClient().find({ collection: SUBJECTS, depth: 0, pagination: false }),
    ]);
    const stats = new Map();
    for (const doc of cases) {
        const s = stats.get(String(doc.subject)) || { caseCount: 0, latestCaseAt: null };
        s.caseCount += 1;
        if (!s.latestCaseAt || String(doc.createdAt) > s.latestCaseAt) s.latestCaseAt = String(doc.createdAt);
        stats.set(String(doc.subject), s);
    }
    const codeOf = new Map(subjects.map((s) => [String(s.id), s.code]));
    return subjects.map((s) => {
        const into = s.merged_into?.id ?? s.merged_into;
        return {
            id: s.id,
            code: s.code,
            createdAt: s.createdAt,
            caseCount: 0,
            latestCaseAt: null,
            ...stats.get(String(s.id)),
            mergedInto: into != null ? { id: into, code: codeOf.get(String(into)) ?? '' } : null,
        };
    });
}

export default function subjectRoutes(app) {
    const auth = [authenticateToken, requirePayload];

    app.get('/api/subjects', ...auth, asyncHandler(async (req, res) => {
        const cases = await visibleSubjectCases(req, { exists: true });
        const caseCounts = new Map();
        for (const doc of cases) caseCounts.set(String(doc.subject), (caseCounts.get(String(doc.subject)) || 0) + 1);

        const { docs } = caseCounts.size
            ? await getPayloadClient().find({ collection: SUBJECTS, where: { id: { in: [...caseCounts.keys()].map(Number) } }, depth: 0, pagination: false })
            : { docs: [] };
        const byId = new Map(docs.map((s) => [String(s.id), s]));
        const q = normalizeSubjectCode(req.query.q);
        // caseCounts keeps the cases' order (newest first), so subjects come by their most recent case.
        const matching = [...caseCounts.keys()]
            .map((id) => byId.get(id))
            .filter((s) => s && normalizeSubjectCode(s.code).includes(q));
        if (q) matching.push(...await subjectsByOldCode(q, byId, matching));

        res.set('Cache-Control', 'no-store');
        res.json({
            subjects: matching.slice(0, SUBJECT_LIST_LIMIT).map((s) => ({
                ...subjectSummary(s),
                caseCount: caseCounts.get(String(s.id)),
                ...(s.mergedFrom ? { mergedFrom: s.mergedFrom } : {}),
            })),
            more: matching.length > SUBJECT_LIST_LIMIT,
        });
    }));

    app.get('/api/admin/subjects', ...auth, asyncHandler(async (req, res) => {
        if (!canManageSubjects(req)) throw new ForbiddenError();
        // Own keys only: `?status=constructor` mustn't reach Object's.
        const keep = Object.hasOwn(ADMIN_STATUS, req.query.status) ? ADMIN_STATUS[req.query.status] : ADMIN_STATUS.active;
        const order = Object.hasOwn(ADMIN_SORT, req.query.sort) ? ADMIN_SORT[req.query.sort] : ADMIN_SORT.recent;
        const page = Math.max(Number(req.query.page) || 1, 1);
        const rows = (await adminSubjectRows(req)).filter(keep).sort(order);
        const start = (page - 1) * ADMIN_SUBJECT_PAGE_SIZE;
        res.set('Cache-Control', 'no-store');
        res.json({
            subjects: rows.slice(start, start + ADMIN_SUBJECT_PAGE_SIZE).map(({ createdAt, ...row }) => row),
            total: rows.length,
            hasMore: start + ADMIN_SUBJECT_PAGE_SIZE < rows.length,
        });
    }));

    app.get('/api/subjects/:id', ...auth, asyncHandler(async (req, res) => {
        const { subject, cases } = await loadVisibleSubject(req, req.params.id);
        res.set('Cache-Control', 'no-store');
        res.json({ subject: subjectSummary(subject), cases: cases.map(caseSummary) });
    }));

    app.post('/api/subjects', ...auth, asyncHandler(async (req, res) => {
        const caseDoc = await loadCaseForSubjectChange(req.body?.caseId, req);
        const subject = await startSubjectForCase(caseDoc, req.user.keycloakSub);
        res.status(201).json({ subject: subjectSummary(subject) });
    }));

    app.post('/api/subjects/:id/merge', ...auth, asyncHandler(async (req, res) => {
        const { into, movedIds, keptVisible } = await mergeSubject(req, req.params.id, req.body?.intoId);
        res.json({ subject: subjectSummary(into), movedIds, keptVisible });
    }));

    app.put('/api/cases/:id/subject', ...auth, asyncHandler(async (req, res) => {
        const caseDoc = await loadCaseForSubjectChange(req.params.id, req);
        if (req.body?.subjectId == null || req.body.subjectId === '') throw ValidationError.fromKey('subject.id_required');
        const { subject } = await loadVisibleSubject(req, req.body.subjectId);
        await setCaseSubject(caseDoc, subject, req.user.keycloakSub);
        res.json({ subject: subjectSummary(subject) });
    }));

    app.delete('/api/cases/:id/subject', ...auth, asyncHandler(async (req, res) => {
        const caseDoc = await loadCaseForSubjectChange(req.params.id, req);
        await setCaseSubject(caseDoc, null, req.user.keycloakSub);
        res.status(204).end();
    }));
}
