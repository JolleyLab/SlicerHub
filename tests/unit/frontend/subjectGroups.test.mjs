import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupCasesBySubject, sortBySubject } from '../../../dev/utils/subjectGroups.js';

const A = { id: 1, code: 'S-AAA-AAA', createdAt: '2026-12-01' };
const B = { id: 2, code: 'S-BBB-BBB' };

test('cases are grouped by subject in the order given, with no-subject cases last', () => {
    const rows = [
        { id: 10, subject: B },
        { id: 11 },
        { id: 12, subject: A },
        { id: 13, subject: B },
        { id: 14, subject: null },
    ];
    assert.deepEqual(groupCasesBySubject(rows).map(({ subject, cases }) => [subject?.code ?? null, cases.map((c) => c.id)]), [
        ['S-BBB-BBB', [10, 13]],
        ['S-AAA-AAA', [12]],
        [null, [11, 14]],
    ]);
});

test('a group\'s subject is just its id and code; no groups for no cases', () => {
    assert.deepEqual(groupCasesBySubject([{ id: 10, subject: A }])[0].subject, { id: 1, code: 'S-AAA-AAA' });
    assert.deepEqual(groupCasesBySubject([]), []);
    assert.deepEqual(groupCasesBySubject([{ id: 10 }]), [{ subject: null, cases: [{ id: 10 }] }]);
});

test('a subject not filled in (an id alone) counts as no subject', () => {
    assert.deepEqual(groupCasesBySubject([{ id: 10, subject: 1 }]).map((g) => g.subject), [null]);
});

test('sorting by subject: codes A to Z, no subject last, the given order kept within each', () => {
    const rows = [
        { id: 10, subject: B },
        { id: 11 },
        { id: 12, subject: A },
        { id: 13, subject: B },
        { id: 14, subject: null },
        { id: 15, subject: A },
    ];
    assert.deepEqual(sortBySubject(rows).map((r) => r.id), [12, 15, 10, 13, 11, 14]);
    assert.deepEqual(rows.map((r) => r.id), [10, 11, 12, 13, 14, 15]); // a copy
});
