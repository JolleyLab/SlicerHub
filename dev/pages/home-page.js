import { LitElement, html } from 'lit-element';
import { homePageStyles } from './home-page.styles.js';
import { homePageMobileStyles } from './home-page.mobile.styles.js';
import { collapsibleStyles, collapsibleTitle } from '../styles/collapsible.js';
import { buttonStyles } from '../styles/buttons.js';
import { t } from '../i18n/index.js';
import { loadAppFeatures } from '../services/features.js';
import {
    listCases,
    listInvitesAwaitingMyApproval,
    listRecentActivity,
    approveInvite,
    rejectInvite,
} from '../services/cases.js';
import { invalidateNotifications, listActivityNotifications, markNotificationRead } from '../services/notifications.js';
import { notificationStore } from '../services/notificationStore.js';
import { eventToActivity, notificationToActivity, commentToActivity, attachmentToActivity, roleLabel, requesterText } from '../utils/activityItems.js';
import { listPendingWorkflowRequests, approveCaseWorkflow, declineCaseWorkflowRequest } from '../services/workflows.js';
import { PANEL_TAB } from '../components/case-workflows-panel.js';
import { condensedTime, fullTime } from '../utils/condensedTime.js';
import { ICON_CASES, ICON_TODO, ICON_ACTIVITY, ICON_GEAR } from '../utils/homeIcons.js';
import { visibleColumns, normalizeHomeLayout } from '../utils/homeLayout.js';
import { getCachedUserPreferences } from '../utils/userPreferences.js';
import { loadStoredSet, saveStoredSet, toggledSet } from '../utils/storedSet.js';
import { groupMembersTitle } from '../utils/groupMembersTitle.js';
import '../components/page-layout-template.js';

/** Time-of-day greeting key, so the page feels current without any data behind it. */
function greetingKey(date = new Date()) {
    const hour = date.getHours();
    if (hour < 12) return 'home.greetingMorning';
    if (hour < 18) return 'home.greetingAfternoon';
    return 'home.greetingEvening';
}

const ICON_CHECK = html`
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path fill="currentColor" d="M12 2a10 10 0 100 20 10 10 0 000-20zm-1.2 14.4l-4-4 1.4-1.4 2.6 2.6 5-5 1.4 1.4-6.4 6.4z"></path>
    </svg>`;

const ICON_PEOPLE = html`
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path fill="currentColor" d="M9 11a4 4 0 100-8 4 4 0 000 8zm8 0a3 3 0 100-6 3 3 0 000 6zM9 13c-3.3 0-7 1.7-7 4.5V20h14v-2.5C16 14.7 12.3 13 9 13zm8 0c-.5 0-1 0-1.5.1 1.5 1 2.5 2.5 2.5 4.4V20h5v-2.5c0-2.4-3.1-4.5-6-4.5z"></path>
    </svg>`;

const ICON_MENTION = html`
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path fill="currentColor" d="M12 2a10 10 0 100 20h4v-2h-4a8 8 0 118-8v1.2a1.8 1.8 0 01-3.6 0V12a4.4 4.4 0 10-1.3 3.1 3.8 3.8 0 006.9-2V12A10 10 0 0012 2zm0 13.6a2.6 2.6 0 110-5.2 2.6 2.6 0 010 5.2z"></path>
    </svg>`;

const ICON_TASK = html`
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path fill="currentColor" d="M19 3H5a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2V5a2 2 0 00-2-2zm-8.2 13.4l-3.9-3.9 1.4-1.4 2.5 2.5 5.6-5.6 1.4 1.4-7 7z"></path>
    </svg>`;

const ICON_COMMENT = html`
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path fill="currentColor" d="M20 2H4a2 2 0 00-2 2v18l4-4h14a2 2 0 002-2V4a2 2 0 00-2-2zm-2 10H6V10h12v2zm0-3H6V7h12v2z"></path>
    </svg>`;

const ICON_ATTACHMENT = html`
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path fill="currentColor" d="M16.5 6v11.5a4 4 0 01-8 0V5a2.5 2.5 0 015 0v10.5a1 1 0 01-2 0V6H10v9.5a2.5 2.5 0 005 0V5a4 4 0 00-8 0v12.5a5.5 5.5 0 0011 0V6h-1.5z"></path>
    </svg>`;

const ICON_WORKFLOW = html`
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path fill="currentColor" d="M20.5 11H19V7a2 2 0 00-2-2h-4V3.5a2.5 2.5 0 00-5 0V5H4a2 2 0 00-2 2v3.8h1.5a2.7 2.7 0 010 5.4H2V20a2 2 0 002 2h3.8v-1.5a2.7 2.7 0 015.4 0V22H17a2 2 0 002-2v-4h1.5a2.5 2.5 0 000-5z"></path>
    </svg>`;

/** Categories of item, in the order their filter chips appear. */
const CATEGORIES = [
    { category: 'collaboration', labelKey: 'home.category.collaboration', icon: ICON_PEOPLE },
    { category: 'mention', labelKey: 'home.category.mention', icon: ICON_MENTION },
    { category: 'comment', labelKey: 'home.category.comment', icon: ICON_COMMENT },
    { category: 'attachment', labelKey: 'home.category.attachment', icon: ICON_ATTACHMENT },
    { category: 'workflow', labelKey: 'home.category.workflow', icon: ICON_WORKFLOW },
    { category: 'task', labelKey: 'home.category.task', icon: ICON_TASK }
];

/** Stored notifications that show in To do while unread, and their card category. */
const TODO_NOTIFICATION_CATEGORY = Object.freeze({
    mention: 'mention',
    workflow_request_approved: 'workflow',
    workflow_request_declined: 'workflow'
});

/** An invite waiting for a decision, as a card in To do. */
function inviteToTodo(invite) {
    return {
        id: `invite:${invite.kind}:${invite.id}`,
        kind: 'invite',
        category: 'collaboration',
        title: t('home.todo.inviteTitle', {
            actor: invite.inviterName || t('home.activity.someone'),
            invitee: invite.inviteeName || invite.inviteeEmail,
            case: invite.caseTitle || t('home.invite.untitledCase')
        }),
        detail: t('home.card.asRole', { role: roleLabel(invite.proposedRole) }),
        hoverText: invite.kind === 'group' ? groupMembersTitle(invite.groupMembers, invite.groupHiddenMemberCount) : '',
        at: invite.createdAt,
        actionRequired: true,
        invite
    };
}

/** A pending workflow request on a case the user administers, as a card in To do. */
function workflowRequestToTodo(request) {
    const caseTitle = request.caseTitle || t('home.invite.untitledCase');
    const previous = request.previousDecline;
    return {
        id: `workflow-request:${request.id}`,
        kind: 'workflowRequest',
        category: 'workflow',
        title: t('home.todo.workflowRequestTitle', { names: requesterText(request.requesterNames, t('home.activity.someone')), workflow: request.name, case: caseTitle }),
        detail: !request.sourcePublic ? t('caseWorkflows.noLongerPublic')
            : previous ? t(previous.reason ? 'caseWorkflows.previouslyDeclinedReason' : 'caseWorkflows.previouslyDeclined', {
                date: new Date(previous.at).toLocaleDateString(), reason: previous.reason
            })
            : null,
        at: request.requestedAt,
        caseId: request.caseId,
        caseTitle,
        actionRequired: true,
        request
    };
}

/** An unread @mention or workflow request outcome, as a card in To do. */
function notificationToTodo(notification) {
    return {
        id: `notification:${notification.id}`,
        kind: 'notification',
        notificationId: notification.id,
        category: TODO_NOTIFICATION_CATEGORY[notification.type],
        title: notification.title || t('home.activity.mentionTitle'),
        detail: notification.body || null,
        at: notification.created_at,
        caseId: notification.case_id || notification.caseId || null,
        caseTitle: notification.caseTitle || null,
        actionRequired: false
    };
}

/** Phones: which sections are folded to their header, kept in this browser. To do starts open, the rest closed. */
const COLLAPSED_SECTIONS_KEY = 'home-collapsed-sections';
const DEFAULT_COLLAPSED_SECTIONS = ['home-activity', 'home-recent-cases'];

/**
 * Landing page after sign-in: what needs the user's action (To do), what has happened lately
 * (Recent activity) and their recent cases. Only To do has a data source so far (invites awaiting
 * approval); the others render empty states.
 */
export class HomePage extends LitElement {
    static get styles() {
        return [buttonStyles, collapsibleStyles, homePageStyles, homePageMobileStyles];
    }

    static get properties() {
        return {
            username: { type: String },
            avatarUrl: { type: String },
            isOrgAdmin: { type: Boolean },
            isRegistrationReviewer: { type: Boolean },
            /** @type {{ id: string, kind: 'invite'|'task', title: string, detail?: string }[]} */
            todo: { type: Array },
            /** @type {{ id: string, kind: 'invite'|'notification'|'registration'|'workflowRequest', title: string, detail?: string }[]} */
            activity: { type: Array },
            recentCases: { type: Array },
            panelFilters: { type: Object },
            _filterMenuOpen: { type: Object },
            homeLayout: { type: Object },
            /** Phones: ids of the sections folded to their header (COLLAPSED_SECTIONS_KEY) */
            collapsedSections: { type: Object },
            busyUpdates: { type: Object },
            updateStatus: { type: String },
            updateStatusIsError: { type: Boolean },
            /** The To do workflow request whose decline form is open, and its reason */
            decliningId: { type: String },
            declineReason: { type: String }
        };
    }

    constructor() {
        super();
        this.username = '';
        this.avatarUrl = '';
        this.todo = [];
        this.activity = [];
        this.recentCases = [];
        const savedFilters = getCachedUserPreferences().activityFilters;
        this.panelFilters = { 'home-activity': Array.isArray(savedFilters) ? new Set(savedFilters) : new Set() };
        this._filterMenuOpen = {};
        this._onDocClick = (e) => this._handleDocClick(e);
        this.homeLayout = normalizeHomeLayout(getCachedUserPreferences().homeLayout);
        this.collapsedSections = loadStoredSet(COLLAPSED_SECTIONS_KEY, DEFAULT_COLLAPSED_SECTIONS);
        this._onPreferencesChanged = () => {
            const prefs = getCachedUserPreferences();
            this.homeLayout = normalizeHomeLayout(prefs.homeLayout);
            // null = all shown (empty Set); array = only those categories
            const activitySet = Array.isArray(prefs.activityFilters) ? new Set(prefs.activityFilters) : new Set();
            this.panelFilters = { ...this.panelFilters, 'home-activity': activitySet };
        };
        this.busyUpdates = {};
        this.decliningId = '';
        this.declineReason = '';
        this._workflowRequestCount = null; // the store's last count; a change reloads the request cards
        this.updateStatus = '';
        this.updateStatusIsError = false;
        this._unsub = null;
        this._onVisibilityChange = () => {
            if (document.visibilityState === 'visible') {
                this.loadPendingInvites();
                this.loadRecentActivity();
            }
        };
    }

    connectedCallback() {
        super.connectedCallback();
        this._unsub = notificationStore.subscribe((state) => this._onStoreUpdate(state));
        loadAppFeatures().then(() => {
            this.requestUpdate();
            this.loadInviteData();
            this.loadRecentCases();
        });
        window.addEventListener('user-preferences-changed', this._onPreferencesChanged);
        document.addEventListener('click', this._onDocClick, true);
        document.addEventListener('visibilitychange', this._onVisibilityChange);
        this._onPreferencesChanged();
    }

    disconnectedCallback() {
        if (this._unsub) this._unsub();
        window.removeEventListener('user-preferences-changed', this._onPreferencesChanged);
        document.removeEventListener('click', this._onDocClick, true);
        document.removeEventListener('visibilitychange', this._onVisibilityChange);
        super.disconnectedCallback();
    }

    /** Everything on Home that is not covered by the notification store: invites and activity. */
    loadInviteData() {
        return Promise.all([this.loadPendingInvites(), this.loadRecentActivity()]);
    }

    /** Sync mention todos and registration item from the shared notification store. */
    _onStoreUpdate({ notifications, pendingRegCount, pendingWorkflowRequestCount }) {
        const unreadMentions = notifications
            .filter((n) => TODO_NOTIFICATION_CATEGORY[n.type] && !n.read_at)
            .map(notificationToTodo);
        // A request came in or went (another admin decided it): the cards follow the bell's count.
        if (pendingWorkflowRequestCount !== this._workflowRequestCount) {
            this._workflowRequestCount = pendingWorkflowRequestCount;
            this.loadPendingWorkflowRequests();
        }

        const regItems = (this.isRegistrationReviewer && pendingRegCount > 0) ? [{
            id: 'pending-registrations',
            kind: 'registration',
            category: 'task',
            title: pendingRegCount === 1
                ? t('home.todo.pendingRegistration')
                : t('home.todo.pendingRegistrations', { count: pendingRegCount }),
            detail: t('home.todo.pendingRegistrationsDetail'),
            actionRequired: true,
            at: new Date().toISOString()
        }] : [];

        this.todo = [
            ...this.todo.filter((item) => item.kind !== 'notification' && item.kind !== 'registration'),
            ...unreadMentions,
            ...regItems
        ];
    }

    async loadRecentActivity() {
        try {
            const [events, notifications] = await Promise.all([
                listRecentActivity(),
                listActivityNotifications()
            ]);
            this.activity = [
                ...events.map((e) => {
                    if (e.type === 'comment_posted') return commentToActivity(e);
                    if (e.type === 'attachment_uploaded') return attachmentToActivity(e);
                    return eventToActivity(e);
                }),
                ...notifications.map(notificationToActivity)
            ];
        } catch (err) {
            console.warn('Could not load recent activity:', err.message);
        }
    }

    async loadPendingWorkflowRequests() {
        try {
            const requests = await listPendingWorkflowRequests();
            this.todo = [
                ...this.todo.filter((item) => item.kind !== 'workflowRequest'),
                ...requests.map(workflowRequestToTodo)
            ];
        } catch (err) {
            console.warn('Could not load workflow requests:', err.message);
        }
    }

    /** Approve, or decline with the reason typed into the card. */
    async decideWorkflowRequest(item, decision) {
        if (this.busyUpdates[item.id]) return;
        const { request } = item;
        this.busyUpdates = { ...this.busyUpdates, [item.id]: true };
        this.updateStatus = '';
        try {
            if (decision === 'approve') await approveCaseWorkflow(request.caseId, request.workflowId);
            else await declineCaseWorkflowRequest(request.caseId, request.id, this.declineReason.trim());
            this.todo = this.todo.filter((entry) => entry.id !== item.id);
            this.decliningId = '';
            this.updateStatusIsError = false;
            this.updateStatus = t(decision === 'approve' ? 'home.workflowRequest.approved' : 'home.workflowRequest.declined', {
                workflow: request.name, case: item.caseTitle
            });
            invalidateNotifications();
        } catch (err) {
            this.updateStatusIsError = true;
            this.updateStatus = err.message || t('common.somethingWentWrong');
        } finally {
            const { [item.id]: _done, ...rest } = this.busyUpdates;
            this.busyUpdates = rest;
        }
    }

    async loadPendingInvites() {
        try {
            const invites = await listInvitesAwaitingMyApproval();
            this.todo = [
                ...this.todo.filter((item) => item.kind !== 'invite'),
                ...invites.map(inviteToTodo)
            ];
        } catch (err) {
            console.warn('Could not load pending invites:', err.message);
        }
    }

    async dismissMention(item) {
        if (this.busyUpdates[item.id]) return;
        this.busyUpdates = { ...this.busyUpdates, [item.id]: true };
        try {
            await markNotificationRead(item.notificationId);
            this.todo = this.todo.filter((entry) => entry.id !== item.id); // optimistic removal
            notificationStore.refresh({ quiet: true });
        } catch (err) {
            console.warn('Could not dismiss mention:', err.message);
        } finally {
            const { [item.id]: _done, ...rest } = this.busyUpdates;
            this.busyUpdates = rest;
        }
    }

    updated(changedProps) {
        if (changedProps.has('isRegistrationReviewer')) {
            notificationStore.setRegistrationReviewer(this.isRegistrationReviewer);
        }
    }

    async loadRecentCases() {
        try {
            const { cases = [] } = await listCases({ limit: 50 });
            const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
            this.recentCases = cases
                .map((c) => {
                    const timestamps = [
                        c.updatedAt,
                        c.createdAt,
                        ...(c.comments || []).map((cm) => cm.createdAt),
                        ...(c.attachments || []).map((a) => a.modifiedAt)
                    ].map((ts) => {
                        if (!ts) return 0;
                        const s = String(ts).trim();
                        const normalised = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s) ? s.replace(' ', 'T') + 'Z' : s;
                        return Date.parse(normalised) || 0;
                    });
                    return { ...c, _lastActivityMs: Math.max(...timestamps) };
                })
                .filter((c) => c._lastActivityMs >= cutoff)
                .sort((a, b) => b._lastActivityMs - a._lastActivityMs);
        } catch (err) {
            console.warn('Could not load recent cases:', err.message);
        }
    }

    async decideInvite(item, decision) {
        if (this.busyUpdates[item.id]) return;
        const { invite } = item;
        this.busyUpdates = { ...this.busyUpdates, [item.id]: true };
        this.updateStatus = '';
        try {
            const decide = decision === 'approve' ? approveInvite : rejectInvite;
            await decide(invite.caseId, invite.id, { kind: invite.kind });
            this.todo = this.todo.filter((entry) => entry.id !== item.id);
            this.updateStatusIsError = false;
            this.updateStatus = t(decision === 'approve' ? 'home.invite.approved' : 'home.invite.rejected', {
                email: invite.inviteeName || invite.inviteeEmail
            });
            invalidateNotifications();
        } catch (err) {
            this.updateStatusIsError = true;
            this.updateStatus = err.message || t(decision === 'approve' ? 'errors.approveInviteFailed' : 'errors.rejectInviteFailed');
        } finally {
            const { [item.id]: _done, ...rest } = this.busyUpdates;
            this.busyUpdates = rest;
        }
    }

    handleMenuSelectionChange(event) {
        this.dispatchEvent(new CustomEvent('menu-selection-change', {
            detail: event.detail,
            bubbles: true,
            composed: true
        }));
    }

    _handleDocClick(e) {
        if (!Object.values(this._filterMenuOpen).some(Boolean)) return;
        if (!e.composedPath().some((el) => el?.classList?.contains('filter-dropdown'))) {
            this._filterMenuOpen = {};
        }
    }

    _toggleFilterMenu(id) {
        const isOpen = Boolean(this._filterMenuOpen[id]);
        this._filterMenuOpen = isOpen ? {} : { [id]: true };
    }

    _toggleFilterCategory(id, category) {
        const current = this.panelFilters[id] instanceof Set ? this.panelFilters[id] : new Set();
        const next = new Set(current);
        if (next.has(category)) next.delete(category); else next.add(category);
        this.panelFilters = { ...this.panelFilters, [id]: next };
    }

    /** Open the case and its People dialog, the same way a bell notification does. */
    openPeople(item) {
        this.dispatchEvent(new CustomEvent('notification-open', {
            detail: { caseId: item.caseId, inviteId: item.inviteId || null, type: 'case_invite_accepted' },
            bubbles: true,
            composed: true
        }));
    }

    /** The case's Workflows panel, on its requests. */
    openWorkflowRequests(item) {
        this.dispatchEvent(new CustomEvent('notification-open', {
            detail: { caseId: item.caseId, workflowsTab: PANEL_TAB.REQUESTS },
            bubbles: true,
            composed: true
        }));
    }

    /** Navigate to the case without opening the People dialog (used for mention cards). */
    openCase(item) {
        this.dispatchEvent(new CustomEvent('notification-open', {
            detail: { caseId: item.caseId, type: 'mention' },
            bubbles: true,
            composed: true
        }));
    }

    openCases() {
        this.dispatchEvent(new CustomEvent('menu-selection-change', {
            detail: { selectedKey: 'cases' },
            bubbles: true,
            composed: true
        }));
    }

    toggleSection(id) {
        this.collapsedSections = toggledSet(this.collapsedSections, id);
        saveStoredSet(COLLAPSED_SECTIONS_KEY, this.collapsedSections);
    }

    /** A section's heading text and item count; on phones the text folds the section and the count shows. */
    renderSectionTitle(id, title, count) {
        return html`
            <h2 class="panel-title" id=${id}>${collapsibleTitle({
                label: title,
                collapsed: this.collapsedSections.has(id),
                controls: `${id}-body`,
                onToggle: () => this.toggleSection(id),
            })}</h2>
            <span class="panel-count">${count}</span>
        `;
    }

    /** A panel of cards, newest first, with a multiselect filter dropdown when more than one category is present. */
    renderCardPanel({ id, title, icon, items, clearKey, clearIcon = null, status = null }) {
        const present = CATEGORIES
            .map((entry) => ({ ...entry, count: items.filter((item) => item.category === entry.category).length }))
            .filter((entry) => entry.count > 0);
        const selected = this.panelFilters[id] instanceof Set ? this.panelFilters[id] : new Set();
        const shown = items
            .filter((item) => selected.size === 0 || selected.has(item.category))
            .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
        const menuOpen = Boolean(this._filterMenuOpen[id]);

        let toggleLabel;
        if (selected.size === 0 || selected.size === present.length) {
            toggleLabel = t('home.filterAll');
        } else if (selected.size === 1) {
            const cat = present.find((e) => selected.has(e.category));
            toggleLabel = cat ? t(cat.labelKey) : t('home.filterAll');
        } else {
            toggleLabel = t('home.filterCount', { count: selected.size });
        }

        return html`
            <section class="panel ${this.collapsedSections.has(id) ? 'is-collapsed' : ''}" aria-labelledby=${id}>
                <div class="panel-header">
                    <span class="panel-icon">${icon}</span>
                    ${this.renderSectionTitle(id, title, shown.length)}
                    ${present.length > 1 ? html`
                        <div class="filter-dropdown">
                            <button
                                type="button"
                                class="filter-toggle"
                                aria-haspopup="listbox"
                                aria-expanded=${menuOpen ? 'true' : 'false'}
                                aria-label=${t('home.filterLabel', { section: title })}
                                @click=${() => this._toggleFilterMenu(id)}
                                @keydown=${(e) => { if (e.key === 'Escape') this._filterMenuOpen = {}; }}
                            >
                                ${toggleLabel}
                                <svg class="filter-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>
                            </button>
                            ${menuOpen ? html`
                                <div class="filter-menu" role="listbox" aria-multiselectable="true" aria-label=${t('home.filterLabel', { section: title })}>
                                    ${present.map((entry) => html`
                                        <label class="filter-option" role="option" aria-selected=${selected.has(entry.category) ? 'true' : 'false'}>
                                            <input
                                                type="checkbox"
                                                .checked=${selected.has(entry.category)}
                                                @change=${() => this._toggleFilterCategory(id, entry.category)}
                                            >
                                            <span class="filter-option-icon">${entry.icon}</span>
                                            ${t(entry.labelKey)}
                                            <span class="filter-option-count">${entry.count}</span>
                                        </label>
                                    `)}
                                </div>
                            ` : ''}
                        </div>
                    ` : ''}
                </div>
                <div class="collapse-body" id="${id}-body">
                    ${items.length === 0 ? html`
                        <p class="panel-clear">${clearIcon}<span>${t(clearKey)}</span></p>
                    ` : html`
                        <ul class="card-list">
                            ${shown.map((item) => this.renderCard(item))}
                        </ul>
                    `}
                </div>
                ${status}
            </section>
        `;
    }

    renderCard(item) {
        const category = CATEGORIES.find((entry) => entry.category === item.category);
        const cardInner = html`
            <div class="card-meta">
                <span class="card-category">${category ? category.icon : ''}${category ? t(category.labelKey) : ''}</span>
                ${item.actionRequired ? html`<span class="card-action">${t('home.card.actionRequired')}</span>` : ''}
            </div>
            ${item.at ? html`
                <time class="card-time" datetime=${item.at} title=${fullTime(item.at)}>${condensedTime(item.at)}</time>
            ` : ''}
            <div class="card-main">
                <p class="card-title" title=${item.hoverText || ''}>${item.kind === 'workflowRequest' ? html`
                    <button type="button" class="card-title-link" @click=${() => this.openWorkflowRequests(item)}>${item.title}</button>
                ` : item.title}</p>
                ${item.detail ? html`<p class="card-detail">${item.detail}</p>` : ''}
            </div>
        `;

        if (item.kind === 'workflowRequest') {
            return html`
                <li class="card cat-${item.category}">
                    ${cardInner}
                    ${this.renderWorkflowRequestActions(item)}
                </li>
            `;
        }

        if (item.kind === 'notification') {
            const busy = this.busyUpdates[item.id] === true;
            return html`
                <li class="card cat-${item.category}">
                    ${cardInner}
                    <span class="update-actions">
                        ${item.caseId ? html`
                            <button
                                type="button"
                                class="small-button is-primary"
                                aria-disabled=${busy ? 'true' : 'false'}
                                aria-label=${t('home.card.openCaseAria', { case: item.caseTitle || t('home.invite.untitledCase') })}
                                @click=${() => { this.openCase(item); this.dismissMention(item); }}
                            >${t('home.card.openCase')}</button>
                        ` : html`
                            <button
                                type="button"
                                class="small-button"
                                aria-disabled=${busy ? 'true' : 'false'}
                                aria-label=${t('notifications.dismissAria')}
                                @click=${() => this.dismissMention(item)}
                            >${t('notifications.dismiss')}</button>
                        `}
                    </span>
                </li>
            `;
        }

        if (item.kind === 'registration') {
            return html`
                <li>
                    <button type="button" class="card card-clickable cat-${item.category}"
                        @click=${() => this.dispatchEvent(new CustomEvent('menu-selection-change', { detail: { selectedKey: 'admin-registrations' }, bubbles: true, composed: true }))}>
                        ${cardInner}
                    </button>
                </li>
            `;
        }

        if (!item.invite && item.caseId) {
            const opensCase = item.opensCase === true; // otherwise the case's People dialog (invites)
            const ariaLabel = opensCase
                ? t('home.card.openCaseAria', { case: item.caseTitle || t('home.invite.untitledCase') })
                : t('home.card.openPeopleAria', { case: item.caseTitle || t('home.invite.untitledCase') });
            const handler = () => opensCase ? this.openCase(item) : this.openPeople(item);
            return html`
                <li>
                    <button type="button" class="card card-clickable cat-${item.category}" aria-label=${ariaLabel} @click=${handler}>
                        ${cardInner}
                    </button>
                </li>
            `;
        }

        return html`
            <li class="card cat-${item.category}">
                ${cardInner}
                ${item.invite ? this.renderInviteActions(item) : ''}
            </li>
        `;
    }

    renderTodo() {
        return this.renderCardPanel({
            id: 'home-todo',
            title: t('home.todo.title'),
            icon: ICON_TODO,
            items: this.todo,
            clearKey: 'home.todo.clear',
            clearIcon: ICON_CHECK,
            status: html`
                <p
                    class="update-status ${this.updateStatusIsError ? 'is-error' : ''}"
                    role=${this.updateStatusIsError ? 'alert' : 'status'}
                >${this.updateStatus}</p>
            `
        });
    }

    renderActivity() {
        return this.renderCardPanel({
            id: 'home-activity',
            title: t('home.activity.title'),
            icon: ICON_ACTIVITY,
            items: this.activity,
            clearKey: 'home.activity.clear'
        });
    }

    /** Approve / Decline, or the decline form with its optional reason. (The title opens the case's requests.) */
    renderWorkflowRequestActions(item) {
        const busy = this.busyUpdates[item.id] === true;
        const subject = `${item.request.name}, ${item.caseTitle}`;
        if (this.decliningId === item.id) {
            return html`
                <form class="update-actions decline-form" @submit=${(e) => { e.preventDefault(); this.decideWorkflowRequest(item, 'decline'); }}>
                    <input type="text" maxlength="500" .value=${this.declineReason}
                        placeholder=${t('caseWorkflows.declineReason')} aria-label=${t('caseWorkflows.declineReason')}
                        @input=${(e) => { this.declineReason = e.target.value; }} />
                    <button type="submit" class="small-button" aria-disabled=${busy ? 'true' : 'false'}>${t('caseWorkflows.decline')}</button>
                    <button type="button" class="small-button" @click=${() => { this.decliningId = ''; }}>${t('common.cancel')}</button>
                </form>
            `;
        }
        return html`
            <span class="update-actions">
                <button
                    type="button"
                    class="small-button is-primary"
                    aria-disabled=${busy || !item.request.sourcePublic ? 'true' : 'false'}
                    aria-label=${t('home.workflowRequest.approveAria', { subject })}
                    @click=${() => item.request.sourcePublic && this.decideWorkflowRequest(item, 'approve')}
                >${t('home.invite.approve')}</button>
                <button
                    type="button"
                    class="small-button"
                    aria-disabled=${busy ? 'true' : 'false'}
                    aria-label=${t('home.workflowRequest.declineAria', { subject })}
                    @click=${() => { this.decliningId = item.id; this.declineReason = ''; }}
                >${t('caseWorkflows.decline')}</button>
            </span>
        `;
    }

    renderInviteActions(item) {
        const busy = this.busyUpdates[item.id] === true;
        const subject = `${item.invite.inviteeName || item.invite.inviteeEmail}, ${item.invite.caseTitle || t('home.invite.untitledCase')}`;
        return html`
            <span class="update-actions">
                <button
                    type="button"
                    class="small-button is-primary"
                    aria-disabled=${busy ? 'true' : 'false'}
                    aria-label=${t('home.invite.approveAria', { subject })}
                    @click=${() => this.decideInvite(item, 'approve')}
                >${t('home.invite.approve')}</button>
                <button
                    type="button"
                    class="small-button"
                    aria-disabled=${busy ? 'true' : 'false'}
                    aria-label=${t('home.invite.rejectAria', { subject })}
                    @click=${() => this.decideInvite(item, 'reject')}
                >${t('home.invite.reject')}</button>
            </span>
        `;
    }

    /** The widgets the user chose, in their columns and order. */
    renderWidgets() {
        const columns = visibleColumns(this.homeLayout);
        const shown = [columns.main, columns.side].filter((widgets) => widgets.length > 0);
        if (shown.length === 0) {
            return html`
                <p class="widgets-empty">
                    ${t('home.allHidden')}
                    <button type="button" class="secondary-button" @click=${() => this.openSettings()}>${t('home.customize')}</button>
                </p>
            `;
        }
        const renderers = {
            todo: () => this.renderTodo(),
            activity: () => this.renderActivity(),
            'recent-cases': () => this.renderRecentCases()
        };
        return html`
            <div class="widgets">
                <div class="columns ${shown.length === 2 ? 'two' : ''}">
                    ${shown.map((widgets) => html`
                        <div class="column">
                            ${widgets.map((widget) => html`<div class="widget">${renderers[widget.id]()}</div>`)}
                        </div>
                    `)}
                </div>
            </div>
        `;
    }

    openSettings() {
        this.dispatchEvent(new CustomEvent('settings-request', { bubbles: true, composed: true }));
    }

    renderRecentCases() {
        const cases = this.recentCases;
        return html`
            <section class="panel ${this.collapsedSections.has('home-recent-cases') ? 'is-collapsed' : ''}" aria-labelledby="home-recent-cases">
                <div class="panel-header">
                    <span class="panel-icon">${ICON_CASES}</span>
                    ${this.renderSectionTitle('home-recent-cases', t('home.recentCases'), cases.length)}
                </div>
                <div class="collapse-body" id="home-recent-cases-body">
                ${cases.length === 0 ? html`
                    <p class="panel-clear"><span>${t('home.recentCasesEmptyTitle')}</span></p>
                ` : html`
                    <ul class="card-list">
                        ${cases.map((c) => html`
                            <li>
                                <button
                                    type="button"
                                    class="card card-clickable"
                                    aria-label=${t('home.recentCasesOpenAria', { title: c.title || t('home.invite.untitledCase') })}
                                    @click=${() => this.dispatchEvent(new CustomEvent('notification-open', {
            detail: { caseId: c.id, type: 'mention' },
            bubbles: true, composed: true
        }))}
                                >
                                    <time class="card-time" datetime=${new Date(c._lastActivityMs).toISOString()} title=${fullTime(new Date(c._lastActivityMs).toISOString())}>
                                        ${condensedTime(new Date(c._lastActivityMs).toISOString())}
                                    </time>
                                    <div class="card-main">
                                        <p class="card-title">${c.title || t('home.invite.untitledCase')}</p>
                                        ${(c.comments?.length || c.attachments?.length) ? html`
                                            <p class="card-detail">${[
                    c.comments?.length ? `${c.comments.length} ${c.comments.length === 1 ? t('home.recentCasesComment') : t('home.recentCasesComments')}` : null,
                    c.attachments?.length ? `${c.attachments.length} ${c.attachments.length === 1 ? t('home.recentCasesFile') : t('home.recentCasesFiles')}` : null,
                ].filter(Boolean).join(' · ')}</p>
                                        ` : ''}
                                    </div>
                                </button>
                            </li>
                        `)}
                    </ul>
                `}
                </div>
            </section>
        `;
    }

    render() {
        return html`
            <page-layout-template
                .username=${this.username}
                .avatarUrl=${this.avatarUrl}
                .isOrgAdmin=${this.isOrgAdmin || false}
                .isRegistrationReviewer=${this.isRegistrationReviewer || false}
                selectedMenuKey=""
                homeHref="/"
                homeLabel=${t('common.home')}
                @menu-selection-change=${this.handleMenuSelectionChange}
            >
                <div slot="content" class="home-stack">
                    <button
                        type="button"
                        class="hero-customize"
                        title=${t('home.customize')}
                        aria-label=${t('home.customize')}
                        @click=${() => this.openSettings()}
                    >${ICON_GEAR}</button>
                    <section class="hero" aria-labelledby="home-title">
                        <h1 class="hero-title" id="home-title">
                            ${t(greetingKey(), { name: this.username || t('common.guest') })}
                        </h1>
                    </section>

                    ${this.renderWidgets()}
                </div>
            </page-layout-template>
        `;
    }
}

customElements.define('home-page', HomePage);
