/**
 * Shared normalizers: convert server events/notifications into the activity card shape
 * { id, category, title, detail?, at, caseId?, caseTitle? } used by home-page and notification-bell.
 */

import { t } from '../i18n/index.js';

const ROLE_LABEL_KEYS = {
    admin: 'roles.admin',
    collaborator: 'roles.collaborator',
    observer: 'roles.observer',
    read_only: 'roles.readOnly'
};

export function roleLabel(role) {
    const key = ROLE_LABEL_KEYS[role];
    return key ? t(key) : String(role || '');
}

/** Requester names for a workflow request: "A", "A and B", "A and 2 others". `someone` stands in for a missing name. */
export function requesterText(names, someone = t('caseWorkflows.someone')) {
    const shown = names.map((n) => n || someone);
    if (shown.length <= 2) return shown.join(` ${t('caseWorkflows.and')} `);
    return t('caseWorkflows.nameAndOthers', { name: shown[0], count: shown.length - 1 });
}

/** Invite event from /api/cases/activity/recent → activity card shape. */
export function eventToActivity(event) {
    const sent = event.type === 'invite_sent';
    return {
        id: event.id,
        category: 'collaboration',
        title: t(sent ? 'home.activity.inviteSentTitle' : 'home.activity.inviteApprovedTitle', {
            actor: event.actorIsMe ? t('home.activity.you') : (event.actorName || t('home.activity.someone')),
            invitee: event.inviteeName || event.inviteeEmail || t('home.activity.someoneLower'),
            case: event.caseTitle || t('home.invite.untitledCase')
        }),
        detail: t('home.card.asRole', { role: roleLabel(event.proposedRole) }),
        at: event.at,
        caseId: event.caseId,
        caseTitle: event.caseTitle,
        inviteId: event.inviteId
    };
}

/**
 * Stored notifications that are Recent activity (things that happened, nothing to do), and their
 * card category. A case leaving a subject (backend services/subjects.js) is news for the people
 * who relied on the grouping, not a task.
 */
export const ACTIVITY_NOTIFICATION_CATEGORY = Object.freeze({
    mention: 'mention',
    subject_case_left: 'collaboration'
});

/** A notification from /api/notifications (one of the above) → activity card shape; its card opens the case. */
export function notificationToActivity(notification) {
    return {
        id: `notif:${notification.id}`,
        category: ACTIVITY_NOTIFICATION_CATEGORY[notification.type],
        opensCase: true,
        title: notification.title || t('home.activity.mentionTitle'),
        detail: notification.body || null,
        at: notification.created_at,
        caseId: notification.case_id || notification.caseId || null,
        caseTitle: notification.caseTitle || null
    };
}

/** COMMENT_POSTED event → activity card shape. */
export function commentToActivity(event) {
    return {
        id: event.id,
        category: 'comment',
        title: t('home.activity.commentTitle', {
            actor: event.actorName || t('home.activity.someone'),
            case: event.caseTitle || t('home.invite.untitledCase')
        }),
        detail: event.commentBody || null,
        at: event.at,
        caseId: event.caseId,
        caseTitle: event.caseTitle
    };
}

/** ATTACHMENT_UPLOADED event → activity card shape. */
export function attachmentToActivity(event) {
    return {
        id: event.id,
        category: 'attachment',
        title: t('home.activity.attachmentTitle', {
            actor: event.actorIsMe ? t('home.activity.you') : (event.actorName || t('home.activity.someone')),
            case: event.caseTitle || t('home.invite.untitledCase')
        }),
        detail: event.fileName || null,
        at: event.at,
        caseId: event.caseId,
        caseTitle: event.caseTitle
    };
}
