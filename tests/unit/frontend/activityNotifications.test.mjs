import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACTIVITY_NOTIFICATION_CATEGORY, notificationToActivity } from '../../../dev/utils/activityItems.js';

test('mentions and subject changes are Recent activity whose cards open the case', () => {
    const card = notificationToActivity({
        id: 7, type: 'subject_case_left', title: 'A case was removed from subject S-4F7-K2Q',
        body: 'It’s no longer linked to a subject.', case_id: '12', created_at: '2026-12-09T00:00:00Z',
    });
    assert.deepEqual(card, {
        id: 'notif:7', category: 'collaboration', opensCase: true,
        title: 'A case was removed from subject S-4F7-K2Q', detail: 'It’s no longer linked to a subject.',
        at: '2026-12-09T00:00:00Z', caseId: '12', caseTitle: null,
    });
    assert.equal(notificationToActivity({ id: 8, type: 'mention', case_id: '3' }).category, 'mention');
});

test('only those notifications are activity: workflow outcomes stay in To do', () => {
    assert.deepEqual(Object.keys(ACTIVITY_NOTIFICATION_CATEGORY).sort(), ['mention', 'subject_case_left']);
});
