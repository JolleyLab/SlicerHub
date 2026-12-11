/**
 * A sorted copy by subject code (A to Z), cases without a subject last. Stable: within a subject,
 * cases keep the order given (e.g. newest first).
 */
export function sortBySubject(cases = []) {
    const code = (row) => row?.subject?.code || '';
    return [...cases].sort((a, b) => {
        const ca = code(a);
        const cb = code(b);
        if (!ca || !cb) return (!ca) - (!cb);
        return ca.localeCompare(cb);
    });
}

/**
 * Cases grouped by subject, for the case list's "Group by subject": [{ subject: { id, code } | null, cases }].
 * Keeps the order given (sorted and filtered already): a group comes where its first case does, and
 * its cases keep their order. Cases without a subject come last, in one group with `subject: null`.
 */
export function groupCasesBySubject(cases = []) {
    const groups = new Map();
    const none = [];
    for (const row of cases) {
        const subject = row?.subject;
        if (!subject?.code) {
            none.push(row);
            continue;
        }
        const key = String(subject.id);
        if (!groups.has(key)) groups.set(key, { subject: { id: subject.id, code: subject.code }, cases: [] });
        groups.get(key).cases.push(row);
    }
    return [...groups.values(), ...(none.length ? [{ subject: null, cases: none }] : [])];
}
