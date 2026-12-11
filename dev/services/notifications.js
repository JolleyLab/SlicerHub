/** Product notifications API (BFF /api/notifications): the bell and Home "To do". */

import { API_URL } from '../config.js';
import { t } from '../i18n/index.js';
import { readJson as parseJson } from './apiResponse.js';
import { ACTIVITY_NOTIFICATION_CATEGORY } from '../utils/activityItems.js';

function throwError(response, data, fallback) {
    const err = new Error(data?.error?.message || data?.message || fallback);
    err.status = response.status;
    throw err;
}

export async function listNotifications({ unreadOnly = false } = {}) {
    const q = unreadOnly ? '?unread=1' : '';
    const response = await fetch(`${API_URL}/api/notifications${q}`, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store'
    });
    const data = await parseJson(response);
    if (!response.ok) {
        throwError(response, data, t('notifications.loadFailed'));
    }
    return data;
}

export async function markNotificationRead(id) {
    const response = await fetch(`${API_URL}/api/notifications/${encodeURIComponent(id)}/read`, {
        method: 'POST',
        credentials: 'include'
    });
    const data = await parseJson(response);
    if (!response.ok) {
        throwError(response, data, t('notifications.updateFailed'));
    }
    return data;
}

export async function markAllNotificationsRead() {
    const response = await fetch(`${API_URL}/api/notifications/read-all`, {
        method: 'POST',
        credentials: 'include'
    });
    const data = await parseJson(response);
    if (!response.ok) {
        throwError(response, data, t('notifications.markAllFailed'));
    }
    return data;
}

/** The bell was opened: clears its dot. The notifications stay unread. */
export async function markNotificationsSeen() {
    const response = await fetch(`${API_URL}/api/notifications/seen`, {
        method: 'POST',
        credentials: 'include'
    });
    const data = await parseJson(response);
    if (!response.ok) {
        throwError(response, data, t('notifications.updateFailed'));
    }
    return data;
}

/** Remove from inbox; does not cancel pending invites. */
export async function dismissNotification(id) {
    const response = await fetch(`${API_URL}/api/notifications/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        credentials: 'include'
    });
    const data = await parseJson(response);
    if (!response.ok) {
        throwError(response, data, t('notifications.dismissFailed'));
    }
    return data;
}

/** The notifications home-page shows in Recent activity (ACTIVITY_NOTIFICATION_CATEGORY). */
export async function listActivityNotifications() {
    const data = await listNotifications();
    const all = Array.isArray(data.notifications) ? data.notifications : [];
    return all.filter((n) => ACTIVITY_NOTIFICATION_CATEGORY[n.type]);
}

/** Tell any open notification-bell to refetch. */
export function invalidateNotifications() {
    window.dispatchEvent(new CustomEvent('notifications-invalidate'));
}
