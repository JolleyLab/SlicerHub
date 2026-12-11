/**
 * Subjects: the person a case is about, known by a code (backend routes/subjects.js).
 */

import { apiRequest } from './apiResponse.js';

const enc = encodeURIComponent;

/** Subjects of the user's cases, most recent case first: { subjects: [{ id, code, caseCount }], more }. `q`: part of a code. */
export const listSubjects = (q = '') => apiRequest(`/api/subjects${q.trim() ? `?q=${enc(q.trim())}` : ''}`);

/** A subject and the user's cases of it: { subject: { id, code }, cases: [{ id, title, createdAt, … }] }. */
export const getSubject = (id) => apiRequest(`/api/subjects/${enc(id)}`);

/** A new subject for a case (moving it off any it had): resolves to { id, code }. */
export const startSubjectForCase = (caseId) =>
    apiRequest('/api/subjects', { method: 'POST', body: { caseId } }).then((d) => d.subject);

/** Link a case to an existing subject: resolves to { id, code }. */
export const linkCaseToSubject = (caseId, subjectId) =>
    apiRequest(`/api/cases/${enc(caseId)}/subject`, { method: 'PUT', body: { subjectId } }).then((d) => d.subject);

/**
 * Every subject, for the Subjects admin page (site admins): { subjects: [{ id, code, caseCount,
 * latestCaseAt, mergedInto: { id, code } | null }], total, hasMore }. `status`: active (default),
 * empty, merged or all; `sort`: recent (default) or code; `page` from 1.
 */
export const listAdminSubjects = ({ status = 'active', sort = 'recent', page = 1 } = {}) =>
    apiRequest(`/api/admin/subjects?${new URLSearchParams({ status, sort, page: String(page) })}`);

/**
 * Merge subject `id` into `intoId`: its cases the user may change move there.
 * Resolves to { subject: { id, code } (where they went), movedIds, keptVisible }.
 */
export const mergeSubject = (id, intoId) =>
    apiRequest(`/api/subjects/${enc(id)}/merge`, { method: 'POST', body: { intoId } });

export const unlinkCaseSubject = (caseId) => apiRequest(`/api/cases/${enc(caseId)}/subject`, { method: 'DELETE' });
