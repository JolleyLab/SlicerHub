/**
 * What changing a case's subject will do, for the Change subject dialog's wording.
 *
 * `current`: the case's subject ({ code }) or null. `choice`: { kind: 'new' }, { kind: 'existing',
 * subject: { code } } or { kind: 'none' }. Returns catalog keys and their values: `action` (the
 * button), `explain` (what happens, or null) — or null if the choice changes nothing.
 */
export function subjectChangeText(current, choice) {
    const from = current?.code || null;
    switch (choice?.kind) {
        case 'new':
            return { action: 'subjects.startNew', explain: from ? 'subjects.explainNewMove' : 'subjects.explainNew', vars: { from } };
        case 'existing':
            return {
                action: from ? 'subjects.moveTo' : 'subjects.linkTo',
                explain: from ? 'subjects.explainMove' : null,
                vars: { from, to: choice.subject.code },
            };
        case 'none':
            return from ? { action: 'subjects.removeFrom', explain: 'subjects.explainRemove', vars: { from } } : null;
        default:
            return null;
    }
}
