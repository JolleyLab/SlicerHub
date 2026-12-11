import { test } from 'node:test';
import assert from 'node:assert/strict';
import { subjectChangeText } from '../../../dev/utils/subjectChange.js';
import en from '../../../dev/i18n/locales/en.js';

const A = { id: 1, code: 'S-AAA-AAA' };
const B = { id: 2, code: 'S-BBB-BBB' };

test('a case with no subject: start one or link one, and "None" changes nothing', () => {
    assert.deepEqual(subjectChangeText(null, { kind: 'new' }), { action: 'subjects.startNew', explain: 'subjects.explainNew', vars: { from: null } });
    assert.deepEqual(subjectChangeText(null, { kind: 'existing', subject: B }), { action: 'subjects.linkTo', explain: null, vars: { from: null, to: B.code } });
    assert.equal(subjectChangeText(null, { kind: 'none' }), null);
    assert.equal(subjectChangeText(null, null), null);
});

test('a case with a subject: every change names the code it leaves', () => {
    assert.deepEqual(subjectChangeText(A, { kind: 'new' }).explain, 'subjects.explainNewMove');
    assert.deepEqual(subjectChangeText(A, { kind: 'existing', subject: B }), {
        action: 'subjects.moveTo', explain: 'subjects.explainMove', vars: { from: A.code, to: B.code },
    });
    assert.deepEqual(subjectChangeText(A, { kind: 'none' }), { action: 'subjects.removeFrom', explain: 'subjects.explainRemove', vars: { from: A.code } });
});

test('every key it gives is in the catalog', () => {
    const choices = [{ kind: 'new' }, { kind: 'existing', subject: B }, { kind: 'none' }];
    const keys = [null, A].flatMap((current) => choices.map((c) => subjectChangeText(current, c)))
        .filter(Boolean).flatMap((text) => [text.action, text.explain]).filter(Boolean);
    for (const key of keys) assert.equal(typeof en.subjects[key.split('.')[1]], 'string', key);
});
