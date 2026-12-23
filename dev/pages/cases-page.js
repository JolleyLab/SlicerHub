import { LitElement, html } from 'lit-element';
import { listPageStyles } from '../styles/listPage.js';
import { casesPageStyles } from './cases-page.styles.js';
import { casesPageMobileStyles } from './cases-page.mobile.styles.js';
import { LIST_SORT_OPTIONS, filterByText, sortRows } from '../utils/listSort.js';
import { t } from '../i18n/index.js';
import '../components/page-layout-template.js';
import '../components/page-content-message.js';
import '../components/file-list-row.js';
import '../components/comments-panel.js';
import '../components/app-dialog.js';
import { friendlyCasesError, getCase } from '../services/cases.js';
import { API_URL } from '../config.js';
import { parseNodeIdsRepr, selectModulePython } from '../services/slicerBridgeUtils.js';
import {
    listCases, getCaseAccess, createCase, updateCase, listAttachments, deleteAttachment,
    uploadCaseAttachment, openPayloadAttachmentFullSlicer, fetchPayloadAttachmentContent,
    listCollaborators, inviteCollaborator, proposeGroupCollaborator, updateCollaborators, lookupCaseUser, searchPeopleByName,
    listComments, createComment,
    listCaseInvites, approveCaseInvite, rejectCaseInvite,
    savePayloadSlicerWebScene,
    saveFullSlicerScene,
    discardFullSlicerScene,
} from '../services/cases.js';
import '../components/people-dialog.js';
import '../components/list-filter-tools.js';
import '../components/overflow-menu.js';
import '../components/case-settings.js';
import '../components/case-subject.js';
import '../components/subject-picker.js';
import '../components/badge-pill.js';
import { groupCasesBySubject, sortBySubject } from '../utils/subjectGroups.js';
import { VIEWER, SIMPLIFIED_VIEWER_MODULE, workflowsAddingExtensions } from '../utils/openWith.js';
import { CaseWorkflowsController } from '../controllers/caseWorkflowsController.js';
import { ICON_TRASH, ICON_DOWNLOAD } from '../utils/icons.js';
import { iconTile, iconTileStyles } from '../utils/iconTile.js';
import { collapsibleStyles, collapsibleTitle } from '../styles/collapsible.js';
import { resetSlicerWebExtensions } from '../utils/slicerWebStorage.js';
import { formatBytes } from '../utils/formatBytes.js';
import { deepActiveElement } from '../utils/focus.js';
import { isSaveShortcut } from '../utils/saveShortcut.js';
import {
    VIEWER_KINDS,
    VIEWER_RELEASE_MODES,
    defaultReleaseModeForClose,
    getViewerSessionEndpoints,
    buildViewerStopBody,
    buildSlicerGuiLoaderUrl,
    buildSlicerWebUrl,
    viewerDisplayName
} from '../utils/viewerLaunch.js';
import { getCachedLocalSlicerViewerOptions, getCachedUserPreferences } from '../utils/userPreferences.js';
import { resolveSlicerWebChannel } from '../services/features.js';
import { listAllGroups } from '../services/groups.js';
import { sendViewerHeartbeat } from '../utils/viewerHeartbeat.js';
import { readSeatUnsavedState, stopViewerSession } from '../utils/viewerSessionLifecycle.js';
import {
    installViewerActivityListeners,
    getViewerIdleMs,
    markViewerActivity,
    resetViewerActivity
} from '../utils/viewerActivity.js';
import { classifySlicerLoadError, isUnrecognisedFormat, UnrecognisedFormatError } from '../services/slicerErrors.js';

/** The case list's sort choices: the shared ones, and by subject (offered once any case has one). */
const SORT_BY_SUBJECT = Object.freeze({ value: 'subject', label: t('cases.sortSubject'), ariaLabel: t('cases.sortSubjectAria') });
const CASE_SORT_OPTIONS = Object.freeze([...LIST_SORT_OPTIONS, SORT_BY_SUBJECT]);

/** A new case's subject unless one is chosen (subject-picker). */
const NO_SUBJECT = Object.freeze({ kind: 'none' });

const attachmentFileName = (attachment) => attachment?.filenameDownload || attachment?.name || 'attachment';

function formatDateTime(value) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
    });
}

const CASE_COMMENT_SEEN_STORAGE_KEY = 'slicer.caseCommentSeen.v1';
/** The case list's "Group by subject" choice, kept on this device. */
const CASE_LIST_GROUPED_STORAGE_KEY = 'slicer.caseListGrouped.v1';

function readCaseListGrouped() {
    try {
        return localStorage.getItem(CASE_LIST_GROUPED_STORAGE_KEY) === '1';
    } catch (_) {
        return false;
    }
}

function writeCaseListGrouped(grouped) {
    try {
        localStorage.setItem(CASE_LIST_GROUPED_STORAGE_KEY, grouped ? '1' : '0');
    } catch (_) {
        /* ignore quota / private mode */
    }
}

function readCaseCommentSeenMap() {
    try {
        const raw = localStorage.getItem(CASE_COMMENT_SEEN_STORAGE_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_) {
        return {};
    }
}

function writeCaseCommentSeenMap(map) {
    try {
        localStorage.setItem(CASE_COMMENT_SEEN_STORAGE_KEY, JSON.stringify(map || {}));
    } catch (_) {
        /* ignore quota / private mode */
    }
}

/** The most cases the subject filter loads; the bar says when a subject has more. */
const SUBJECT_FILTER_LIMIT = 200;

/**
 * Cases UI: case cards landing, detail with attachments + comments + people.
 */
export class CasesPage extends LitElement {
    static get styles() {
        return [listPageStyles, iconTileStyles, collapsibleStyles, casesPageStyles, casesPageMobileStyles];
    }

    static get properties() {
        return {
            username: { type: String },
            avatarUrl: { type: String },
            currentUserId: { type: Number },
            currentKeycloakSub: { type: String },
            isOrgAdmin: { type: Boolean },
            isRegistrationReviewer: { type: Boolean },
            loading: { type: Boolean },
            errorMessage: { type: String },
            cases: { type: Array },
            sessionMeta: { type: Object },
            savingCollaborators: { type: Boolean },
            selectedCaseId: { type: String },
            /** The case list shows only this subject's cases (?subject=); an open case goes back to it. */
            subjectFilterId: { type: String },
            /** { id, code, loading, error, mergedFrom? } for subjectFilterId. */
            subjectFilter: { state: true },
            openingAttachmentId: { type: String },
            postingComment: { type: Boolean },
            showIframe: { type: Boolean },
            iframeUrl: { type: String },
            viewerLoading: { type: Boolean },
            viewerLoadingDetail: { type: String },
            toastMessage: { type: String },
            viewerSimplified: { type: Boolean },
            viewerKind: { type: String },
            /** Case Settings (admins) instead of the case's files and comments */
            showCaseSettings: { state: true },
            viewerClosing: { type: Boolean },
            currentFileName: { type: String },
            // New Case form
            showNewCaseForm: { type: Boolean },
            newCaseTitle: { type: String },
            newCaseDescription: { type: String },
            /** The New Case form's subject-picker: { choice, ready }, and the choice it starts with. */
            newCaseSubject: { type: Object },
            newCaseInitialChoice: { type: Object },
            creatingCase: { type: Boolean },
            newCaseError: { type: String },
            // Archive
            archivingCase: { type: Boolean },
            // Inline case edit
            editingCase: { type: Boolean },
            editCaseTitle: { type: String },
            editCaseDesc: { type: String },
            savingCaseEdit: { type: Boolean },
            caseEditError: { type: String },
            // File upload
            uploadingFile: { type: Boolean },
            uploadError: { type: String },
            uploadStatusText: { type: String },
            uploadProgress: { type: Number },
            attachmentDragOver: { type: Boolean },
            // Attachment delete
            deletingAttachmentId: { type: String },
            downloadingAttachmentIds: { type: Object },
            downloadStatusText: { type: String },
            // Attachment sort / search
            attachmentSortOrder: { type: String },
            attachmentSearchQuery: { type: String },
            // Phones: the case's Attachments and Comments panels can collapse to their headers
            attachmentsCollapsed: { type: Boolean },
            commentsCollapsed: { type: Boolean },
            // Cases list sort / search
            caseSortOrder: { type: String },
            caseSearchQuery: { type: String },
            caseListGrouped: { type: Boolean },
            /** Unresolved invites for the open case (People button badge). */
            pendingInviteCount: { type: Number },
            isSavingScene: { type: Boolean },
            hasUnsavedChanges: { type: Boolean },
            _backgroundSave: { type: Object },
            // Over the viewer, where someone working in it is looking: { message, error }, or null.
            viewerNotice: { attribute: false },
            _saveAsNewName: { type: String },
            _sceneCopyName: { type: String },
            errorDialogTitle: { type: String },
            errorDialogMessage: { type: String },
            errorDialogOffer: { attribute: false },
        };
    }

    constructor() {
        super();
        this.username = t('common.guest');
        this.avatarUrl = '';
        this.currentUserId = null;
        this.currentKeycloakSub = null;
        this.loading = false;
        this.errorMessage = '';
        this.cases = [];
        this.sessionMeta = null;
        this.savingCollaborators = false;
        this.selectedCaseId = '';
        this.subjectFilterId = '';
        this.subjectFilter = null;
        this.openingAttachmentId = '';
        this.postingComment = false;
        this.showIframe = false;
        this.iframeUrl = 'about:blank';
        this.viewerLoading = false;
        this.viewerLoadingDetail = '';
        this.viewerSimplified = false;
        this.currentFileName = '';
        this._viewerSessionToken = null;
        this._viewerSeatId = null;
        this.viewerKind = VIEWER_KINDS.SLICER_GUI;
        this.workflows = new CaseWorkflowsController(this, {
            channel: () => this.slicerWebChannel(),
            accountViewer: () => this.accountDefaultViewer(),
            fileName: attachmentFileName,
            fileTitle: (attachment) => this.attachmentTitle(attachment),
            isBusy: () => Boolean(this.openingAttachmentId) || this.viewerLoading,
            launch: (caseRow, attachment, open) => this.openWith(caseRow, attachment, open),
            // The uploader (while they can still edit the case) or an admin, as the server allows.
            canSetFileDefault: (caseRow, attachment) => this.myCaseRole(caseRow) === 'admin'
                || (this.isMyAttachment(attachment) && this.canEditCaseContent(caseRow)),
            fileDefaultChanged: (caseRow, attachment, openWith) => this._patchAttachment(caseRow.id, attachment.id, { openWith }),
            showError: (err) => { this.errorMessage = this.userFacingError(err, t('common.somethingWentWrong')); },
        });
        this.showCaseSettings = false;
        this.viewerClosing = false;
        this._viewerOpenId = 0;
        this._focusBeforeViewer = null;
        this._slicerWebRun = 0;
        this._slicerWebPending = null;
        this.isSavingScene = false;
        this.hasUnsavedChanges = false;
        this._backgroundSave = null;
        this._saveAsNewName = '';
        this._saveAsNewResolver = null;
        this._sceneCopyName = '';
        this._sceneCopyResolver = null;
        // Overwrite saves by the attachment they replace: { abortCtrl, settled } (see _runBackgroundSave).
        this._overwrites = new Map();
        this.errorDialogTitle = '';
        this.errorDialogMessage = '';
        this.errorDialogOffer = null;
        this.iframeActivityCleanup = null;
        this.currentAttachmentId = '';
        this.toastMessage = '';
        this._toastTimeout = null;
        this._heartbeatInterval = null;
        this._handleBeforeUnload = null;
        this._popStateHandler = null;
        this._viewerPushedState = false;
        this._detailLayoutRo = null;
        this._detailLayoutEl = null;
        // New Case form
        this.showNewCaseForm = false;
        this.newCaseTitle = '';
        this.newCaseDescription = '';
        this.newCaseInitialChoice = NO_SUBJECT;
        this.creatingCase = false;
        this.newCaseError = '';
        // Archive
        this.archivingCase = false;
        // Inline case edit
        this.editingCase = false;
        this.editCaseTitle = '';
        this.editCaseDesc = '';
        this.savingCaseEdit = false;
        this.caseEditError = '';
        // File upload
        this.uploadingFile = false;
        this.uploadError = '';
        this.uploadStatusText = '';
        this.uploadProgress = 0;
        this.attachmentDragOver = false;
        this._attachmentDragDepth = 0;
        // Attachment delete / download
        this.deletingAttachmentId = '';
        this.downloadingAttachmentIds = new Set();
        this.downloadStatusText = '';
        // Attachment sort / search
        this.attachmentSortOrder = 'newest';
        this.attachmentSearchQuery = '';
        // Phones open a case with its files showing and its comments folded away (the header keeps their count).
        this.attachmentsCollapsed = false;
        this.commentsCollapsed = true;
        // Cases list sort / search
        this.caseSortOrder = 'newest';
        this.caseSearchQuery = '';
        this.caseListGrouped = readCaseListGrouped();
        this.pendingInviteCount = 0;
        // Access to the open case can end while it's on screen (removed from the case or
        // from a group that had it): checked every minute and when the tab comes back.
        this._accessWatchTimer = null;
        this._onAccessWake = null;
        this._lastAccessCheckAt = 0;
        this._accessCheck = null;
    }

    get selectedCase() {
        return this.cases.find((row) => String(row.id) === String(this.selectedCaseId)) || null;
    }

    // URL / history helpers
    _getCaseIdFromUrl() {
        return new URLSearchParams(location.search).get('case') || '';
    }

    _getSubjectIdFromUrl() {
        return new URLSearchParams(location.search).get('subject') || '';
    }

    /** The URL for a case (or the list), with the list filtered to subject `subjectId` (or not). */
    _buildCaseUrl(caseId, subjectId = this.subjectFilterId) {
        const url = new URL(location.href);
        for (const [key, value] of [['case', caseId], ['subject', subjectId]]) {
            if (value) url.searchParams.set(key, value);
            else url.searchParams.delete(key);
        }
        url.searchParams.delete('viewer');
        return url.toString();
    }

    _buildViewerUrl() {
        const url = new URL(location.href);
        url.searchParams.set('case', this.selectedCaseId);
        url.searchParams.set('viewer', '1');
        return url.toString();
    }

    /** Add the viewer's history entry, so the browser Back button closes it. */
    _pushViewerHistory(caseId) {
        this._viewerPushedState = true;
        history.pushState({ caseId, viewer: true }, '', this._buildViewerUrl());
    }

    /** Point the address bar back at the plain case URL (drops the viewer entry) without a history step. */
    _replaceUrlWithCase() {
        history.replaceState({ caseId: this.selectedCaseId }, '', this._buildCaseUrl(this.selectedCaseId));
    }

    _handlePopState(event) {
        const newHasViewer = event.state?.viewer === true
            || new URLSearchParams(location.search).has('viewer');

        // If the viewer was open and we've navigated away from it, close it cleanly.
        // _doCloseViewer handles the stop request; history has already moved.
        if (this.showIframe && !newHasViewer) {
            // The browser's Back on Full Slicer (Close clears _viewerPushedState first): put the
            // viewer's entry back and close as Close does, which asks first if work could be lost.
            if (this._viewerPushedState && this._fullSlicerWorkAtStake()) {
                this._pushViewerHistory(this.selectedCaseId);
                this.closeViewer();
                return;
            }
            this._viewerPushedState = false;
            this._doCloseViewer();
        }

        const caseId = event.state?.caseId ?? this._getCaseIdFromUrl();
        this.selectedCaseId = caseId || '';
        this.subjectFilterId = this._getSubjectIdFromUrl();
        this.errorMessage = '';
    }

    connectedCallback() {
        super.connectedCallback();
        installViewerActivityListeners();

        // Restore case from URL; strip ?viewer — the container is gone after a reload
        const initialCaseId = this._getCaseIdFromUrl();
        if (initialCaseId) this.selectedCaseId = initialCaseId;
        this.subjectFilterId = this._getSubjectIdFromUrl();
        if (new URLSearchParams(location.search).has('viewer')) {
            history.replaceState({ caseId: initialCaseId }, '', this._buildCaseUrl(initialCaseId));
        }

        this._popStateHandler = (e) => this._handlePopState(e);
        window.addEventListener('popstate', this._popStateHandler);

        // Closing or reloading the tab: the browser's own question, from what's known right now.
        this._handleBeforeUnload = (event) => {
            if (!this._fullSlicerMayLoseWork()) return;
            event.preventDefault();
            event.returnValue = '';
        };
        window.addEventListener('beforeunload', this._handleBeforeUnload);
        // Released only once the page really goes (after any "Leave site?" was answered).
        this._handlePageHide = (event) => {
            // Kept in the back/forward cache: the page may come back, viewer and all.
            if (event.persisted || !this.showIframe || !this._viewerSessionToken) return;
            const { stopUrl } = getViewerSessionEndpoints();
            stopViewerSession({
                stopUrl,
                sessionToken: this._viewerSessionToken,
                body: buildViewerStopBody({
                    kind: VIEWER_KINDS.SLICER_GUI,
                    sessionToken: this._viewerSessionToken,
                    seatId: this._viewerSeatId,
                    mode: defaultReleaseModeForClose(VIEWER_KINDS.SLICER_GUI)
                }),
                keepalive: true
            });
        };
        window.addEventListener('pagehide', this._handlePageHide);
        this._handleSaveShortcut = (event) => {
            if (!this.showIframe || !isSaveShortcut(event)) return;
            event.preventDefault(); // not the browser's "save page"
            this._saveFromShortcut();
        };
        window.addEventListener('keydown', this._handleSaveShortcut);

        this._viewerMessageHandler = (e) => this._handleViewerMessage(e);
        window.addEventListener('message', this._viewerMessageHandler);

        this.loadCases();
        this._startCaseAccessWatch();
    }

    /**
     * A message over the viewer (saving, and what Slicer itself did): where someone working in it
     * is looking, unlike the header or a corner toast. `sticky`: until replaced, e.g. while a save
     * runs (gone after a few minutes regardless, should nothing replace it).
     */
    showViewerNotice(message, { error = false, sticky = false } = {}) {
        clearTimeout(this._viewerNoticeTimer);
        this.viewerNotice = message ? { message, error } : null;
        if (message) {
            const ms = sticky ? 3 * 60 * 1000 : error ? 8000 : 4000;
            this._viewerNoticeTimer = setTimeout(() => { this.viewerNotice = null; }, ms);
        }
    }

    showToast(message) {
        this.toastMessage = message || '';
        if (this._toastTimeout) clearTimeout(this._toastTimeout);
        this._toastTimeout = setTimeout(() => {
            this.toastMessage = '';
            this._toastTimeout = null;
        }, 6000);
    }

    disconnectedCallback() {
        if (this._toastTimeout) clearTimeout(this._toastTimeout);
        clearTimeout(this._viewerNoticeTimer);
        this._stopCaseAccessWatch();
        window.removeEventListener('beforeunload', this._handleBeforeUnload);
        this._handleBeforeUnload = null;
        window.removeEventListener('pagehide', this._handlePageHide);
        window.removeEventListener('keydown', this._handleSaveShortcut);
        this._handlePageHide = null;
        clearTimeout(this._seatStateTimer);
        window.removeEventListener('message', this._viewerMessageHandler);
        this._viewerMessageHandler = null;
        if (this._popStateHandler) {
            window.removeEventListener('popstate', this._popStateHandler);
            this._popStateHandler = null;
        }
        this.closeListFilterMenus();
        this.teardownDetailLayoutObserver();
        // Stop the container if the user navigates away via the side menu
        if (this.showIframe && this._viewerSessionToken) {
            this._doCloseViewer(); // fire-and-forget
        } else {
            this.stopHeartbeat();
        }
        super.disconnectedCallback();
    }

    willUpdate(changed) {
        super.willUpdate(changed);
        // Upload outcomes belong to the case they happened in.
        if (changed.has('selectedCaseId')) this.uploadError = '';
    }

    updated(changed) {
        if (changed.has('showIframe')) this.syncViewerFocus();
        if (changed.has('selectedCaseId')) {
            this.showCaseSettings = false;
            this.workflows.load(this.selectedCaseId);
        }
        if (changed.has('selectedCaseId') || this.selectedCaseId) {
            this.syncDetailLayoutObserver();
        }
        // While the list loads, loadCases does this once it's in. Not again for a filter already
        // loaded under its new id (an old, merged subject's id was followed).
        if (changed.has('subjectFilterId') && !this.loading
            && (this.subjectFilter?.id !== this.subjectFilterId || this.subjectFilter?.loading)) this._loadSubjectFilter();
    }

    /** Stack attachments/comments when the case content column is tablet-narrow. */
    syncDetailLayoutObserver() {
        const el = this.renderRoot?.querySelector('.case-detail');
        if (!el) {
            this.teardownDetailLayoutObserver();
            return;
        }
        if (this._detailLayoutEl === el && this._detailLayoutRo) {
            this.applyDetailStackState(el);
            return;
        }
        this.teardownDetailLayoutObserver();
        this._detailLayoutEl = el;
        this._detailLayoutRo = new ResizeObserver((entries) => {
            const entry = entries[0];
            const width = entry?.contentRect?.width ?? el.getBoundingClientRect().width;
            el.toggleAttribute('data-stack', width > 0 && width < 720);
        });
        this._detailLayoutRo.observe(el);
        this.applyDetailStackState(el);
    }

    applyDetailStackState(el) {
        const width = el.getBoundingClientRect().width;
        el.toggleAttribute('data-stack', width > 0 && width < 720);
    }

    teardownDetailLayoutObserver() {
        if (this._detailLayoutRo) {
            this._detailLayoutRo.disconnect();
            this._detailLayoutRo = null;
        }
        this._detailLayoutEl = null;
    }

    handleMenuSelectionChange(event) {
        this.dispatchEvent(new CustomEvent('menu-selection-change', {
            detail: event.detail,
            bubbles: true,
            composed: true
        }));
    }

    userFacingError(err, fallback) {
        // A 403/404 on the open case may mean access just ended: confirm and react.
        if ((err?.status === 403 || err?.status === 404) && this.selectedCaseId) {
            this._verifyCaseAccess({ force: true });
        }
        return friendlyCasesError(err?.message, fallback, err?.status, err?.code);
    }

    _startCaseAccessWatch() {
        this._stopCaseAccessWatch();
        this._accessWatchTimer = setInterval(() => {
            if (!document.hidden) this._refreshOpenCase();
        }, 60 * 1000);
        this._onAccessWake = () => { if (!document.hidden) this._refreshOpenCase(); };
        window.addEventListener('focus', this._onAccessWake);
        document.addEventListener('visibilitychange', this._onAccessWake);
    }

    _stopCaseAccessWatch() {
        if (this._accessWatchTimer) clearInterval(this._accessWatchTimer);
        this._accessWatchTimer = null;
        if (this._onAccessWake) {
            window.removeEventListener('focus', this._onAccessWake);
            document.removeEventListener('visibilitychange', this._onAccessWake);
            this._onAccessWake = null;
        }
    }

    /** On the minute and on returning to the tab: is the open case still ours, and what's new in its workflows. */
    _refreshOpenCase() {
        this._verifyCaseAccess();
        this.workflows.refreshIfStale(this.selectedCaseId);
    }

    /** Ask the server whether the open case is still ours (throttled unless forced). */
    async _verifyCaseAccess({ force = false } = {}) {
        const caseId = String(this.selectedCaseId || '');
        if (!caseId || this._accessCheck) return;
        if (!force && Date.now() - this._lastAccessCheckAt < 10 * 1000) return;
        this._lastAccessCheckAt = Date.now();
        this._accessCheck = getCaseAccess(caseId);
        try {
            if (await this._accessCheck === 'lost' && String(this.selectedCaseId) === caseId) {
                await this._handleCaseAccessLost([caseId]);
            }
        } finally {
            this._accessCheck = null;
        }
    }

    /**
     * Access to these cases ended: close the viewer (the server has stopped a Full Slicer
     * seat holding their files), leave the case if it's open, drop them from the list and
     * say why. Data already on screen can't be recalled; the server refuses everything else.
     */
    async _handleCaseAccessLost(caseIds = []) {
        const lost = new Set(caseIds.map(String));
        if (!lost.size) return;
        const openId = String(this.selectedCaseId || '');
        const openRow = this.cases.find((row) => String(row.id) === openId);
        const named = lost.has(openId) && openRow ? this.caseTitle(openRow) : '';

        if (this.showIframe || this.viewerLoading || this._viewerSessionToken) {
            this._viewerPushedState = false;
            await this._doCloseViewer();
        }
        this.cases = this.cases.filter((row) => !lost.has(String(row.id)));
        if (lost.has(openId)) {
            this.closePeopleDialog();
            this.editingCase = false;
            this.pendingInviteCount = 0;
            this.selectedCaseId = '';
            history.replaceState({}, '', this._buildCaseUrl(''));
        } else {
            this._replaceUrlWithCase();
        }
        this.errorMessage = named
            ? t('cases.accessLost', { title: `"${named}"` })
            : t('cases.accessLostUntitled');
    }

    async loadCases() {
        this.loading = true;
        this.errorMessage = '';
        try {
            const data = await listCases({ limit: 50 });
            this.cases = Array.isArray(data.cases) ? data.cases : [];
            this.sessionMeta = data.meta || null;
            // Read now, not before the request: a deep link may have opened a case meanwhile.
            const keepSelected = this.selectedCaseId;
            const openRow = keepSelected
                && (this.cases.find((row) => String(row.id) === String(keepSelected)) || await this._addCaseOutsideList(keepSelected));
            if (keepSelected && !openRow) {
                this.selectedCaseId = '';
            } else if (keepSelected) {
                this.markCaseCommentsSeen(openRow);
                this.loadCaseAttachments(keepSelected);
                this.loadCaseComments(keepSelected);
                this.loadCaseCollaborators(keepSelected);
            }
            if (this.subjectFilterId) this._loadSubjectFilter();
        } catch (err) {
            this.cases = [];
            this.sessionMeta = null;
            this.errorMessage = this.userFacingError(err, t('cases.loadFailed'));
            // The subject filter waits for the list; settle it, or "Loading" would stay up.
            if (this.subjectFilterId) this.subjectFilter = { ...this.subjectFilter, id: this.subjectFilterId, loading: false, error: '' };
        } finally {
            this.loading = false;
        }
    }

    /** Open a case; `subjectId`: the list was filtered to that subject, and Back returns to it so. */
    openCase(caseId, { subjectId = '' } = {}) {
        this.selectedCaseId = caseId;
        this.subjectFilterId = subjectId;
        this.errorMessage = '';
        const caseRow = this.cases.find((row) => String(row.id) === String(caseId));
        if (caseRow) this.markCaseCommentsSeen(caseRow);
        else this._addCaseOutsideList(caseId).then((row) => row && this.markCaseCommentsSeen(row));
        history.pushState({ caseId }, '', this._buildCaseUrl(caseId));
        this.refreshPendingInviteCount();
        this.loadCaseAttachments(caseId);
        this.loadCaseComments(caseId);
        this.loadCaseCollaborators(caseId);
    }

    /**
     * A case the list didn't bring (it has only the most recent cases; a subject page lists them
     * all): fetched and added to it, or null if it can't be opened.
     */
    async _addCaseOutsideList(caseId) {
        try {
            const row = await getCase(caseId);
            const already = this.cases.find((r) => String(r.id) === String(row.id));
            if (already) return already;
            this.cases = [...this.cases, row];
            return row;
        } catch (_) {
            return null;
        }
    }

    /** Show only the cases of `subject` ({ id, code? }) in the list (?subject=). */
    filterBySubject(subject) {
        this.handleCancelNewCase();
        this.closeListFilterMenus();
        this.attachmentSearchQuery = '';
        this.pendingInviteCount = 0;
        this.selectedCaseId = '';
        this.errorMessage = '';
        const id = String(subject?.id ?? '');
        if (id && id !== this.subjectFilterId) this.subjectFilter = { id, code: subject.code || '', loading: true, error: '' };
        this.subjectFilterId = id;
        history.pushState({}, '', this._buildCaseUrl('', id));
        // The control used is gone (a case page) or moved: focus what the list now shows.
        this._focusAfterRender('#subject-filter-label');
    }

    clearSubjectFilter() {
        this.handleCancelNewCase();
        this.subjectFilterId = '';
        history.pushState({}, '', this._buildCaseUrl('', ''));
        this._focusAfterRender('.page-heading');
    }

    /** Focus `selector` (tabindex="-1" if not focusable) once the page has rendered. */
    _focusAfterRender(selector) {
        this.updateComplete.then(() => this.renderRoot.querySelector(selector)?.focus());
    }

    /**
     * All of the filter subject's cases the user can see (the list has only the most recent cases),
     * added to the list, and the subject's code for the filter bar.
     */
    async _loadSubjectFilter() {
        const id = this.subjectFilterId;
        if (!id) {
            this.subjectFilter = null;
            return;
        }
        const code = this.subjectFilter?.id === id ? this.subjectFilter.code : '';
        this.subjectFilter = { id, code, loading: true, error: '' };
        try {
            const { cases = [], meta } = await listCases({ subject: id, limit: SUBJECT_FILTER_LIMIT });
            if (this.subjectFilterId !== id) return;
            const known = new Set(this.cases.map((row) => String(row.id)));
            const missing = cases.filter((row) => !known.has(String(row.id)));
            if (missing.length) this.cases = [...this.cases, ...missing];
            // A subject merged into another leads to that one (the server says which).
            const currentId = String(meta?.subject ?? id);
            const currentCode = cases[0]?.subject?.code || code;
            const mergedFrom = currentId !== id && code !== currentCode ? code : '';
            const total = Math.max(Number(meta?.total) || 0, cases.length);
            this.subjectFilter = { id: currentId, code: currentCode, loading: false, error: '', mergedFrom, total, shown: cases.length };
            if (currentId !== id) {
                this.subjectFilterId = currentId;
                history.replaceState({}, '', this._buildCaseUrl('', currentId));
            }
        } catch (err) {
            if (this.subjectFilterId !== id) return;
            this.subjectFilter = { id, code, loading: false, error: this.userFacingError(err, t('subjects.filterFailed')) };
        }
    }

    /** The cases in the list (all of them, or the filter subject's). */
    listedCases() {
        const id = this.subjectFilterId;
        return id ? this.cases.filter((row) => String(row.subject?.id ?? '') === id) : this.cases;
    }

    handleCaseListGroupedChange(event) {
        this.caseListGrouped = event.detail?.grouped === true;
        writeCaseListGrouped(this.caseListGrouped);
    }

    /**
     * Open a case, then `then(caseRow)` once it's in the list (notification deep-links).
     * Retries briefly if the case list has not finished loading.
     */
    async _openCaseThen(caseId, then) {
        const id = String(caseId || '').trim();
        if (!id) return;
        this.openCase(id);
        for (let i = 0; i < 20; i += 1) {
            const caseRow = this.cases.find((row) => String(row.id) === id);
            if (caseRow) {
                await this.updateComplete;
                await then(caseRow);
                return;
            }
            await new Promise((r) => setTimeout(r, 100));
        }
    }

    /** Open case People dialog (used by notification deep-links). */
    openPeopleForCaseId(caseId) {
        return this._openCaseThen(caseId, (caseRow) => this.openPeopleDialog(caseRow));
    }

    /** Open the case's Workflows panel on `tab` (PANEL_TAB; Home's workflow request cards). */
    openWorkflowsForCaseId(caseId, tab) {
        return this._openCaseThen(caseId, (caseRow) => this.workflows.openPanel(caseRow, tab));
    }

    async refreshPendingInviteCount() {
        const caseRow = this.selectedCase;
        if (!caseRow?.id) { this.pendingInviteCount = 0; return; }
        try {
            const inv = await listCaseInvites(caseRow.id);
            this.pendingInviteCount = (inv.invites || []).length;
        } catch {
            this.pendingInviteCount = 0;
        }
    }

    caseLastModifiedAt(caseRow) {
        const times = [];
        const pushTime = (value) => {
            const ms = Date.parse(value || '');
            if (Number.isFinite(ms)) times.push(ms);
        };
        pushTime(caseRow?.updatedAt);
        pushTime(caseRow?.createdAt);
        for (const comment of caseRow?.comments || []) {
            pushTime(comment?.updatedAt || comment?.createdAt);
        }
        for (const attachment of caseRow?.attachments || []) {
            pushTime(attachment?.modifiedAt);
        }
        if (!times.length) return null;
        return new Date(Math.max(...times)).toISOString();
    }

    caseLastModifiedLabel(caseRow) {
        const at = this.caseLastModifiedAt(caseRow);
        const formatted = formatDateTime(at);
        if (!formatted) return '';

        const hasNestedActivity = (caseRow?.comments?.length || 0) > 0
            || (caseRow?.attachments?.length || 0) > 0;
        const createdMs = Date.parse(caseRow?.createdAt || '');
        const updatedMs = Date.parse(caseRow?.updatedAt || '');
        const onlyCreateStamp = Number.isFinite(createdMs)
            && !hasNestedActivity
            && (!Number.isFinite(updatedMs) || updatedMs <= createdMs);

        return onlyCreateStamp ? t('cases.created', { date: formatted }) : t('cases.modified', { date: formatted });
    }

    getCaseCommentSeenAt(caseId) {
        const key = String(caseId || '').trim();
        if (!key) return null;
        const value = readCaseCommentSeenMap()[key];
        if (!value) return null;
        const ms = Date.parse(value);
        return Number.isFinite(ms) ? ms : null;
    }

    markCaseCommentsSeen(caseRow) {
        const caseId = String(caseRow?.id || '').trim();
        if (!caseId) return;
        let latest = Date.now();
        for (const comment of caseRow?.comments || []) {
            const ms = Date.parse(comment?.createdAt || comment?.updatedAt || '');
            if (Number.isFinite(ms) && ms > latest) latest = ms;
        }
        const map = readCaseCommentSeenMap();
        map[caseId] = new Date(latest).toISOString();
        writeCaseCommentSeenMap(map);
        this.requestUpdate();
    }

    countNewCaseComments(caseRow) {
        const seenAt = this.getCaseCommentSeenAt(caseRow?.id);
        if (seenAt == null) return 0;
        const myId = this.currentKeycloakSub
            ? String(this.currentKeycloakSub).toLowerCase()
            : '';
        let count = 0;
        for (const comment of caseRow?.comments || []) {
            const createdMs = Date.parse(comment?.createdAt || '');
            if (!Number.isFinite(createdMs) || createdMs <= seenAt) continue;
            const authorId = comment?.author?.id
                ? String(comment.author.id).toLowerCase()
                : '';
            if (myId && authorId && authorId === myId) continue;
            count += 1;
        }
        return count;
    }

    backToCaseList() {
        this.pendingInviteCount = 0;
        this.closeListFilterMenus();
        this.attachmentSearchQuery = '';
        this.selectedCaseId = '';
        this.errorMessage = '';
        history.pushState({}, '', this._buildCaseUrl(''));
    }

    canManageCollaborators(caseRow) {
        const role = this.myCaseRole(caseRow);
        return role === 'admin';
    }

    /** Owner/admin/collaborator can invite; read_only cannot. */
    canInviteCollaborators(caseRow) {
        const role = this.myCaseRole(caseRow);
        return role === 'admin' || role === 'collaborator';
    }

    myCaseRole(caseRow) {
        if (!caseRow) return null;
        if (caseRow.myRole) return caseRow.myRole;
        if (this.currentKeycloakSub && caseRow.owner_id === this.currentKeycloakSub) return 'admin';
        return null; // the server's myRole covers site admins; org admins get only their membership
    }

    canEditCaseContent(caseRow) {
        const role = this.myCaseRole(caseRow);
        return role === 'admin' || role === 'collaborator';
    }

    /** The case open in the viewer can be saved to (read-only members can look, not save). */
    canSaveToOpenCase() {
        return this.canEditCaseContent(this.cases.find((c) => String(c.id) === String(this.selectedCaseId)));
    }

    /** A loaded attachment of a case, by id. */
    _attachment(caseId, attachmentId) {
        const caseRow = this.cases.find((c) => String(c.id) === String(caseId));
        return (caseRow?.attachments || []).find((a) => String(a.id) === String(attachmentId)) || null;
    }

    /** Change fields of one loaded attachment, in place in this.cases. */
    _patchAttachment(caseId, attachmentId, fields) {
        this.cases = this.cases.map((c) => (String(c.id) !== String(caseId) || !Array.isArray(c.attachments) ? c : {
            ...c,
            attachments: c.attachments.map((a) => (String(a.id) === String(attachmentId) ? { ...a, ...fields } : a)),
        }));
    }

    isMyAttachment(attachment) {
        if (!attachment || !this.currentKeycloakSub) return false;
        return attachment.uploadedBy === this.currentKeycloakSub;
    }

    /** Any case member (including read_only) may comment. */
    canCommentOnCase(caseRow) {
        return Boolean(this.myCaseRole(caseRow));
    }

    normalizePayloadAttachment(att) {
        return {
            id: att.id,
            name: att.original_filename,
            filenameDownload: att.original_filename,
            filesize: att.size_bytes ?? null,
            mimeType: att.mime_type || 'application/octet-stream',
            modifiedAt: att.updatedAt || att.createdAt || null,
            uploadedBy: att.uploaded_by ?? null,
            openWith: att.open_with || null, // the file's default (a menu key); null: the case default
            isMrb:             att.isMrb              ?? false,
            canOpenInSlicer:    att.canOpenInSlicer    ?? false,
            canPreviewInBrowser: att.canPreviewInBrowser ?? false,
            _source: 'payload',
        };
    }

    async loadCaseAttachments(caseId) {
        try {
            const data = await listAttachments(caseId);
            const normalized = (data.attachments || []).map((a) => this.normalizePayloadAttachment(a));
            this.cases = this.cases.map((row) =>
                String(row.id) === String(caseId) ? { ...row, attachments: normalized } : row
            );
        } catch {
            // non-fatal; files panel shows empty
        }
    }

    async loadCaseCollaborators(caseId) {
        try {
            const data = await listCollaborators(caseId);
            this.cases = this.cases.map((row) =>
                String(row.id) === String(caseId)
                    ? { ...row, keycloakCollaborators: data.collaborators || [], _ownerInfo: data.owner || row._ownerInfo || null }
                    : row
            );
        } catch {
            // non-fatal; mention picker shows empty
        }
    }

    async loadCaseComments(caseId) {
        try {
            const data = await listComments(caseId);
            const comments = (data.comments || []).map((c) => ({
                id:        c.id,
                body:      c.body,
                createdAt: c.createdAt,
                author_id: c.author_id,
                author:    c.author,
                mentions:  c.mentions || {},
            }));
            this.cases = this.cases.map((row) =>
                String(row.id) === String(caseId) ? { ...row, comments } : row
            );
        } catch {
            // non-fatal; comment panel shows empty
        }
    }

    casePeopleCount(caseRow) {
        return this.buildPeopleMembers(caseRow).length;
    }

    buildPeopleMembers(caseRow) {
        const members = [];
        if (caseRow?.owner_id != null) {
            const ownerInfo = caseRow._ownerInfo || {};
            members.push({
                id: String(caseRow.owner_id),
                email: ownerInfo.email || '',
                username: ownerInfo.email || '',
                firstName: ownerInfo.firstName || '',
                lastName: ownerInfo.lastName || '',
                displayName: ownerInfo.displayName || [ownerInfo.firstName, ownerInfo.lastName].filter(Boolean).join(' ') || ownerInfo.email || '',
                avatarUrl: ownerInfo.avatarUrl || null,
                role: 'admin',
                locked: true,
            });
        }
        for (const entry of caseRow?.keycloakCollaborators || []) {
            if (!entry?.id) continue;
            if (entry.type === 'group') {
                members.push({
                    id: entry.id,
                    type: 'group',
                    displayName: entry.displayName || '',
                    memberCount: entry.memberCount ?? null,
                    groupMembers: entry.members || [],
                    hiddenMemberCount: entry.hiddenMemberCount || 0,
                    role: entry.role || 'collaborator',
                    locked: false,
                });
                continue;
            }
            members.push({
                id: entry.id,
                email: entry.email || '',
                username: entry.email || '',
                firstName: entry.firstName || '',
                lastName: entry.lastName || '',
                displayName: entry.displayName || [entry.firstName, entry.lastName].filter(Boolean).join(' ') || entry.email || '',
                avatarUrl: entry.avatarUrl || null,
                role: entry.role || 'collaborator',
                siteAdmin: entry.siteAdmin === true,
                needsRole: entry.needsRole === true,
                locked: false,
            });
        }
        return members;
    }

    async openPeopleDialog(caseRow) {
        const dialog = this.renderRoot?.querySelector('#case-people-dialog');
        if (!dialog) return;

        const canInvite = this.canInviteCollaborators(caseRow);
        const canManage = this.canManageCollaborators(caseRow);
        dialog.canInvite = canInvite;
        dialog.canManage = canManage;
        dialog.saving = this.savingCollaborators;
        dialog.error = '';

        dialog.availableGroups = [];
        if (canInvite) {
            try {
                dialog.availableGroups = await listAllGroups();
            } catch { /* non-fatal; group picker just stays empty */ }
        }

        const myRole = this.myCaseRole(caseRow);
        dialog.roleOptions = (myRole === 'admin')
            ? null  // admins get all options (default)
            : [
                { value: '',             label: t('roles.selectRole'), disabled: true },
                { value: 'collaborator', label: t('roles.collaborator') },
                { value: 'read_only',    label: t('roles.readOnly') },
            ];
        dialog.currentUserId = this.currentKeycloakSub || '';
        dialog.lookupFn = async (email) => {
            const data = await lookupCaseUser(email);
            return data.user;
        };
        dialog.searchFn = searchPeopleByName;
        dialog.inviteFn = async ({ email, userId, role }) => {
            const data = await inviteCollaborator(caseRow.id, { email, userId, role });
            if (data.status === 'added') {
                try {
                    const fresh = await listCollaborators(caseRow.id);
                    this.cases = this.cases.map((row) =>
                        row.id === caseRow.id
                            ? { ...row, keycloakCollaborators: fresh.collaborators }
                            : row
                    );
                } catch { /* non-fatal */ }
            }
            return {
                status:    data.status,
                emailSent: data.emailSent,
                collaborator: data.collaborator,
            };
        };
        dialog.groupInviteFn = async ({ groupId, role }) => {
            const data = await proposeGroupCollaborator(caseRow.id, { groupId, role });
            if (data.status === 'added') {
                try {
                    const fresh = await listCollaborators(caseRow.id);
                    this.cases = this.cases.map((row) =>
                        row.id === caseRow.id
                            ? { ...row, keycloakCollaborators: fresh.collaborators }
                            : row
                    );
                } catch { /* non-fatal */ }
            }
            return { status: data.status, group: data.group };
        };
        let collaborators = caseRow.keycloakCollaborators || [];
        let ownerInfo = caseRow._ownerInfo || null;
        try {
            const fresh = await listCollaborators(caseRow.id);
            collaborators = fresh.collaborators || [];
            if (fresh.owner) ownerInfo = fresh.owner;
            this.cases = this.cases.map((row) =>
                row.id === caseRow.id
                    ? { ...row, keycloakCollaborators: collaborators, _ownerInfo: ownerInfo }
                    : row
            );
        } catch { /* use cached */ }
        const enrichedRow = { ...caseRow, keycloakCollaborators: collaborators, _ownerInfo: ownerInfo };
        let pendingInvites = [];
        try {
            const inv = await listCaseInvites(caseRow.id);
            pendingInvites = inv.invites || [];
        } catch { /* non-fatal */ }
        await dialog.open(this.buildPeopleMembers(enrichedRow), { pendingInvites });
        this.pendingInviteCount = pendingInvites.length;
    }

    closePeopleDialog() {
        this.renderRoot?.querySelector('#case-people-dialog')?.close?.();
    }

    async handlePeopleInvited(event) {
        const caseRow = this.selectedCase;
        if (!caseRow?.id) return;
        const dialog = this.renderRoot?.querySelector('#case-people-dialog');

        try {
            const fresh = await listCollaborators(caseRow.id);
            this.cases = this.cases.map((row) =>
                row.id === caseRow.id
                    ? { ...row, keycloakCollaborators: fresh.collaborators }
                    : row
            );
            const next = this.cases.find((r) => r.id === caseRow.id) || caseRow;
            if (dialog) dialog.members = dialog.sortMembers(this.buildPeopleMembers(next));
        } catch { /* non-fatal */ }
        try {
            const inv = await listCaseInvites(caseRow.id);
            const pendingInvites = inv.invites || [];
            if (dialog) dialog.pendingInvites = pendingInvites;
            this.pendingInviteCount = pendingInvites.length;
            window.dispatchEvent(new CustomEvent('notifications-invalidate'));
        } catch { /* non-fatal */ }
    }

    async handlePeopleApproveInvite(event) {
        const caseRow = this.selectedCase;
        const inviteId = event.detail?.inviteId;
        if (!caseRow?.id || !inviteId || this.savingCollaborators) return;
        this.savingCollaborators = true;

        try {
            const data = await approveCaseInvite(caseRow.id, inviteId);
            await this.handlePeopleInvited({ detail: { status: data.status || 'approved' } });
            const dialog = this.renderRoot?.querySelector('#case-people-dialog');
            if (dialog && data.status === 'signup_invite') {
                // Keycloak emails the account-setup link; nobody else ever sees it.
                if (data.emailSent === false) dialog.error = t('people.inviteEmailFailed');
                else dialog.lookupMessage = t('people.inviteApprovedEmailed');
            }
        } catch (err) {
            const dialog = this.renderRoot?.querySelector('#case-people-dialog');
            if (dialog) dialog.error = this.userFacingError(err, t('errors.approveInviteFailed'));
        } finally {
            this.savingCollaborators = false;
        }
    }

    async handlePeopleRejectInvite(event) {
        const caseRow = this.selectedCase;
        const inviteId = event.detail?.inviteId;
        if (!caseRow?.id || !inviteId || this.savingCollaborators) return;
        this.savingCollaborators = true;

        try {
            await rejectCaseInvite(caseRow.id, inviteId);
            await this.handlePeopleInvited({ detail: { status: 'rejected' } });
        } catch (err) {
            const dialog = this.renderRoot?.querySelector('#case-people-dialog');
            if (dialog) dialog.error = this.userFacingError(err, t('errors.rejectInviteFailed'));
        } finally {
            this.savingCollaborators = false;
        }
    }

    async handlePeopleSave(event) {
        const caseRow = this.selectedCase;
        if (!caseRow?.id || this.savingCollaborators) return;
        if (!this.canManageCollaborators(caseRow)) return;

        const members = Array.isArray(event.detail?.members) ? event.detail.members : [];

        this.savingCollaborators = true;
        const dialog = this.renderRoot?.querySelector('#case-people-dialog');
        if (dialog) {
            dialog.saving = true;
            dialog.error = '';
        }
        try {
            const collaborators = members
                .map((entry) => ({ id: entry?.userId, role: entry?.role || 'collaborator' }))
                .filter((entry) => entry.id);
            const data = await updateCollaborators(caseRow.id, collaborators);
            const next = Array.isArray(data.collaborators) ? data.collaborators : [];
            this.cases = this.cases.map((row) => (
                row.id === caseRow.id ? { ...row, keycloakCollaborators: next } : row
            ));
            this.closePeopleDialog();
        } catch (err) {
            if (dialog) {
                dialog.error = this.userFacingError(err, "Couldn't update people. Please try again.");
            }
        } finally {
            this.savingCollaborators = false;
            if (dialog) dialog.saving = false;
        }
    }

    async handlePostComment(event, caseRow) {
        const text = String(event.detail?.text || '').trim();
        if (!caseRow?.id || !text || this.postingComment) return;
        if (!this.canCommentOnCase(caseRow)) return;

        // currentTarget is only set during sync dispatch; keep it across await.
        const panel = event.currentTarget;

        this.postingComment = true;
        this.errorMessage = '';
        try {
            const data = await createComment(caseRow.id, text);
            const c = data.comment;
            const created = c ? {
                id:        c.id,
                body:      c.body,
                createdAt: c.createdAt,
                author_id: c.author_id,
                author:    c.author,
                mentions:  c.mentions || {},
            } : null;
            panel?.clearDraft?.();
            this.cases = this.cases.map((row) => {
                if (row.id !== caseRow.id) return row;
                const comments = Array.isArray(row.comments) ? [...row.comments] : [];
                if (created?.id) comments.push(created);
                return { ...row, comments };
            });
            const updated = this.cases.find((row) => row.id === caseRow.id);
            if (updated) this.markCaseCommentsSeen(updated);
        } catch (err) {
            this.errorMessage = this.userFacingError(err, "Couldn't send your comment. Please try again.");
        } finally {
            this.postingComment = false;
        }
    }

    // New Case form
    /** `subject` ({ id, code, caseCount }): the new case starts linked to it (a subject page). */
    openNewCaseForm({ subject = null } = {}) {
        this.showNewCaseForm = true;
        this.newCaseTitle = '';
        this.newCaseDescription = '';
        this.newCaseInitialChoice = subject ? { kind: 'existing', subject } : NO_SUBJECT;
        this.newCaseSubject = subject
            ? { choice: this.newCaseInitialChoice, ready: false }
            : { choice: NO_SUBJECT, ready: true };
        this.newCaseError = '';
        // Focus the title input after render
        this.updateComplete.then(() => {
            this.shadowRoot?.querySelector('#new-case-title')?.focus();
        });
    }

    handleCancelNewCase() {
        this.showNewCaseForm = false;
        this.newCaseTitle = '';
        this.newCaseDescription = '';
        this.newCaseError = '';
        this.creatingCase = false;
    }

    async handleNewCaseSubmit(e) {
        e.preventDefault();
        if (this.creatingCase) return;

        const title = this.newCaseTitle.trim();
        if (!title) {
            this.newCaseError = t('cases.titleRequired');
            return;
        }

        const { choice, ready } = this.newCaseSubject || {};
        if (!ready) return; // an existing subject's cases are still loading, to check it's the same person

        this.creatingCase = true;
        this.newCaseError = '';
        try {
            const data = await createCase({
                title,
                description: this.newCaseDescription.trim() || undefined,
                status: 'active',
                newSubject: choice?.kind === 'new' || undefined,
                subjectId: choice?.kind === 'existing' ? choice.subject.id : undefined,
            });
            const created = data.case;
            if (data.subjectFailed) this.showToast(t('subjects.newCaseSubjectFailed'));
            // Prepend to list and open immediately (back to the subject page if it was made there, for it)
            this.cases = [created, ...this.cases];
            const subjectId = String(created.subject?.id ?? '') === this.subjectFilterId ? this.subjectFilterId : '';
            this.handleCancelNewCase();
            this.openCase(created.id, { subjectId });
        } catch (err) {
            this.newCaseError = this.userFacingError(err, "Couldn't create the case. Please try again.");
        } finally {
            this.creatingCase = false;
        }
    }

    mergeCaseUpdate(caseRow, updated = {}) {
        // updateCase remaps with empty nested collections — keep local arrays.
        const next = { ...caseRow, ...updated };
        next.attachments = Array.isArray(caseRow.attachments) ? caseRow.attachments : [];
        next.comments = Array.isArray(caseRow.comments) ? caseRow.comments : [];
        next.collaborators = Array.isArray(updated.collaborators)
            ? updated.collaborators
            : (Array.isArray(caseRow.collaborators) ? caseRow.collaborators : []);
        return next;
    }

    /** <case-subject> saved a change: show it on the case, and say what happened. */
    handleSubjectChanged({ caseId, subject, previous }) {
        this.cases = this.cases.map((row) => (String(row.id) === String(caseId) ? { ...row, subject } : row));
        this.showToast(subject
            ? t('subjects.linked', { code: subject.code })
            : t('subjects.removed', { code: previous?.code ?? '' }));
    }

    async handleArchiveCase(caseRow) {
        if (!caseRow?.id || this.archivingCase) return;
        if (!this.canManageCollaborators(caseRow)) return;
        this.archivingCase = true;
        this.errorMessage = '';
        try {
            const data = await updateCase(caseRow.id, { status: 'archived' });
            const updated = data.case;
            this.cases = this.cases.map((row) =>
                row.id === caseRow.id ? this.mergeCaseUpdate(row, updated) : row
            );
            this.cancelEditCase();
        } catch (err) {
            this.errorMessage = this.userFacingError(err, "Couldn't archive this case. Please try again.");
        } finally {
            this.archivingCase = false;
        }
    }

    // Inline case edit
    startEditCase(caseRow) {
        if (!this.canEditCaseContent(caseRow)) return;
        this.editingCase = true;
        this.editCaseTitle = caseRow.title || '';
        this.editCaseDesc = caseRow.description || '';
        this.caseEditError = '';
        this.updateComplete.then(() => {
            this.shadowRoot?.querySelector('#edit-case-title')?.focus();
        });
    }

    cancelEditCase() {
        this.editingCase = false;
        this.editCaseTitle = '';
        this.editCaseDesc = '';
        this.caseEditError = '';
        this.savingCaseEdit = false;
    }

    async saveEditCase(caseRow) {
        if (this.savingCaseEdit) return;
        if (!this.canEditCaseContent(caseRow)) return;
        const title = this.editCaseTitle.trim();
        if (!title) { this.caseEditError = t('cases.titleRequired'); return; }

        this.savingCaseEdit = true;
        this.caseEditError = '';
        try {
            const data = await updateCase(caseRow.id, {
                title,
                description: this.editCaseDesc.trim() || null
            });
            const updated = data.case;
            this.cases = this.cases.map((row) =>
                row.id === caseRow.id ? this.mergeCaseUpdate(row, updated) : row
            );
            this.cancelEditCase();
        } catch (err) {
            this.caseEditError = this.userFacingError(err, "Couldn't save your changes. Please try again.");
        } finally {
            this.savingCaseEdit = false;
        }
    }

    // Attachment download
    async handleDownloadAttachment(caseRow, attachment) {
        if (!attachment?.id || this.downloadingAttachmentIds.has(attachment.id)) return;
        if (!this.canEditCaseContent(caseRow)) return;

        const name = attachmentFileName(attachment);
        this.setDownloading(attachment.id, true);
        this.downloadStatusText = t('cases.downloadStarting', { name });
        this.uploadError = '';
        try {
            const url = `${API_URL}/api/cases/${encodeURIComponent(caseRow.id)}/attachments/${encodeURIComponent(attachment.id)}`;
            const res = await fetch(url, { credentials: 'include' });
            if (!res.ok) throw new Error(`Download failed (${res.status})`);
            const blob = await res.blob();
            const blobUrl = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = blobUrl;
            link.download = name;
            document.body.appendChild(link);
            link.click();
            link.remove();
            URL.revokeObjectURL(blobUrl);
            this.downloadStatusText = t('cases.downloadStarted', { name });
        } catch (err) {
            this.downloadStatusText = '';
            this.uploadError = this.userFacingError(err, t('cases.downloadFailed'));
        } finally {
            this.setDownloading(attachment.id, false);
        }
    }

    /** Track which rows have a download starting: only that row's button is busy, everything else stays usable. */
    setDownloading(attachmentId, on) {
        const next = new Set(this.downloadingAttachmentIds);
        if (on) next.add(attachmentId);
        else next.delete(attachmentId);
        this.downloadingAttachmentIds = next;
    }

    // Attachment delete
    canRemoveAttachment(caseRow, attachment) {
        return this.myCaseRole(caseRow) === 'admin'
            || (this.isMyAttachment(attachment) && this.canEditCaseContent(caseRow));
    }

    /** A file row's Download / Remove, picked from its phone ⋯ menu. */
    onAttachmentAction(caseRow, attachment, key) {
        if (key === 'download') this.handleDownloadAttachment(caseRow, attachment);
        else if (key === 'remove') this.handleDeleteAttachment(caseRow, attachment);
    }

    /**
     * Phones: one ⋯ per file row in place of its icon buttons (CSS shows one or the other): the Open-with
     * grid when the file opens in a viewer, then Download and Remove.
     */
    renderNarrowAttachmentMenu(caseRow, attachment, openWith, canEdit) {
        const items = [
            canEdit && {
                key: 'download',
                label: t('cases.downloadFile'),
                disabled: this.downloadingAttachmentIds.has(attachment.id),
            },
            this.canRemoveAttachment(caseRow, attachment) && {
                key: 'remove',
                label: t('cases.removeFile'),
                disabled: !!this.deletingAttachmentId,
            },
        ].filter(Boolean);
        if (attachment?.canOpenInSlicer) {
            return this.workflows.renderMenu(caseRow, attachment, openWith, {
                slot: 'actions', more: true, extraItems: items, className: 'narrow-only',
            });
        }
        if (!items.length) return '';
        return html`
            <overflow-menu
                slot="actions"
                class="narrow-only"
                label=${t('common.moreActionsFor', { name: this.attachmentTitle(attachment) })}
                .items=${items}
            ></overflow-menu>
        `;
    }

    async handleDeleteAttachment(caseRow, attachment) {
        if (!attachment?.id || this.deletingAttachmentId) return;
        if (!this.canRemoveAttachment(caseRow, attachment)) return;
        if (!confirm(t('cases.confirmDeleteAttachment', { name: attachment.name || attachment.filenameDownload }))) return;

        this.deletingAttachmentId = attachment.id;
        this.uploadError = '';
        try {
            await deleteAttachment(caseRow.id, attachment.id);
            this.cases = this.cases.map((row) => {
                if (row.id !== caseRow.id) return row;
                return {
                    ...row,
                    attachments: (row.attachments || []).filter((a) => a.id !== attachment.id)
                };
            });
        } catch (err) {
            this.uploadError = this.userFacingError(err, "Couldn't remove that file. Please try again.");
        } finally {
            this.deletingAttachmentId = '';
        }
    }

    // File upload
    triggerFileUpload() {
        this.shadowRoot?.querySelector('#attach-file-input')?.click();
    }

    async handleFileSelected(event, caseRow) {
        const file = event.target?.files?.[0];
        // Reset input so the same file can be re-selected if needed
        if (event.target) event.target.value = '';
        if (file) await this.uploadFiles(caseRow, [file]);
    }

    /**
     * Upload files to the case one at a time (resumable TUS), with progress shown on the case,
     * after asking what each opens with by default (cancelling that uploads nothing).
     * The server records each attachment when its upload finishes.
     */
    async uploadFiles(caseRow, files) {
        if (!files.length || !caseRow?.id) return;
        if (!this.canEditCaseContent(caseRow)) return;
        const openWith = await this.workflows.askOpenWith(caseRow, files);
        if (!openWith) return;
        this.uploadError = '';
        this.uploadFilesPayload(caseRow, files, openWith);
    }

    async uploadFilesPayload(caseRow, files, openWith = []) {
        // Upload files one at a time, reporting inline progress.
        // The server creates the attachment record in onUploadFinish, so there's no separate attach step.
        for (const [i, file] of files.entries()) {
            if (this.uploadError) break;
            this.uploadingFile = true;
            this.uploadProgress = 0;
            this.uploadStatusText = t('cases.uploadingFile', { name: file.name });
            try {
                await uploadCaseAttachment(caseRow.id, file, {
                    openWith: openWith[i] || undefined,
                    onProgress: (sent, total) => {
                        this.uploadProgress = total > 0 ? sent / total : 0;
                    },
                });
            } catch (err) {
                this.uploadError = this.userFacingError(err, 'Upload failed. Please try again.');
            }
        }
        this.uploadingFile = false;
        this.uploadProgress = 0;
        this.uploadStatusText = '';
        if (!this.uploadError) await this.loadCaseAttachments(caseRow.id);
    }

    /** Keyboard focus follows the viewer overlay: into it when it opens, back to where the user was when it closes. */
    syncViewerFocus() {
        if (this.showIframe) {
            this.shadowRoot?.querySelector('.iframe-header .primary-button')?.focus();
            return;
        }
        const previous = this._focusBeforeViewer;
        this._focusBeforeViewer = null;
        // Wait a frame: nested components (the "Open with" button re-enables) finish updating a tick
        // after this page does, and a disabled control cannot take focus.
        requestAnimationFrame(() => {
            if (previous?.isConnected) previous.focus();
        });
    }

    // Drag-and-drop attach
    isFileDrag(event) {
        return Array.from(event.dataTransfer?.types || []).includes('Files');
    }

    canDropAttachments(caseRow) {
        return this.canEditCaseContent(caseRow) && !this.openingAttachmentId;
    }

    handleAttachmentDragEnter(event, caseRow) {
        if (!this.isFileDrag(event)) return;
        event.preventDefault();
        this._attachmentDragDepth += 1;
        if (this.canDropAttachments(caseRow)) this.attachmentDragOver = true;
    }

    handleAttachmentDragOver(event, caseRow) {
        if (!this.isFileDrag(event)) return;
        // Always claim file drags so the browser doesn't navigate to a dropped file.
        event.preventDefault();
        const allowed = this.canDropAttachments(caseRow);
        event.dataTransfer.dropEffect = allowed ? 'copy' : 'none';
        this.attachmentDragOver = allowed;
    }

    handleAttachmentDragLeave(event) {
        if (!this.isFileDrag(event)) return;
        this._attachmentDragDepth = Math.max(0, this._attachmentDragDepth - 1);
        if (this._attachmentDragDepth === 0) this.attachmentDragOver = false;
    }

    handleAttachmentDrop(event, caseRow) {
        if (!this.isFileDrag(event)) return;
        event.preventDefault();
        this._attachmentDragDepth = 0;
        this.attachmentDragOver = false;
        if (!this.canDropAttachments(caseRow)) return;

        // Folders arrive as zero-byte "files"; skip them (entries must be read synchronously).
        const items = Array.from(event.dataTransfer.items || []).filter((item) => item.kind === 'file');
        const dropped = Array.from(event.dataTransfer.files || []);
        const files = dropped.filter((_, i) => !items[i]?.webkitGetAsEntry?.()?.isDirectory);
        if (files.length === 0) {
            if (dropped.length > 0) this.uploadError = t('cases.foldersNotSupported');
            return;
        }
        this.uploadFiles(caseRow, files);
    }

    startHeartbeat() {
        this.stopHeartbeat();
        const { heartbeatUrl } = getViewerSessionEndpoints();
        const ping = () => {
            sendViewerHeartbeat({
                sessionToken: this._viewerSessionToken,
                seatId: this._viewerSeatId,
                heartbeatUrl,
                includeUserActive: false,
                onIdleTimeout: () => this._handleViewerIdleTimeout()
            }).catch((err) => {
                // Removed from a case whose files this seat held: the server stopped it.
                if (err?.code === 'CASE_ACCESS_LOST') {
                    this._handleCaseAccessLost(err.caseIds?.length ? err.caseIds : [this.selectedCaseId]);
                }
            });
        };
        ping();
        this._readFullSlicerUnsaved(); // also notes where the seat stands, for _answerSlicerSaves
        this._heartbeatInterval = setInterval(() => {
            ping();
            this._readFullSlicerUnsaved(); // kept current for questions that can't wait for it
        }, 20000);
    }

    stopHeartbeat() {
        if (this._heartbeatInterval) {
            clearInterval(this._heartbeatInterval);
            this._heartbeatInterval = null;
        }
    }

    // Internal: cleans up UI + sends stop request. Does NOT touch history.
    async _doCloseViewer() {
        this.stopHeartbeat();
        resetViewerActivity();
        const token = this._viewerSessionToken;
        const seatId = this._viewerSeatId;
        const discard = this._discardOnClose;
        this._discardOnClose = false;
        this.clearViewerUiState();

        if (!token) return;
        // A seat that couldn't be cleared is stopped, which empties it all the same; one still
        // saving (409) is left to finish, as stopping it would lose that save.
        const keep = !discard || await discardFullSlicerScene(seatId).then(() => true, (err) => err?.status === 409);
        await this._releaseViewerSession(token, seatId, keep ? VIEWER_RELEASE_MODES.SOFT : VIEWER_RELEASE_MODES.HARD);
    }

    _releaseViewerSession(sessionToken, seatId, mode = VIEWER_RELEASE_MODES.SOFT) {
        const { stopUrl } = getViewerSessionEndpoints();
        return stopViewerSession({
            stopUrl,
            sessionToken,
            body: buildViewerStopBody({
                kind: VIEWER_KINDS.SLICER_GUI,
                sessionToken,
                seatId,
                mode
            })
        });
    }

    /** The Close button: asks first if Full Slicer has changes not saved to the case. */
    async closeViewer() {
        const choice = await this._askBeforeClosingFullSlicer();
        if (choice === null) return; // keep editing, or the viewer closed meanwhile
        // A save carries on in the background once closed; a cancelled one keeps the viewer open.
        if (choice === 'save' && !await this.saveCurrentScene('overwrite')) return;
        // Discarding clears the seat's scene and folder now; it stays warm for the next open.
        this._discardOnClose = choice === 'discard';
        this._closeViewerNow();
    }

    /**
     * Whether to close Full Slicer: 'close' (nothing to lose), 'save' or 'discard' as answered,
     * or null to stay. Asks after input in the viewer that Slicer counts as a change (or can't
     * say), so browsing slices alone doesn't ask; and when files saved in the seat's folder aren't
     * in the case, since the folder is emptied when the seat stops.
     */
    async _askBeforeClosingFullSlicer() {
        if (!this._fullSlicerWorkAtStake()) return 'close';
        const openId = this._viewerOpenId;
        const unsaved = await this._readFullSlicerUnsaved();
        if (openId !== this._viewerOpenId) return null;
        if (!unsaved) return 'close';
        this._unsavedClose = unsaved;
        const choice = await this.promptUnsavedClose();
        return openId === this._viewerOpenId ? choice : null;
    }

    /** Full Slicer is open on a case file. */
    _fullSlicerOpen() {
        return this.viewerKind === VIEWER_KINDS.SLICER_GUI && this.showIframe && Boolean(this.currentAttachmentId);
    }

    /** Full Slicer is open on a case file this person can save to, and no save of it is running. */
    _fullSlicerWorkAtStake() {
        return this._fullSlicerOpen() && this.canSaveToOpenCase() && !this._fullSlicerSaveRunning();
    }

    /** What closing would lose, from the seat's { sceneModified, seatWork }: { sceneChanged, seatWork }, or null. */
    _fullSlicerUnsaved({ sceneModified, seatWork } = {}) {
        const unsaved = { sceneChanged: this.hasUnsavedChanges && sceneModified !== false, seatWork: seatWork?.count ? seatWork : null };
        return unsaved.sceneChanged || unsaved.seatWork ? unsaved : null;
    }

    /**
     * Asks the seat (and keeps its answer for _fullSlicerMayLoseWork, and answers Slicer's own
     * saves); null if nothing could be lost.
     */
    async _readFullSlicerUnsaved() {
        if (!this._fullSlicerOpen()) return null;
        const openId = this._viewerOpenId;
        const state = await readSeatUnsavedState({ statusUrl: getViewerSessionEndpoints().statusUrl, seatId: this._viewerSeatId });
        if (openId !== this._viewerOpenId) return null;
        this._seatUnsavedState = state;
        this._answerSlicerSaves(state);
        return this._fullSlicerWorkAtStake() ? this._fullSlicerUnsaved(state) : null;
    }

    /**
     * Slicer's own saves since the last read. Save Data (the seat hands it to the page) saves to
     * the case, as the Save button does. A file Slicer wrote into its own folder gets a notice: it
     * isn't kept. The first read after opening only notes where the seat stands.
     */
    _answerSlicerSaves({ saveAsks, seatWork }) {
        const seen = this._slicerSavesSeen;
        const files = seatWork?.count ?? null;
        this._slicerSavesSeen = { saveAsks: saveAsks ?? seen?.saveAsks ?? null, files: files ?? seen?.files ?? null };
        if (!seen) return;
        if (Number.isInteger(saveAsks) && Number.isInteger(seen.saveAsks) && saveAsks > seen.saveAsks) {
            if (!this.canSaveToOpenCase()) {
                this.showViewerNotice(t('files.slicerSaveNotAllowed'));
            } else if (this._fullSlicerSaveRunning()) {
                this.showViewerNotice(t('files.saveAlreadyRunning'));
            } else if (!this._slicerSaveAsked) {
                this._slicerSaveAsked = this.saveCurrentScene('overwrite').finally(() => { this._slicerSaveAsked = null; });
            }
        } else if (Number.isInteger(files) && Number.isInteger(seen.files) && files > seen.files) {
            this.showViewerNotice(t('files.slicerSavedInSeat'));
        }
    }

    /** For questions that must be answered at once (leaving the page, closing the tab): the last known state. */
    _fullSlicerMayLoseWork() {
        return this._fullSlicerWorkAtStake() && Boolean(this._fullSlicerUnsaved(this._seatUnsavedState ?? {}));
    }

    /** Leaving the cases page (side menu, sign-out): asked by the app shell. */
    confirmLeave() {
        return !this._fullSlicerMayLoseWork() || window.confirm(t('files.unsavedLeaveWarning'));
    }

    /** The seat folder's files that aren't in the case, for the close question. */
    _seatWorkText({ count, files }) {
        const listed = files.map(({ name, changedCopy }) => (changedCopy ? t('files.unsavedChangedCopy', { name }) : name)).join(', ');
        return count > files.length ? t('files.unsavedSeatFilesMore', { names: listed, count: count - files.length }) : listed;
    }

    /** 'save', 'discard', or null to keep editing (also if dismissed). */
    async promptUnsavedClose() {
        this.requestUpdate(); // the question depends on this._unsavedClose
        await this.updateComplete;
        this.renderRoot?.querySelector('#unsaved-close-dialog')?.openDialog();
        return new Promise((resolve) => {
            this._unsavedCloseResolver = resolve;
        });
    }

    finishUnsavedClose(choice) {
        const resolver = this._unsavedCloseResolver;
        this._unsavedCloseResolver = null;
        this.renderRoot?.querySelector('#unsaved-close-dialog')?.closeDialog();
        if (resolver) resolver(choice ?? null);
    }

    // Full Slicer uses history.back() so the browser back button and the Close button are
    // indistinguishable to the user; SlicerWeb closes directly (see below).
    _closeViewerNow() {
        if (this.viewerKind === VIEWER_KINDS.SLICERWEB) {
            // SlicerWeb's own frame navigation adds shared history entries, so history.back()
            // may only step the iframe. Close directly and fix the URL in place.
            this._viewerPushedState = false;
            this._replaceUrlWithCase();
            // Tearing down the same-origin SlicerWeb frame (WASM heap, workers) blocks the shared
            // main thread, so hide the overlay and let it paint before removing the iframe.
            this._slicerWebPending = null;
            this.viewerClosing = true;
            const openId = this._viewerOpenId;
            requestAnimationFrame(() => setTimeout(() => {
                if (openId === this._viewerOpenId) this._doCloseViewer();
            }, 0));
        } else if (this._viewerPushedState) {
            this._viewerPushedState = false;
            history.back(); // popstate fires → _handlePopState → _doCloseViewer
        } else {
            this._doCloseViewer();
        }
    }

    // Called by the heartbeat idle timeout: clean up + fix URL in place (no back step). Nobody is
    // there to ask, so changes to the scene are saved to the case as a new file first.
    async _handleViewerIdleTimeout() {
        const unsaved = await this._readFullSlicerUnsaved();
        const copy = unsaved?.sceneChanged ? this._saveIdleCopy() : null;
        this._viewerPushedState = false;
        await this._doCloseViewer();
        this._replaceUrlWithCase();
        if (!copy) return;
        const minutes = Math.round(getViewerIdleMs() / 60000);
        const message = await copy.settled.then(
            () => t('files.idleClosedSaved', { minutes, name: copy.name }),
            (err) => t('files.idleClosedSaveFailed', { minutes, error: this.userFacingError(err, t('errors.saveSceneFailed')) }),
        );
        this.showErrorDialog({ title: t('files.idleClosedTitle'), message });
    }

    /** Save the open Full Slicer scene beside its file, named for when; { name, settled }. */
    _saveIdleCopy() {
        const pad = (n) => String(n).padStart(2, '0');
        const now = new Date();
        const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}.${pad(now.getMinutes())}`;
        const name = `${t('files.idleSaveName', { name: this._sceneFileName().replace(/\.mrb$/i, ''), date })}.mrb`;
        const target = { saveMode: 'saveAsNew', name, adopt: false };
        const { selectedCaseId: caseId, currentAttachmentId: attachmentId, _viewerOpenId: openId } = this;
        const settled = this._startSceneSave(this._fullSlicerSave(caseId, this._viewerSeatId, false), { caseId, attachmentId, openId, target });
        return { name, settled };
    }

    /** Name, size and date; for a file that can't be opened, also why (else only a hover tooltip, out of reach by touch or keyboard). */
    attachmentMetaLine(attachment) {
        const originalName = attachment.filenameDownload || '';
        const size = formatBytes(attachment.filesize);
        const modified = formatDateTime(attachment.modifiedAt);
        const details = [originalName, size, modified].filter(Boolean).join(' - ');
        if (this.attachmentCanActivate(attachment)) return details;
        return [details, this.attachmentOpenTitle(attachment)].filter(Boolean).join(' · ');
    }

    attachmentTitle(attachment) {
        return String(attachment?.name || attachment?.filenameDownload || 'Attachment');
    }

    filterAttachments(attachments = [], query = this.attachmentSearchQuery) {
        return filterByText(attachments, query, (row) => [this.attachmentTitle(row), row?.filenameDownload]);
    }

    sortAttachments(attachments = [], order = this.attachmentSortOrder) {
        return sortRows(attachments, order, { titleOf: (row) => this.attachmentTitle(row), timeOf: (row) => row?.modifiedAt });
    }

    caseTitle(caseRow) {
        return String(caseRow?.title || t('cases.untitled'));
    }

    filterCases(cases = [], query = this.caseSearchQuery) {
        return filterByText(cases, query, (row) => [this.caseTitle(row), row?.description, row?.subject?.code]);
    }

    sortCases(cases = [], order = this.caseSortOrder) {
        const byTime = (o) => sortRows(cases, o, { titleOf: (row) => this.caseTitle(row), timeOf: (row) => this.caseLastModifiedAt(row) });
        return order === SORT_BY_SUBJECT.value ? sortBySubject(byTime('newest')) : byTime(order);
    }

    closeListFilterMenus() {
        this.renderRoot?.querySelectorAll('list-filter-tools').forEach((el) => {
            el.closeMenus?.();
        });
    }

    handleAttachmentSearchChange(event) {
        this.attachmentSearchQuery = String(event.detail?.query || '');
    }

    handleAttachmentSortChange(event) {
        const order = String(event.detail?.order || '');
        if (!LIST_SORT_OPTIONS.some((opt) => opt.value === order)) return;
        this.attachmentSortOrder = order;
    }

    handleCaseSearchChange(event) {
        this.caseSearchQuery = String(event.detail?.query || '');
    }

    handleCaseSortChange(event) {
        const order = String(event.detail?.order || '');
        if (!CASE_SORT_OPTIONS.some((opt) => opt.value === order)) return;
        this.caseSortOrder = order;
    }

    attachmentOpenTitle(attachment, openWith) {
        if (attachment?.canOpenInSlicer) return t('cases.openWithWorkflow', { name: openWith.name });
        if (attachment?.canPreviewInBrowser) return t('cases.browserPreviewSoon');
        return t('cases.fileTypeUnsupported');
    }

    attachmentCanActivate(attachment) {
        return Boolean(attachment?.canOpenInSlicer || attachment?.canPreviewInBrowser);
    }

    accountDefaultViewer() {
        const { useFullSlicer, useSimplifiedViewer } = getCachedLocalSlicerViewerOptions();
        if (useFullSlicer && useSimplifiedViewer) return 'simplified';
        if (useFullSlicer) return 'full';
        return 'web';
    }

    clearViewerUiState() {
        this.showIframe = false;
        // A failed save's error and retry belong to the viewer it came from. A save still in
        // flight is kept so its result reaches the case list (a failure then shows as a toast).
        if (this._backgroundSave?.error) this._backgroundSave = null;
        this.iframeUrl = 'about:blank';
        this.viewerLoading = false;
        this.viewerLoadingDetail = '';
        this.viewerSimplified = false;
        this.viewerKind = VIEWER_KINDS.SLICER_GUI;
        this.viewerClosing = false;
        this.currentFileName = '';
        this._slicerWebRun += 1; // cancels any in-flight SlicerWeb load
        this._viewerOpenId += 1; // orphans any in-flight open request
        this._slicerWebPending = null;
        this._viewerSessionToken = null;
        this._viewerSeatId = null;
        this.openingAttachmentId = '';
        this.hasUnsavedChanges = false;
        this._seatUnsavedState = null;
        this._slicerSavesSeen = null;
        this.showViewerNotice(null);
        this.isSavingScene = false;
        // A save question still open was about the viewer that just closed.
        if (this._sceneCopyResolver) this.finishSceneCopy(null);
        if (this._saveAsNewResolver) this.finishSaveAsNew(false);
        if (this._unsavedCloseResolver) this.finishUnsavedClose(null);
        this._sceneCopyName = '';
    }

    /** Open a file in Full Slicer, with the chosen workflow's startup configuration ({}: none). */
    async handleOpenAttachment(caseRow, attachment, { startupConfig = {} } = {}) {
        if (this.openingAttachmentId) return;

        if (attachment?.canPreviewInBrowser && !attachment?.canOpenInSlicer) {
            this.errorMessage = t('cases.browserPreviewNote');
            return;
        }
        if (!attachment?.canOpenInSlicer) return;

        const useSimplified = startupConfig.module === SIMPLIFIED_VIEWER_MODULE;
        const viewerLabel = viewerDisplayName(VIEWER_KINDS.SLICER_GUI, { simplified: useSimplified });

        this._focusBeforeViewer = deepActiveElement();
        // Closing the viewer while this request is in flight bumps _viewerOpenId; a superseded
        // request must not touch the UI, and must release the seat it started.
        const openId = ++this._viewerOpenId;
        const isSuperseded = () => openId !== this._viewerOpenId;

        this.openingAttachmentId = attachment.id;
        this.errorMessage = '';
        this.currentFileName = attachmentFileName(attachment);
        this.currentAttachmentId = attachment.id; // what Save replaces
        this.selectedCaseId = caseRow.id;
        this.hasUnsavedChanges = false;
        this.viewerKind = VIEWER_KINDS.SLICER_GUI;
        this.viewerSimplified = useSimplified;
        this.viewerLoading = true;
        this.viewerLoadingDetail = attachment.filesize && attachment.filesize > 50 * 1024 * 1024
            ? t('cases.preparingFileLarge', { name: this.currentFileName, mb: Math.round(attachment.filesize / (1024 * 1024)) })
            : t('cases.preparingFile', { name: this.currentFileName });
        this.showIframe = true;
        this.iframeUrl = 'about:blank';

        try {
            this.stopHeartbeat();
            const data = await openPayloadAttachmentFullSlicer(caseRow.id, attachment.id, {
                startupConfig
            });
            if (isSuperseded()) {
                if (data.sessionToken) {
                    this._releaseViewerSession(
                        data.sessionToken,
                        data.seatId != null ? Number(data.seatId) : null
                    ).catch(() => {});
                }
                return;
            }

            this._viewerSessionToken = data.sessionToken || null;
            this._viewerSeatId = data.seatId != null ? Number(data.seatId) : null;
            this.currentFileName = data.fileName || this.currentFileName;
            this.viewerSimplified = data.useSimplifiedViewer === true || useSimplified;

            this.iframeUrl = buildSlicerGuiLoaderUrl({
                fileId: data.stagedKey || attachment.fileId,
                fileName: this.currentFileName,
                vncPath: data.vncPath || data.slicerGuiUrl || '',
                sessionToken: this._viewerSessionToken,
                vncPassword: data.vncPassword || '',
                seatId: this._viewerSeatId,
                simplified: this.viewerSimplified,
                embed: true,
                quick: false
            });
            markViewerActivity();
            this.startHeartbeat();
            this.viewerLoading = true;
            this.viewerLoadingDetail = t('cases.openingViewerReady', { viewer: viewerLabel });
            this.openingAttachmentId = '';

            this._pushViewerHistory(caseRow.id);
        } catch (err) {
            if (isSuperseded()) return;
            this.clearViewerUiState();
            this.errorMessage = this.userFacingError(err, "Couldn't open the viewer. Please try again.");
        }
    }

    /** The SlicerWeb channel this person launches: their Settings choice, or the app default. */
    slicerWebChannel() {
        return resolveSlicerWebChannel(getCachedUserPreferences().slicerWebChannel);
    }

    /**
     * The case toolbar's ⋯ menu: Workflows (everyone; with the count of requests waiting for
     * admins), Edit details (editors) and Settings (admins). People keeps its own button.
     */
    caseActions(caseRow, { canEdit, canManage }) {
        return [
            this.workflows.actionItem(caseRow),
            ...(canEdit && !this.editingCase && !this.archivingCase ? [{ key: 'edit', label: t('cases.editDetails') }] : []),
            ...(canManage ? [{ key: 'settings', label: t('caseSettings.open') }] : []),
        ];
    }

    onCaseAction(caseRow, key) {
        if (key === 'people') this.openPeopleDialog(caseRow);
        else if (key === 'workflows') this.workflows.openPanel(caseRow);
        else if (key === 'edit') this.startEditCase(caseRow);
        else if (key === 'settings') this.showCaseSettings = true;
    }

    /** Launch a file (attachment null: the blank viewer) in its viewer, with its workflow on top. */
    openWith(caseRow, attachment, { viewer, workflow }) {
        if (viewer === VIEWER.FULL) return this.handleOpenAttachment(caseRow, attachment, { startupConfig: workflow?.startupConfig || {} });
        const params = workflow ? { extensions: workflow.extensions, module: workflow.startupConfig.module } : {};
        return attachment ? this.handleOpenSlicerWeb(caseRow, attachment, params) : this.handleOpenBlankSlicerWeb(caseRow, params);
    }

    /**
     * SlicerWeb URL for this person's channel, with a workflow's extensions and start module ({}:
     * SlicerWeb's defaults). The installed build's SHA goes in as ?v= so a new build skips any
     * stale service-worker cache. Extensions earlier launches left installed are forgotten first,
     * so only the workflow's load.
     */
    async _slicerWebUrl(params = {}) {
        resetSlicerWebExtensions();
        const channel = this.slicerWebChannel();
        const statusData = await fetch('/api/slicerweb/status', { credentials: 'include' })
            .then((r) => r.ok ? r.json() : null)
            .catch(() => null);
        const sha = statusData?.[channel] ?? null;
        return buildSlicerWebUrl({ channel, sha, ...params });
    }

    async handleOpenSlicerWeb(caseRow, attachment, slicerWebParams) {
        if (this.openingAttachmentId || !attachment?.canOpenInSlicer) return;

        this._viewerOpenId += 1;
        this._focusBeforeViewer = deepActiveElement();
        this.errorMessage = '';
        this.currentFileName = attachmentFileName(attachment);
        this.viewerKind = VIEWER_KINDS.SLICERWEB;
        this.viewerSimplified = false;
        this.viewerLoading = true;
        this.showIframe = true;
        this.currentAttachmentId = attachment.id;
        this.selectedCaseId = caseRow.id;

        // For the latest channel: open immediately with whatever is installed.
        // A background download may already be in progress (started on page load).
        // When it finishes, a toast notifies the user so they can reopen for the new version.

        this.viewerLoadingDetail = t('cases.openingSlicerWeb');
        this.showIframe = true;
        this._slicerWebRun += 1;
        // Download while the runtime starts; both are awaited in loadPendingIntoSlicerWeb.
        const download = fetchPayloadAttachmentContent(caseRow.id, attachment.id);
        download.catch(() => {}); // surfaced when awaited
        this._slicerWebPending = {
            download, fileName: this.currentFileName, module: slicerWebParams?.module,
            caseRow, attachment, extensions: slicerWebParams?.extensions || [], // for a failed load's "Open with …"
        };

        this.iframeUrl = await this._slicerWebUrl(slicerWebParams);

        this._pushViewerHistory(caseRow.id);

        // If the iframe is already loaded and the bridge is ready, kick off loading
        // immediately — the @load event won't fire again since the URL hasn't changed.
        const iframe = this.renderRoot?.querySelector('.viewer-iframe');
        if (iframe) {
            try {
                const bridge = iframe.contentWindow?.slicerWeb;
                if (bridge?.store?.status === 'ready') {
                    this.loadPendingIntoSlicerWeb(iframe);
                }
            } catch (_) {}
        }
    }

    /**
     * Wait for the same-origin SlicerWeb bridge, then hand it the downloaded file.
     * SlicerWeb may reload its own frame once mid-start, so each frame load restarts this.
     */
    async loadPendingIntoSlicerWeb(frame) {
        const pending = this._slicerWebPending;
        if (!pending) return;
        const run = ++this._slicerWebRun;
        const cancelled = () => run !== this._slicerWebRun || !this.showIframe;
        const readyBridge = () => {
            try {
                const bridge = frame.contentWindow?.slicerWeb;
                return bridge?.store?.status === 'ready' ? bridge : null;
            } catch (_) {
                return null; // cross-origin: cannot reach the bridge
            }
        };

        try {
            const deadline = Date.now() + 5 * 60 * 1000;
            let slicer = readyBridge();
            while (!slicer) {
                if (cancelled()) return;
                if (Date.now() > deadline) throw new Error(t('cases.slicerWebStartFailed'));
                await new Promise((resolve) => setTimeout(resolve, 200));
                slicer = readyBridge();
            }

            // Blank mode: SlicerWeb is ready with no file to load.
            if (pending.blank) {
                if (cancelled()) return;
                await this._selectStartModule(slicer, pending.module);
                this._slicerWebPending = null;
                this.viewerLoading = false;
                this.viewerLoadingDetail = '';
                this._attachSlicerWebSaveHandler(slicer, { blank: true });
                this.attachIframeActivityTracking();
                return;
            }

            // Patch rawCall to queue behind any active JSPI call. Autosave fires sync
            // rawCall on a 1s interval; calling sync Python while JSPI is active crashes
            // Pyodide fatally. Must be applied after bridge is ready, not at iframe load.
            try {
                const rawBridge = slicer.bridge;
                if (rawBridge?.rawCall && !rawBridge._rawCallPatched) {
                    const origRawCall = rawBridge.rawCall.bind(rawBridge);
                    rawBridge.rawCall = function rawCallSafe(methodName, argsJson) {
                        if (rawBridge.suspendableCalls > 0) {
                            return new Promise((resolve) => {
                                const poll = () => {
                                    if (rawBridge.suspendableCalls === 0) {
                                        resolve(origRawCall(methodName, argsJson));
                                    } else {
                                        setTimeout(poll, 50);
                                    }
                                };
                                setTimeout(poll, 50);
                            });
                        }
                        return origRawCall(methodName, argsJson);
                    };
                    rawBridge._rawCallPatched = true;
                }
            } catch (_) {}

            this.viewerLoadingDetail = t('cases.loadingIntoSlicerWeb', { name: pending.fileName });

            // status='ready' fires before session-restore runs; give it a moment to settle.
            await new Promise((r) => setTimeout(r, 1000));
            if (cancelled()) return;

            let blob;
            try {
                blob = await pending.download;
            } catch (err) {
                throw new Error(err?.message || t('errors.slicerLoadFailed'));
            }
            if (cancelled()) return;

            const cw = frame.contentWindow;

            const writtenPaths = await cw.slicerWeb.writeFiles([new File([blob], pending.fileName)]);
            if (cancelled()) return;

            const filePaths = Array.isArray(writtenPaths) ? writtenPaths : [writtenPaths];
            // loadFiles returns [] for MRB (unknown node types) and MCS/MXP (zero confidence
            // in WASM). Use evalPython for these; everything else goes through loadFiles.
            const needsPython = /\.(mrb|mcs|mxp)$/i.test(pending.fileName);
            let loadResult;
            // What Slicer said while loading: its log and stderr (the ITK error behind an
            // unrecognised format only goes there), SlicerWeb's alert() for reader errors (caught
            // by handleViewerIframeLoad), and what the Python path collects itself.
            const loadMessages = [];
            cw._slicerAlertMessage = null;
            const stopListening = ['log', 'stderr'].map((name) => slicer.bridge.events?.on?.(name,
                (entry) => loadMessages.push(typeof entry === 'string' ? entry : entry?.message)));
            try {
                if (needsPython) {
                    const safePath = filePaths[0].replace(/\\/g, '/').replace(/'/g, "\\'");
                    // .mcs/.mxp go to SlicerHeart's MimicsProject reader by name (its confidence is
                    // zero in WASM). Only if that fails (no SlicerHeart) does Slicer pick the reader,
                    // as desktop Slicer would, so a missing extension shows up in its messages.
                    await slicer.bridge.callYielding('evalPython', [[
                        'import slicer, os, vtk',
                        'slicer.mrmlScene.Clear(False)',
                        '_sw_exc = None',
                        '_sw_ok = True',
                        '_sw_msgs = slicer.vtkMRMLMessageCollection()',
                        '_sw_io = slicer.app.coreIOManager()',
                        '_sw_fallback = False',
                        `_sw_path = '${safePath}'`,
                        'try:',
                        '    if os.path.splitext(_sw_path)[1].lower() in (".mrb", ".mrml"):',
                        '        slicer.util.loadScene(_sw_path)',
                        '    elif not _sw_io.loadNodes("MimicsProject", {"fileName": _sw_path}, vtk.vtkCollection(), _sw_msgs):',
                        '        _sw_fallback = True',
                        '        _sw_msgs = slicer.vtkMRMLMessageCollection()',
                        '        _sw_ok = bool(_sw_io.loadFiles([_sw_path], {}, _sw_msgs))',
                        'except Exception as _e:',
                        '    _sw_exc = str(_e)',
                        '_sw_ids = [n.GetID() for i in range(slicer.mrmlScene.GetNumberOfNodes()) for n in [slicer.mrmlScene.GetNthNode(i)] if n] if _sw_ok else []',
                        '_sw_messages = _sw_msgs.GetAllMessagesAsString()',
                    ].join('\n'), 'exec']);
                    const idsRepr = await slicer.bridge.call('evalPython', ['_sw_ids', 'eval']);
                    const excRepr = await slicer.bridge.call('evalPython', ['_sw_exc', 'eval']);
                    if (excRepr !== 'None') {
                        console.warn('[SW-load] warning (non-fatal):', excRepr);
                        loadMessages.push(excRepr);
                    }
                    loadMessages.push(await slicer.bridge.call('evalPython', ['_sw_messages', 'eval']));
                    if (await slicer.bridge.call('evalPython', ['_sw_fallback', 'eval']) === 'True') {
                        console.warn('[SW-load] MimicsProject reader failed or missing; let Slicer pick a reader. Said:', loadMessages.join('\n'));
                    }
                    loadResult = parseNodeIdsRepr(idsRepr);
                } else {
                    await slicer.bridge.callYielding('closeScene', []);
                    if (cancelled()) return;
                    loadResult = await slicer.bridge.callYielding('loadFiles', [filePaths]);
                }
            } catch (loadErr) {
                console.error('[SW-load] load threw:', loadErr);
                throw loadErr;
            } finally {
                stopListening.forEach((stop) => stop?.());
            }
            if (cancelled()) return;

            loadMessages.push(cw._slicerAlertMessage);
            cw._slicerAlertMessage = null;
            if (!Array.isArray(loadResult) || loadResult.length === 0) {
                const said = loadMessages.filter(Boolean).join('\n');
                console.warn('[SW-load] nothing loaded. Slicer said:', said);
                if (isUnrecognisedFormat(said)) throw new UnrecognisedFormatError(said);
                throw new Error(t('errors.slicerLoadFailed'));
            }

            await new Promise((r) => setTimeout(r, 500));
            if (!cancelled()) {
                try {
                    await slicer.bridge.call('resetViews', []);
                } catch (e) {
                    console.warn('[SlicerWeb] resetViews failed:', e);
                    try { await slicer.bridge.call('fitSlicesToBackground', []); } catch (e2) {
                        console.warn('[SlicerWeb] fitSlicesToBackground failed:', e2);
                    }
                }
                await this._selectStartModule(slicer, pending.module);
            }

            this._slicerWebPending = null;
            this.viewerLoading = false;
            this.viewerLoadingDetail = '';
            this._attachSlicerWebSaveHandler(slicer);
            this.attachIframeActivityTracking();
        } catch (err) {
            console.error('[SW] caught error:', err);
            if (cancelled()) return;
            const rawErr = err?.message || String(err || '');
            const errorInfo = err instanceof UnrecognisedFormatError ? this._unrecognisedFormatError(pending)
                : rawErr ? this.viewerLoadError(rawErr)
                : { title: t('errors.slicerLoadFailedTransientTitle'), message: t('errors.openViewerFailed') };
            this._viewerPushedState = false;
            await this._doCloseViewer();
            this._replaceUrlWithCase();
            this.showErrorDialog(errorInfo);
        }
    }

    /** The workflow's start module, shown once the file has loaded (see selectModulePython). Never fails the open. */
    async _selectStartModule(slicer, module) {
        const code = selectModulePython(module);
        if (!code) return;
        try {
            await slicer.bridge.call('evalPython', [code, 'exec']);
        } catch (err) {
            console.warn(`[SlicerWeb] could not open the start module ${module}:`, err);
        }
    }

    viewerLoadError(rawError) {
        return classifySlicerLoadError(rawError);
    }

    /**
     * A file whose format wasn't recognised may need an extension: offer this case's workflows
     * that add one the launch didn't have, as "Open with …" (docs/workflows-design.md › When a
     * file needs an extension).
     */
    _unrecognisedFormatError({ caseRow, attachment, extensions }) {
        const { usable } = this.workflows.openWithFor(caseRow, attachment);
        const offered = workflowsAddingExtensions(usable.caseWorkflows, extensions);
        if (!offered.length) return { title: t('errors.unrecognisedFormatTitle'), message: t('errors.unrecognisedFormatAskAdmin') };
        const offer = {
            fileName: this.attachmentTitle(attachment),
            usable: { caseWorkflows: offered, mine: [] },
            selectedKey: offered[0].key,
            open: (key) => this.workflows.openChoice(caseRow, attachment, key),
            more: () => this.workflows.openMore(caseRow, attachment, offer, offer.fileName),
        };
        return { title: t('errors.unrecognisedFormatTitle'), message: t('errors.unrecognisedFormatTryWorkflows'), offer };
    }

    /**
     * The viewer error dialog. `offer` ({ fileName, usable, selectedKey, open(key), more() }) turns
     * Close into "Open with <first>": a button, or with more than one, a menu of them with the
     * first checked, and "More workflows…" (which replaces this dialog, rather than open on top) past MENU_LIMIT.
     */
    showErrorDialog({ title, message, offer = null }) {
        this.errorDialogTitle = title || '';
        this.errorDialogMessage = message || '';
        this.errorDialogOffer = offer;
        const dialog = this.renderRoot?.querySelector('#viewer-error-dialog');
        if (dialog) {
            queueMicrotask(() => dialog.openDialog?.());
        } else {
            this.errorMessage = [title, message].filter(Boolean).join(': ');
        }
    }

    _attachSlicerWebSaveHandler(slicer, { blank = false } = {}) {
        try {
            const iframe = this.renderRoot?.querySelector('.viewer-iframe');
            if (iframe?.contentWindow) {
                iframe.contentWindow.prompt = () => this._sceneFileName();
            }
        } catch (_) {}

        slicer.saveHandler = async (path) => {
            // Read only: no saving to the case, and no copies either (as for downloads).
            if (!this.canSaveToOpenCase()) {
                this.showViewerNotice(t('files.readOnlyCase'));
                return;
            }
            // SlicerWeb hands over every file it writes, not only scenes. A screenshot, a log or an
            // exported model must not replace the case's file: those are downloaded, as SlicerWeb
            // does by default. Its Save scene writes the name the prompt above answers with.
            if (path !== `/data/save/${this._sceneFileName()}`) {
                slicer.saveFileToDisk(path);
                return;
            }
            if (!this.selectedCaseId || this.isSavingScene) return;
            if (!blank && !this.currentAttachmentId) return;
            const caseId = this.selectedCaseId;
            const attachmentId = this.currentAttachmentId;
            const openId = this._viewerOpenId;
            const target = await this._askSceneSaveTarget({ mode: 'overwrite' });
            if (!target || this.isSavingScene) return; // cancelled, or another save started meanwhile
            this.isSavingScene = true;
            try {
                const [file] = await slicer.readFiles([path]);
                this._startSceneSave(this._slicerWebSave(caseId, file), { caseId, attachmentId, openId, target });
            } catch (err) {
                this.errorMessage = this.userFacingError(err, t('errors.saveSceneFailed'));
            } finally {
                this.isSavingScene = false;
            }
        };
    }

    /**
     * What a SlicerWeb scene save needs answered before it starts: a blank viewer's scene needs a
     * name (`name`, if Save as new already asked for one). What's written is always an .mrb, so a
     * scene made from any other file (a scan, an .mcs) is saved beside it or replaces it, but
     * never under its name. Null if cancelled; `adopt`: the viewer carries on with the new file.
     */
    async _askSceneSaveTarget({ mode, name }) {
        if (this.viewerKind === VIEWER_KINDS.SLICERWEB && !this.currentAttachmentId) {
            const saveName = name || await this.promptSaveAsNewName((this.currentFileName || '').replace(/\.[^.]+$/, ''));
            return saveName ? { saveMode: 'saveAsNew', name: saveName, adopt: true } : null;
        }
        if (mode !== 'overwrite') return { saveMode: mode, name, adopt: false };
        const sceneName = this._sceneFileName();
        const caseRow = this.cases.find((c) => String(c.id) === String(this.selectedCaseId));
        if (!this.canRemoveAttachment(caseRow, this._attachment(this.selectedCaseId, this.currentAttachmentId))) {
            // Someone else's file, which only they or an admin may replace: save a copy instead.
            const copyName = await this.promptSaveAsNewName(sceneName.replace(/\.mrb$/i, ''));
            return copyName ? { saveMode: 'saveAsNew', name: copyName, adopt: true } : null;
        }
        if (sceneName === this.currentFileName) return { saveMode: mode, name: sceneName, adopt: true };
        const saveMode = await this.promptSceneCopy(sceneName);
        return saveMode ? { saveMode, name: sceneName, adopt: true } : null;
    }

    /** The open file's name as a scene: itself if it's an .mrb, else with .mrb for its extension. */
    _sceneFileName() {
        const name = this.currentFileName || 'scene.mrb';
        return /\.mrb$/i.test(name) ? name : `${name.replace(/(\.nii\.gz|\.seg\.nrrd|\.[^.]+)$/i, '')}.mrb`;
    }

    /** Save in the background with `save` (one of the two below), as `_askSceneSaveTarget` decided. */
    _startSceneSave(save, { caseId, attachmentId, openId, target }) {
        if (this.showIframe) this.showViewerNotice(t('files.savingToCase', { name: target.name }), { sticky: true });
        return this._runBackgroundSave(save, {
            caseId, attachmentId: attachmentId || null, saveMode: target.saveMode, name: target.name,
            adoptOpenId: target.adopt ? openId : null, viewer: { kind: this.viewerKind, openId },
        });
    }

    /** How a SlicerWeb scene is saved: uploading the file the frame wrote. */
    _slicerWebSave(caseId, file) {
        return (replacedId, options) => savePayloadSlicerWebScene(caseId, replacedId, file, options);
    }

    /**
     * How a Full Slicer scene is saved: the server has the seat write it. With `adopt` the seat
     * carries on with the new file, as the viewer does.
     */
    _fullSlicerSave(caseId, seatId, adopt) {
        return (replacedId, { saveMode, name, signal }) => saveFullSlicerScene(caseId, replacedId, { seatId, saveMode, name, adopt, signal });
    }

    async _writeSlicerWebScene() {
        const iframe = this.renderRoot?.querySelector('.viewer-iframe');
        const slicer = iframe?.contentWindow?.slicerWeb;
        if (!slicer) throw new Error(t('errors.saveSceneFailed'));
        const savePath = '/data/save/scene.mrb';
        if (typeof slicer.bridge.callYielding !== 'function') {
            console.warn('[SlicerWeb] callYielding not available; save may be incomplete');
        }
        await (slicer.bridge.callYielding ?? slicer.bridge.call).call(slicer.bridge, 'saveScene', [savePath]);
        const [file] = await slicer.readFiles([savePath]);
        if (!file || file.size < 1024) {
            throw new Error(`saveScene produced an unexpectedly small file (${file?.size ?? 0} bytes) — the scene may not have been written yet`);
        }
        return file;
    }

    /**
     * Save a scene with `save(replacedId, { saveMode, name, openWith, signal })`, which answers
     * { attachment, replaced }. An overwrite adds a new attachment and deletes the old one, so the
     * file's id changes: the viewer that asked (`adoptOpenId`) moves on to the new id if it's still
     * open on that file, and a later overwrite of the same old id replaces what this one made.
     */
    _runBackgroundSave(save, { caseId, attachmentId, saveMode, name, adoptOpenId = null, viewer = null, _attempt = 1 } = {}) {
        const earlier = saveMode === 'overwrite' ? this._overwrites.get(attachmentId) : null;
        earlier?.abortCtrl.abort();
        const abortCtrl = new AbortController();
        this._backgroundSave = { save, caseId, attachmentId, saveMode, name, adoptOpenId, viewer, error: null, abortCtrl };
        this.hasUnsavedChanges = false;
        // A later save (another file, or Save as new) may start before this one ends: only the
        // latest one owns the error and retry state.
        const isLatest = () => this._backgroundSave?.abortCtrl === abortCtrl;
        let replacedId = attachmentId;
        const settled = Promise.resolve(earlier?.settled)
            .then((savedId) => {
                abortCtrl.signal.throwIfAborted();
                replacedId = savedId || attachmentId;
                const openWith = this._attachment(caseId, replacedId)?.openWith || undefined;
                return save(replacedId, { saveMode, name, openWith, signal: abortCtrl.signal });
            })
            .then((result) => {
                // Too late to abort: the file was replaced all the same, so note its new id.
                if (isLatest()) this._backgroundSave = null;
                if (result?.attachment) {
                    const normalized = this.normalizePayloadAttachment(result.attachment);
                    this.cases = this.cases.map((c) => {
                        if (c.id !== caseId) return c;
                        if (!Array.isArray(c.attachments)) return c;
                        const attachments = result.replaced
                            ? c.attachments.map((a) => a.id === replacedId ? normalized : a)
                            : [...c.attachments, normalized];
                        return { ...c, attachments };
                    });
                    if (adoptOpenId === this._viewerOpenId
                        && [attachmentId, replacedId].includes(this.currentAttachmentId || null)) {
                        this.currentAttachmentId = normalized.id;
                        this.currentFileName = normalized.filenameDownload || normalized.name || name;
                    }
                }
                if (saveMode === 'overwrite' && !result.replaced && String(this.selectedCaseId) === String(caseId)) {
                    this.errorMessage = t('files.oldVersionKept', { name }); // on the case page, once the viewer closes
                }
                if (abortCtrl.signal.aborted) return result?.attachment?.id;
                const msg = saveMode === 'saveAsNew' ? t('files.savedAsNew')
                    : result.replaced ? t('files.saved') : t('files.savedOldKept');
                // Over the viewer it was saved from; a toast once that has closed.
                if (this._showingViewer(viewer)) {
                    this.showViewerNotice(msg);
                } else {
                    this.showToast(msg);
                }
                return result?.attachment?.id;
            });
        if (saveMode === 'overwrite') {
            this._overwrites.set(attachmentId, { abortCtrl, settled: settled.catch(() => replacedId) });
        }
        settled.catch(async (err) => {
            if (err?.name === 'AbortError') return;
            if (_attempt < 2 && isLatest()) {
                await new Promise((resolve) => { setTimeout(resolve, 2000); });
                if (abortCtrl.signal.aborted) return; // a newer save of the same file replaced it
                if (isLatest()) {
                    this._runBackgroundSave(save, { caseId, attachmentId, saveMode, name, adoptOpenId, viewer, _attempt: _attempt + 1 });
                    return;
                }
            }
            // Not retried once a later save has started (it would take over that one's state),
            // but always reported.
            const error = this.userFacingError(err, t('errors.saveSceneFailed'));
            // Make the failure hard to miss: the scene counts as unsaved again (Save is
            // enabled) and, if the viewer was closed meanwhile or a later save owns the error
            // line, a toast says so.
            this.hasUnsavedChanges = true;
            const latest = isLatest();
            if (latest) {
                // With the viewer closed, the toast below is the whole report: nothing
                // lingers for the next viewer's header.
                this._backgroundSave = this.showIframe ? { ...this._backgroundSave, error } : null;
            }
            if (this._showingViewer(viewer)) {
                this.showViewerNotice(error, { error: true });
            } else if (!this.showIframe || !latest) {
                this.showToast(error);
            }
        });
        return settled; // for a caller that waits on it (failures are reported here all the same)
    }

    _retryBackgroundSave() {
        if (!this._backgroundSave) return;
        const { save, caseId, attachmentId, saveMode, name, adoptOpenId, viewer } = this._backgroundSave;
        if (this._showingViewer(viewer)) this.showViewerNotice(t('files.savingToCase', { name }), { sticky: true });
        this._runBackgroundSave(save, { caseId, attachmentId, saveMode, name, adoptOpenId, viewer });
    }

    /** The viewer a save came from (its `viewer`) is still the one open. */
    _showingViewer(viewer) {
        return this.showIframe && viewer?.openId === this._viewerOpenId;
    }

    async saveCurrentScene(mode = 'overwrite', name) {
        if (!this.selectedCaseId) return false;
        const isBlankSlicerWeb = this.viewerKind === VIEWER_KINDS.SLICERWEB && !this.currentAttachmentId;
        if (!this.currentAttachmentId && !isBlankSlicerWeb) return false;
        if (this.isSavingScene) return false;

        const isFullSlicer = this.viewerKind === VIEWER_KINDS.SLICER_GUI;
        if (isFullSlicer && (!this._viewerSeatId || this._fullSlicerSaveRunning())) return false;

        const caseId = this.selectedCaseId;
        const attachmentId = this.currentAttachmentId;
        const openId = this._viewerOpenId;
        const seatId = this._viewerSeatId;
        // Ask first, so the scene is written only once answered.
        const target = await this._askSceneSaveTarget({ mode, name });
        if (!target || this.isSavingScene) return false; // cancelled, or another save started meanwhile
        if (isFullSlicer) {
            if (openId !== this._viewerOpenId) return false; // the viewer closed or moved on meanwhile
            this._startSceneSave(this._fullSlicerSave(caseId, seatId, target.adopt), { caseId, attachmentId, openId, target });
            return true;
        }

        this.isSavingScene = true;
        try {
            const file = await this._writeSlicerWebScene();
            this._startSceneSave(this._slicerWebSave(caseId, file), { caseId, attachmentId, openId, target });
            return true;
        } catch (err) {
            this.errorMessage = this.userFacingError(err, t('errors.saveSceneFailed'));
            return false;
        } finally {
            this.isSavingScene = false;
        }
    }

    /**
     * A Full Slicer save of the open viewer is under way: the server takes one at a time per seat,
     * and the whole save happens there, so the header shows it until it ends.
     */
    _fullSlicerSaveRunning() {
        const running = this._backgroundSave;
        return Boolean(running && !running.error
            && running.viewer?.kind === VIEWER_KINDS.SLICER_GUI && running.viewer.openId === this._viewerOpenId);
    }

    async saveCurrentSceneAsNew() {
        const defaultName = this.currentFileName
            ? this.currentFileName.replace(/\.[^.]+$/, '')
            : '';
        const name = await this.promptSaveAsNewName(defaultName);
        if (name === null) return;
        return this.saveCurrentScene('saveAsNew', name);
    }

    /** A save question is open (name, or keep/replace): a second one would leave the first unanswered. */
    _saveQuestionOpen() {
        return Boolean(this._saveAsNewResolver || this._sceneCopyResolver);
    }

    promptSaveAsNewName(defaultName = '') {
        if (this._saveQuestionOpen()) return Promise.resolve(null); // e.g. Ctrl+S while it's open
        this._saveAsNewName = defaultName;
        const dialog = this.renderRoot?.querySelector('#save-as-new-dialog');
        dialog?.openDialog();
        requestAnimationFrame(() => {
            const input = dialog?.querySelector('#save-as-new-name');
            if (input) { input.focus(); input.select(); }
        });
        return new Promise((resolve) => {
            this._saveAsNewResolver = resolve;
        });
    }

    finishSaveAsNew(confirmed) {
        let name = confirmed ? (this._saveAsNewName || '').trim() : null;
        if (name && !/\.mrb$/i.test(name)) name = `${name}.mrb`; // always a scene, whatever was typed
        this.renderRoot?.querySelector('#save-as-new-dialog')?.closeDialog();
        const resolver = this._saveAsNewResolver;
        this._saveAsNewResolver = null;
        if (resolver) resolver(name);
    }

    /** Keep the original beside the scene ('saveAsNew'), or replace it ('overwrite')? Null if cancelled. */
    promptSceneCopy(sceneName) {
        if (this._saveQuestionOpen()) return Promise.resolve(null);
        this._sceneCopyName = sceneName;
        this.renderRoot?.querySelector('#scene-copy-dialog')?.openDialog();
        return new Promise((resolve) => {
            this._sceneCopyResolver = resolve;
        });
    }

    finishSceneCopy(choice) {
        this.renderRoot?.querySelector('#scene-copy-dialog')?.closeDialog();
        const resolver = this._sceneCopyResolver;
        this._sceneCopyResolver = null;
        if (resolver) resolver(choice ?? null);
    }

    /**
     * Input in the open Full Slicer viewer (slicer-gui-loader.js): its scene may have changed, so
     * Save is offered, as for SlicerWeb (attachIframeActivityTracking).
     */
    _handleViewerMessage(event) {
        const type = event.data?.type;
        if (event.origin !== window.location.origin || !['slicer-viewer-input', 'slicer-viewer-save'].includes(type)) return;
        if (this.viewerKind !== VIEWER_KINDS.SLICER_GUI || !this.showIframe) return;
        if (event.source !== this.renderRoot?.querySelector('.viewer-iframe')?.contentWindow) return;
        if (type === 'slicer-viewer-save') {
            this._saveFromShortcut();
            return;
        }
        this.hasUnsavedChanges = true;
        // The seat reports whether its scene changed about once a second.
        clearTimeout(this._seatStateTimer);
        this._seatStateTimer = setTimeout(() => this._readFullSlicerUnsaved(), 1500);
    }

    /**
     * Ctrl/Cmd+S with a viewer open, wherever the keyboard is (the page, or the viewer's frame
     * around Slicer's screen): the header's Save. In Slicer's screen the key goes to Slicer,
     * whose Save Data asks for the same (_answerSlicerSaves).
     */
    _saveFromShortcut() {
        if (this.viewerLoading) return;
        if (!this.canSaveToOpenCase()) {
            this.showViewerNotice(t('files.readOnlyCase'));
            return;
        }
        if (this.isSavingScene || this._fullSlicerSaveRunning()) {
            this.showViewerNotice(t('files.saveAlreadyRunning'));
            return;
        }
        this.saveCurrentScene('overwrite');
    }

    attachIframeActivityTracking() {
        if (this.iframeActivityCleanup) {
            this.iframeActivityCleanup();
            this.iframeActivityCleanup = null;
        }
        try {
            const iframe = this.renderRoot?.querySelector('.viewer-iframe');
            const iframeDoc = iframe?.contentWindow?.document;
            if (!iframeDoc) return;
            const markDirty = () => {
                this.hasUnsavedChanges = true;
                markViewerActivity();
            };
            const domEvents = ['pointerdown', 'input', 'change', 'wheel'];
            domEvents.forEach((ev) => iframeDoc.addEventListener(ev, markDirty, true));
            this.iframeActivityCleanup = () => {
                domEvents.forEach((ev) => iframeDoc.removeEventListener(ev, markDirty, true));
            };
        } catch (_) {}
    }

    async handleOpenBlankSlicerWeb(caseRow, slicerWebParams) {
        if (this.viewerLoading || this.openingAttachmentId) return;

        this._viewerOpenId += 1;
        this._focusBeforeViewer = deepActiveElement();
        this.errorMessage = '';
        this.currentFileName = '';
        this.currentAttachmentId = '';
        this.viewerKind = VIEWER_KINDS.SLICERWEB;
        this.viewerSimplified = false;
        this.viewerLoading = true;
        this.showIframe = true;
        this.selectedCaseId = caseRow.id;

        this.viewerLoadingDetail = t('cases.openingSlicerWeb');
        this._slicerWebRun += 1;
        this._slicerWebPending = { blank: true, module: slicerWebParams?.module };

        this.iframeUrl = await this._slicerWebUrl(slicerWebParams);

        this._pushViewerHistory(caseRow.id);
    }

    handleViewerIframeLoad(event) {
        if (this.viewerKind === VIEWER_KINDS.SLICERWEB) {
            try {
                const cw = event?.target?.contentWindow;
                if (cw) {
                    cw.confirm = () => false;
                    cw._slicerAlertMessage = null;
                    cw.alert = (msg) => { cw._slicerAlertMessage = String(msg ?? ''); };
                }
            } catch (_) {}
            this.loadPendingIntoSlicerWeb(event?.target);
            return;
        }
        this.viewerLoading = false;
        this.viewerLoadingDetail = '';
        markViewerActivity();
    }

    /** The New Case form, in `slot` (the case list's content, or the subject page's form). */
    renderNewCaseForm(slot) {
        return html`
            <form slot=${slot} class="form-panel" @submit=${(e) => this.handleNewCaseSubmit(e)} novalidate>
                <h3>${t('cases.newCase')}</h3>

                <div class="form-group">
                    <label class="form-label" for="new-case-title">${t('cases.createTitle')}</label>
                    <input
                        id="new-case-title"
                        class="form-input"
                        type="text"
                        placeholder=${t('cases.titlePlaceholder')}
                        .value=${this.newCaseTitle}
                        @input=${(e) => { this.newCaseTitle = e.target.value; }}
                        ?disabled=${this.creatingCase}
                        autocomplete="off"
                        required
                    />
                </div>

                <div class="form-group">
                    <label class="form-label" for="new-case-desc">${t('cases.description')}</label>
                    <textarea
                        id="new-case-desc"
                        class="form-textarea"
                        placeholder=${t('cases.descriptionPlaceholder')}
                        .value=${this.newCaseDescription}
                        @input=${(e) => { this.newCaseDescription = e.target.value; }}
                        ?disabled=${this.creatingCase}
                    ></textarea>
                </div>

                <div class="form-group">
                    <subject-picker
                        .noneLabel=${t('subjects.noneNewCase')}
                        .initialChoice=${this.newCaseInitialChoice}
                        ?disabled=${this.creatingCase}
                        @choice-change=${(e) => { this.newCaseSubject = e.detail; }}
                    ></subject-picker>
                </div>

                ${this.newCaseError ? html`
                    <div class="form-error-msg">${this.newCaseError}</div>
                ` : ''}

                <div class="form-actions is-sticky">
                    <button
                        class="primary-button"
                        type="submit"
                        ?disabled=${this.creatingCase || this.newCaseSubject?.ready === false}
                    >
                        ${this.creatingCase ? t('cases.creating') : t('cases.create')}
                    </button>
                </div>
            </form>
        `;
    }

    /** The bar over a list filtered to one subject: its code, a reminder, and Show all cases. */
    renderSubjectFilterBar() {
        const filter = this.subjectFilter || { code: '', loading: true, error: '' };
        return html`
            <div slot="content" class="subject-filter">
                <span id="subject-filter-label" tabindex="-1">${t('subjects.filterShowing')}
                    ${filter.code ? html`<badge-pill>${filter.code}</badge-pill>` : ''}</span>
                <button class="quiet-button" type="button" @click=${() => this.clearSubjectFilter()}>${t('subjects.filterClear')}</button>
                ${filter.mergedFrom ? html`<p class="subject-filter-note">${t('subjects.filterMergedFrom', { code: filter.mergedFrom })}</p>` : ''}
                ${filter.total > filter.shown ? html`<p class="subject-filter-note">${t('subjects.filterCapped', { n: filter.shown, total: filter.total })}</p>` : ''}
                <p class="subject-filter-note">${t('subjects.filterNote')}</p>
            </div>
            ${filter.error ? html`<page-content-message slot="content" variant="error" .message=${filter.error}></page-content-message>` : ''}
        `;
    }

    /** "New case" while the list is filtered to a subject starts the case with it. */
    newCaseSubjectFromFilter(listed) {
        const filter = this.subjectFilter;
        return this.subjectFilterId && filter?.code ? { id: filter.id, code: filter.code, caseCount: Math.max(filter.total || 0, listed.length) } : null;
    }

    renderLanding() {
        const listed = this.listedCases();
        const filteredCases = this.sortCases(this.filterCases(listed));
        const filterLoading = !!this.subjectFilterId && this.subjectFilter?.loading !== false;
        // By subject and grouping are offered once any case has a subject, and not within one subject.
        const subjectChoices = !this.subjectFilterId && this.cases.some((row) => row.subject?.code);
        return html`
            <page-layout-template
                ?inert=${this.showIframe}
                .username=${this.username}
                .avatarUrl=${this.avatarUrl}
                .isOrgAdmin=${this.isOrgAdmin || false}
                .isRegistrationReviewer=${this.isRegistrationReviewer || false}
                selectedMenuKey="cases"
                homeLabel="Home"
                @menu-selection-change=${this.handleMenuSelectionChange}
            >
                <div slot="content" class="page-header-row">
                    <h1 class="page-heading" tabindex="-1">${t('cases.title')}</h1>
                    <div class="page-header-actions">
                        ${this.cases.length > 0 && !this.showNewCaseForm ? html`
                            <list-filter-tools
                                .searchQuery=${this.caseSearchQuery}
                                .sortOrder=${this.caseSortOrder}
                                .sortOptions=${subjectChoices ? CASE_SORT_OPTIONS : LIST_SORT_OPTIONS}
                                searchLabel=${t('cases.searchAria')}
                                sortLabel=${t('cases.sortAria')}
                                searchPlaceholder=${t('cases.filterPlaceholder')}
                                .groupLabel=${subjectChoices ? t('subjects.groupBy') : ''}
                                .grouped=${this.caseListGrouped}
                                @search-change=${(e) => this.handleCaseSearchChange(e)}
                                @sort-change=${(e) => this.handleCaseSortChange(e)}
                                @group-change=${(e) => this.handleCaseListGroupedChange(e)}
                            ></list-filter-tools>
                        ` : ''}
                        <button
                            class=${this.showNewCaseForm ? 'primary-button is-cancel' : 'primary-button'}
                            type="button"
                            ?disabled=${this.loading || this.creatingCase}
                            @click=${() => this.showNewCaseForm ? this.handleCancelNewCase() : this.openNewCaseForm({ subject: this.newCaseSubjectFromFilter(listed) })}
                        >
                            ${this.showNewCaseForm ? t('common.cancel') : t('cases.newCase')}
                        </button>
                    </div>
                </div>

                ${this.subjectFilterId ? this.renderSubjectFilterBar() : ''}

                ${this.loading || filterLoading ? html`
                    <div slot="content" class="status-note">${t('cases.loading')}</div>
                ` : ''}

                ${this.errorMessage ? html`
                    <page-content-message
                        slot="content"
                        variant="error"
                        .message=${this.errorMessage}
                    ></page-content-message>
                ` : ''}

                ${this.showNewCaseForm ? this.renderNewCaseForm('content') : ''}

                ${!this.loading && !filterLoading && !this.errorMessage && !this.subjectFilter?.error && listed.length === 0 && !this.showNewCaseForm ? html`
                    <page-content-message
                        slot="content"
                        variant="empty"
                        message=${this.subjectFilterId ? t('subjects.filterEmpty') : t('cases.empty')}
                    ></page-content-message>
                ` : ''}

                ${!this.loading && listed.length > 0 && filteredCases.length === 0 && !this.showNewCaseForm ? html`
                    <p slot="content" class="empty-filter">No cases match “${this.caseSearchQuery.trim()}”.</p>
                ` : ''}

                ${!this.loading && filteredCases.length > 0 ? this.renderCaseCards(filteredCases) : ''}

            </page-layout-template>
        `;
    }

    /**
     * The case list's cards: one grid, or a grid per subject (Group by subject, when any case has
     * one). Filtered to one subject, neither groups nor codes: they'd all be the same.
     */
    renderCaseCards(rows) {
        if (this.subjectFilterId) return html`<div slot="content" class="card-grid">${rows.map((row) => this.renderCaseCard(row))}</div>`;
        const grouped = this.caseListGrouped && rows.some((row) => row.subject?.code);
        if (!grouped) {
            return html`<div slot="content" class="card-grid">${rows.map((row) => this.renderCaseCard(row, { showSubject: true }))}</div>`;
        }
        return groupCasesBySubject(rows).map(({ subject, cases }) => html`
            <section slot="content" class="subject-group" aria-label=${subject ? subject.code : t('subjects.none')}>
                <h2 class="subject-group-heading">
                    ${subject ? html`
                        <button class="subject-group-link" type="button" aria-label=${t('subjects.showCasesAria', { code: subject.code })}
                            @click=${() => this.filterBySubject(subject)}>${subject.code}</button>
                    ` : html`<span>${t('subjects.none')}</span>`}
                    <span class="subject-group-count">${cases.length === 1 ? t('subjects.oneCase') : t('subjects.nCases', { n: cases.length })}</span>
                </h2>
                <div class="card-grid">${cases.map((row) => this.renderCaseCard(row))}</div>
            </section>
        `);
    }

    /** A case's card in the list; `showSubject`: its subject code too (the ungrouped list). */
    renderCaseCard(row, { showSubject = false } = {}) {
        const isArchived = row.status === 'archived';
        const modifiedLabel = this.caseLastModifiedLabel(row);
        const newCommentCount = this.countNewCaseComments(row);
        const subjectCode = showSubject ? row.subject?.code : '';
        return html`
            <button
                class=${isArchived ? 'card is-archived' : 'card'}
                type="button"
                @click=${() => this.openCase(row.id, { subjectId: this.subjectFilterId })}
            >
                <div class="card-title-row">
                    <span class="card-title">${row.title || t('cases.untitled')}</span>
                    ${newCommentCount > 0 ? html`
                        <span
                            class="card-badge"
                            title=${newCommentCount === 1
                                ? t('cases.oneNewComment')
                                : t('cases.nNewComments', { n: newCommentCount })}
                        >${newCommentCount === 1 ? t('cases.badgeNew') : t('cases.badgeNNew', { n: newCommentCount })}</span>
                    ` : ''}
                </div>
                ${row.description ? html`
                    <p class="card-desc">${row.description}</p>
                ` : ''}
                ${modifiedLabel || subjectCode ? html`
                    <div class="card-meta-row">
                        ${subjectCode ? html`<span class="card-meta-item">${t('subjects.label')} ${subjectCode}</span>` : ''}
                        ${modifiedLabel ? html`<span class="card-meta-item">${modifiedLabel}</span>` : ''}
                    </div>
                ` : ''}
                ${isArchived ? html`
                    <span class="status-chip">${t('cases.archived')}</span>
                ` : ''}
            </button>
        `;
    }

    renderCaseDetail(caseRow) {
        const allAttachments = Array.isArray(caseRow.attachments) ? caseRow.attachments : [];
        const attachments = this.sortAttachments(this.filterAttachments(allAttachments));
        const searchActive = !!this.attachmentSearchQuery.trim();
        const comments = Array.isArray(caseRow.comments) ? caseRow.comments : [];
        const canEdit = this.canEditCaseContent(caseRow);
        const canManage = this.canManageCollaborators(caseRow);
        const canComment = this.canCommentOnCase(caseRow);
        const peopleCount = this.casePeopleCount(caseRow);
        const pendingInvites = Number(this.pendingInviteCount) || 0;
        const peopleLabel = peopleCount
            ? t('cases.people', { n: peopleCount })
            : t('cases.peopleLabel');
        return this.renderCaseShell(html`
                <div slot="content" class="case-detail">
                    <div class="detail-toolbar">
                        <button class="back-link" type="button" @click=${() => this.backToCaseList()}>
                            ${t('cases.backToList')}
                        </button>
                        <div class="detail-toolbar-actions">
                            <button
                                class="quiet-button wide-only"
                                type="button"
                                ?disabled=${this.savingCollaborators}
                                @click=${() => this.openPeopleDialog(caseRow)}
                            >
                                ${peopleLabel}${pendingInvites
                                    ? html` <span class="people-pending-badge" title=${t('people.pendingInvites')}>${pendingInvites}</span>`
                                    : ''}
                            </button>
                            <overflow-menu
                                class="wide-only"
                                label=${t('cases.moreActions')}
                                .items=${this.caseActions(caseRow, { canEdit, canManage })}
                                @menu-select=${(e) => this.onCaseAction(caseRow, e.detail.key)}
                            ></overflow-menu>
                            <!-- Phones: Share moves into ⋯ (its pending-invite count shows on the ⋯ button). -->
                            <overflow-menu
                                class="narrow-only"
                                label=${t('cases.moreActions')}
                                .items=${[
                                    { key: 'people', label: peopleLabel, badge: pendingInvites, disabled: this.savingCollaborators },
                                    ...this.caseActions(caseRow, { canEdit, canManage }),
                                ]}
                                @menu-select=${(e) => this.onCaseAction(caseRow, e.detail.key)}
                            ></overflow-menu>
                        </div>
                    </div>

                    ${this.editingCase ? html`
                        <form class="form-panel" @submit=${(e) => { e.preventDefault(); this.saveEditCase(caseRow); }} novalidate>
                            <div class="form-group">
                                <label class="form-label" for="edit-case-title">${t('cases.createTitle').replace(' *', '')}</label>
                                <input
                                    id="edit-case-title"
                                    class="form-input"
                                    type="text"
                                    .value=${this.editCaseTitle}
                                    @input=${(e) => { this.editCaseTitle = e.target.value; }}
                                    ?disabled=${this.savingCaseEdit}
                                    autocomplete="off"
                                    required
                                />
                            </div>
                            <div class="form-group">
                                <label class="form-label" for="edit-case-desc">${t('cases.description')}</label>
                                <textarea
                                    id="edit-case-desc"
                                    class="form-textarea"
                                    .value=${this.editCaseDesc}
                                    @input=${(e) => { this.editCaseDesc = e.target.value; }}
                                    ?disabled=${this.savingCaseEdit}
                                ></textarea>
                            </div>
                            ${this.caseEditError ? html`<div class="form-error-msg">${this.caseEditError}</div>` : ''}
                            <div class="form-actions is-sticky">
                                ${canManage && caseRow.status !== 'archived' ? html`
                                    <button
                                        class="quiet-button form-actions-spacer"
                                        type="button"
                                        ?disabled=${this.savingCaseEdit || this.archivingCase}
                                        @click=${() => this.handleArchiveCase(caseRow)}
                                    >${this.archivingCase ? t('cases.archiving') : t('cases.archive')}</button>
                                ` : html`<span class="form-actions-spacer"></span>`}
                                <button class="secondary-button" type="button" ?disabled=${this.savingCaseEdit} @click=${() => this.cancelEditCase()}>${t('common.cancel')}</button>
                                <button class="primary-button" type="submit" ?disabled=${this.savingCaseEdit}>
                                    ${this.savingCaseEdit ? t('common.saving') : t('common.save')}
                                </button>
                            </div>
                        </form>
                    ` : html`
                        <div class="detail-header">
                            <div class="detail-title-row">
                                <h2 class="detail-title">${caseRow.title || t('cases.untitledCase')}</h2>
                                ${caseRow.status && caseRow.status !== 'active' ? html`
                                    <span class="status-chip">${caseRow.status}</span>
                                ` : ''}
                            </div>
                            ${caseRow.description ? html`
                                <p class="detail-desc">${caseRow.description}</p>
                            ` : ''}
                            <case-subject
                                .caseId=${String(caseRow.id)}
                                .subject=${caseRow.subject?.code ? caseRow.subject : null}
                                .canChange=${caseRow.canChangeSubject === true}
                                @subject-changed=${(e) => this.handleSubjectChanged(e.detail)}
                                @subject-open=${(e) => this.filterBySubject(e.detail.subject)}
                            ></case-subject>
                        </div>
                    `}

                    ${this.errorMessage ? html`
                        <page-content-message
                            variant="error"
                            .message=${this.errorMessage}
                        ></page-content-message>
                    ` : ''}


                    <div class="case-detail-grid">
                        <div class="list-panel ${this.attachmentsCollapsed ? 'is-collapsed' : ''}">
                            <div class="panel-header">
                                <div class="panel-header-start">
                                    <h3 class="panel-title">${collapsibleTitle({
                                        label: t('cases.attachments'),
                                        collapsed: this.attachmentsCollapsed,
                                        controls: 'case-attachments-body',
                                        onToggle: () => { this.attachmentsCollapsed = !this.attachmentsCollapsed; },
                                    })}</h3>
                                    <span
                                        class="panel-count"
                                        title=${searchActive
                                            ? `${attachments.length} of ${allAttachments.length} shown`
                                            : `${allAttachments.length} attachments`}
                                    >${searchActive
                                        ? `${attachments.length}/${allAttachments.length}`
                                        : allAttachments.length}</span>
                                </div>
                                ${allAttachments.length > 0 ? html`
                                    <list-filter-tools
                                        .searchQuery=${this.attachmentSearchQuery}
                                        .sortOrder=${this.attachmentSortOrder}
                                        .sortOptions=${LIST_SORT_OPTIONS}
                                        searchLabel=${t('cases.searchAttachments')}
                                        sortLabel=${t('cases.sortAttachments')}
                                        searchPlaceholder=${t('listFilter.filterPlaceholder')}
                                        @search-change=${(e) => this.handleAttachmentSearchChange(e)}
                                        @sort-change=${(e) => this.handleAttachmentSortChange(e)}
                                    ></list-filter-tools>
                                ` : ''}
                            </div>
                            <div
                                id="case-attachments-body"
                                class="list-panel-body collapse-body ${this.attachmentDragOver ? 'drag-over' : ''}"
                                @dragenter=${(e) => this.handleAttachmentDragEnter(e, caseRow)}
                                @dragover=${(e) => this.handleAttachmentDragOver(e, caseRow)}
                                @dragleave=${(e) => this.handleAttachmentDragLeave(e)}
                                @drop=${(e) => this.handleAttachmentDrop(e, caseRow)}
                            >
                                ${this.attachmentDragOver ? html`
                                    <div class="drop-hint">${t('cases.dropToAttach')}</div>
                                ` : ''}
                                <div class="visually-hidden" role="status" aria-live="polite" aria-atomic="true">${this.downloadStatusText}</div>
                                ${allAttachments.length === 0 ? html`
                                    <div class="empty-note">${t('cases.noFiles')}</div>
                                ` : attachments.length === 0 ? html`
                                    <div class="empty-note">No attachments match “${this.attachmentSearchQuery.trim()}”.</div>
                                ` : html`
                                    <div class="list-panel-items">
                                        ${attachments.map((attachment) => {
                                            const openWith = this.workflows.openWithFor(caseRow, attachment);
                                            return html`
                                            <file-list-row
                                                .fileName=${this.attachmentTitle(attachment)}
                                                .metaLine=${this.attachmentMetaLine(attachment)}
                                                .nameButtonDisabled=${!this.attachmentCanActivate(attachment)
                                                    || !!this.openingAttachmentId
                                                    || this.viewerLoading}
                                                .nameButtonTitle=${this.attachmentOpenTitle(attachment, openWith)}
                                                @name-click=${() => this.openWith(caseRow, attachment, openWith)}
                                                @menu-select=${(e) => this.onAttachmentAction(caseRow, attachment, e.detail.key)}
                                            >
                                                ${attachment?.canOpenInSlicer ? html`
                                                    <span slot="actions" class="open-with-split wide-only">
                                                        <button
                                                            class="open-with-icon"
                                                            type="button"
                                                            title=${openWith.name}
                                                            aria-label=${t('cases.openFileWith', { file: this.attachmentTitle(attachment), name: openWith.name })}
                                                            ?disabled=${!!this.openingAttachmentId || this.viewerLoading}
                                                            @click=${() => this.openWith(caseRow, attachment, openWith)}
                                                        >${iconTile(openWith.icon.name, openWith.icon.src)}</button>
                                                        ${this.workflows.renderMenu(caseRow, attachment, openWith)}
                                                    </span>
                                                ` : ''}
                                                ${canEdit ? html`
                                                    <button
                                                        slot="actions"
                                                        class="file-icon-button wide-only"
                                                        type="button"
                                                        title=${t('cases.downloadFileNamed', { name: this.attachmentTitle(attachment) })}
                                                        aria-label=${t('cases.downloadFileNamed', { name: this.attachmentTitle(attachment) })}
                                                        aria-busy=${this.downloadingAttachmentIds.has(attachment.id) ? 'true' : 'false'}
                                                        aria-disabled=${this.downloadingAttachmentIds.has(attachment.id) ? 'true' : 'false'}
                                                        @click=${() => this.handleDownloadAttachment(caseRow, attachment)}
                                                    >
                                                        ${this.downloadingAttachmentIds.has(attachment.id) ? html`
                                                            <span class="download-spinner" aria-hidden="true"></span>
                                                        ` : ICON_DOWNLOAD}
                                                    </button>
                                                ` : ''}
                                                ${this.canRemoveAttachment(caseRow, attachment) ? html`
                                                    <button
                                                        slot="actions"
                                                        class="file-icon-button wide-only"
                                                        type="button"
                                                        title=${t('cases.removeFileNamed', { name: this.attachmentTitle(attachment) })}
                                                        aria-label=${t('cases.removeFileNamed', { name: this.attachmentTitle(attachment) })}
                                                        ?disabled=${!!this.deletingAttachmentId}
                                                        @click=${() => this.handleDeleteAttachment(caseRow, attachment)}
                                                    >
                                                        ${ICON_TRASH}
                                                    </button>
                                                ` : ''}
                                                ${this.renderNarrowAttachmentMenu(caseRow, attachment, openWith, canEdit)}
                                            </file-list-row>
                                        `;
                                        })}
                                    </div>
                                `}

                                <input
                                    id="attach-file-input"
                                    type="file"
                                    hidden
                                    @change=${(e) => this.handleFileSelected(e, caseRow)}
                                />

                                ${canEdit ? html`
                                    <div class="upload-action-row">
                                        ${this.uploadingFile ? html`
                                            <div class="upload-progress">
                                                <span class="upload-status">
                                                    ${this.uploadStatusText}
                                                    ${Math.round(this.uploadProgress * 100)}%
                                                </span>
                                                <progress
                                                    max="1"
                                                    .value=${this.uploadProgress}
                                                    aria-label=${this.uploadStatusText}
                                                ></progress>
                                            </div>
                                        ` : this.uploadStatusText ? html`
                                            <span class="upload-status">${this.uploadStatusText}</span>
                                        ` : this.uploadError ? html`
                                            <span class="upload-error">${this.uploadError}</span>
                                        ` : html`<span></span>`}
                                        <div class="upload-action-buttons">
                                            <button
                                                class="secondary-button"
                                                type="button"
                                                ?disabled=${!!this.openingAttachmentId}
                                                @click=${() => this.triggerFileUpload()}
                                            >
                                                ${t('cases.addFile')}
                                            </button>
                                            ${this.workflows.renderBlankViewerButton(caseRow)}
                                        </div>
                                    </div>
                                ` : ''}
                            </div>
                        </div>

                        <comments-panel
                            .comments=${comments}
                            .collaborators=${[
                                ...(caseRow._ownerInfo?.id ? [caseRow._ownerInfo] : []),
                                ...(caseRow.keycloakCollaborators || []),
                            ]
                                .filter((c, i, all) => c.id && c.type !== 'group' && all.findIndex((x) => x.id === c.id) === i)
                                .map((c) => ({
                                    id:        c.id,
                                    name:      c.displayName || [c.firstName, c.lastName].filter(Boolean).join(' ') || c.email || t('people.unknownUser'),
                                    avatarUrl: c.avatarUrl || null,
                                }))}
                            emptyMessage=${this.sessionMeta?.comments?.loaded === false
                                ? t('cases.commentsLoadFailed')
                                : t('cases.noComments')}
                            placeholder=${t('cases.writeComment')}
                            ?posting=${this.postingComment}
                            ?allowCompose=${canComment}
                            ?collapsed=${this.commentsCollapsed}
                            @collapse-toggle=${() => { this.commentsCollapsed = !this.commentsCollapsed; }}
                            @post-comment=${(e) => this.handlePostComment(e, caseRow)}
                        ></comments-panel>
                    </div>
                </div>
        `);
    }

    /** The signed-in page around a case or its settings. */
    renderCaseShell(content) {
        return html`
            <page-layout-template
                ?inert=${this.showIframe}
                .username=${this.username}
                .avatarUrl=${this.avatarUrl}
                .isOrgAdmin=${this.isOrgAdmin || false}
                .isRegistrationReviewer=${this.isRegistrationReviewer || false}
                selectedMenuKey="cases"
                homeLabel="Home"
                @menu-selection-change=${this.handleMenuSelectionChange}
            >${content}</page-layout-template>
        `;
    }

    renderCaseSettings(caseRow) {
        return this.renderCaseShell(html`
            <div slot="content" class="case-detail">
                <case-settings
                    .caseId=${String(caseRow.id)}
                    .caseTitle=${caseRow.title || ''}
                    .data=${this.workflows.dataFor(caseRow.id)}
                    ?loadFailed=${this.workflows.loadFailed(caseRow.id)}
                    @back=${() => { this.showCaseSettings = false; }}
                    @workflows-changed=${() => this.workflows.load(caseRow.id, { refresh: true })}
                    @open-workflows=${() => this.workflows.openPanel(caseRow)}
                ></case-settings>
            </div>
        `);
    }

    renderViewerOverlay() {
        if (!this.showIframe) return html``;
        const viewerLabel = viewerDisplayName(this.viewerKind, {
            simplified: this.viewerSimplified
        });
        const viewerTitle = this.currentFileName
            ? `${viewerLabel}: ${this.currentFileName}`
            : viewerLabel;
        const isSlicerWeb = this.viewerKind === VIEWER_KINDS.SLICERWEB;
        const canSave = this.canSaveToOpenCase()
            && (isSlicerWeb || (this.viewerKind === VIEWER_KINDS.SLICER_GUI && Boolean(this.currentAttachmentId && this._viewerSeatId)));
        const saving = this.isSavingScene || this._fullSlicerSaveRunning();
        // Save waits for input in the viewer, which may have changed the scene.
        const unchanged = Boolean(this.currentAttachmentId) && !this.hasUnsavedChanges;
        return html`
            <div
                class="iframe-overlay"
                role="dialog"
                aria-modal="true"
                aria-labelledby="viewer-title"
                style=${this.viewerClosing ? 'display:none' : ''}
            >
                <div class="iframe-header">
                    <div class="iframe-title" id="viewer-title">${viewerTitle}</div>
                    <div class="iframe-header-actions">
                        ${this._backgroundSave?.error ? html`
                            <span class="viewer-error-message" role="alert">${this._backgroundSave.error}</span>
                            <button class="secondary-button" type="button" @click=${() => this._retryBackgroundSave()}>
                                ${t('files.retrySave')}
                            </button>
                        ` : ''}
                        ${canSave ? html`
                            <button
                                class="secondary-button"
                                type="button"
                                ?disabled=${this.viewerLoading || this.iframeUrl === 'about:blank' || saving || unchanged}
                                @click=${() => this.saveCurrentScene('overwrite')}
                            >
                                ${saving ? t('common.saving') : t('files.saveScene')}
                            </button>
                            <button
                                class="secondary-button"
                                type="button"
                                ?disabled=${this.viewerLoading || this.iframeUrl === 'about:blank' || saving}
                                @click=${() => this.saveCurrentSceneAsNew()}
                            >
                                ${t('files.saveAsNew')}
                            </button>
                        ` : ''}
                        <button
                            class="primary-button"
                            type="button"
                            @click=${() => this.closeViewer()}
                        >
                            ${t('common.close')}
                        </button>
                    </div>
                </div>
                <div class="iframe-container">
                    ${this.iframeUrl !== 'about:blank' ? html`
                        <iframe
                            class="viewer-iframe"
                            title=${viewerTitle}
                            src="${this.iframeUrl}"
                            allow="clipboard-read; clipboard-write; cross-origin-isolated"
                            allowfullscreen
                            frameborder="0"
                            referrerpolicy="origin"
                            @load=${(e) => this.handleViewerIframeLoad(e)}
                        ></iframe>
                    ` : ''}
                    ${this.viewerNotice ? html`
                        <div class="viewer-notice ${this.viewerNotice.error ? 'error' : ''}" role=${this.viewerNotice.error ? 'alert' : 'status'}>
                            ${this.viewerNotice.message}
                        </div>
                    ` : ''}
                    ${this.viewerLoading ? html`
                        <div class="loading-overlay">
                            <div class="viewer-loading" role="status">
                                <p>${this.viewerLoadingDetail || t('cases.loadingViewer')}</p>
                            </div>
                        </div>
                    ` : ''}
                </div>
            </div>
            <app-dialog
                id="unsaved-close-dialog"
                .title=${t('files.unsavedCloseTitle')}
                @dialog-closed=${() => this.finishUnsavedClose(null)}
            >
                ${this._unsavedClose?.sceneChanged ? html`
                    <p style="margin:0 0 0.75rem">${t('files.unsavedCloseBody', { name: this.currentFileName })}</p>
                ` : ''}
                ${this._unsavedClose?.seatWork ? html`
                    <p style="margin:0 0 0.75rem">${t('files.unsavedSeatFiles')}</p>
                    <p style="margin:0"><strong>${this._seatWorkText(this._unsavedClose.seatWork)}</strong></p>
                ` : ''}
                <button slot="actions" class="secondary-button" type="button"
                    @click=${() => this.finishUnsavedClose(null)}>
                    ${t('files.continueEditing')}
                </button>
                <button slot="actions" class="secondary-button" type="button"
                    @click=${() => this.finishUnsavedClose('discard')}>
                    ${t('files.discardAndClose')}
                </button>
                <button slot="actions" class="primary-button" type="button"
                    @click=${() => this.finishUnsavedClose('save')}>
                    ${t('files.saveAndClose')}
                </button>
            </app-dialog>
            <app-dialog
                id="scene-copy-dialog"
                .title=${t('files.sceneCopyTitle')}
                .lightDismiss=${false}
            >
                <p style="margin:0 0 0.75rem">${t('files.sceneCopyBody', { name: this.currentFileName })}</p>
                <p style="margin:0 0 0.25rem"><strong>${this._sceneCopyName}</strong></p>
                <button slot="actions" class="secondary-button" type="button"
                    @click=${() => this.finishSceneCopy(null)}>
                    ${t('common.cancel')}
                </button>
                <button slot="actions" class="secondary-button" type="button"
                    @click=${() => this.finishSceneCopy('overwrite')}>
                    ${t('files.sceneCopyReplace')}
                </button>
                <button slot="actions" class="primary-button" type="button"
                    @click=${() => this.finishSceneCopy('saveAsNew')}>
                    ${t('files.sceneCopyKeep')}
                </button>
            </app-dialog>
            <app-dialog
                id="save-as-new-dialog"
                .title=${t('files.saveAsNewTitle')}
                .lightDismiss=${false}
            >
                <div class="form-group">
                    <label class="form-label" for="save-as-new-name">${t('files.saveAsNewLabel')}</label>
                    <input
                        id="save-as-new-name"
                        type="text"
                        class="form-input"
                        autocomplete="off"
                        .value=${this._saveAsNewName}
                        @input=${(e) => { this._saveAsNewName = e.target.value; }}
                        @keydown=${(e) => { if (e.key === 'Enter' && this._saveAsNewName.trim()) this.finishSaveAsNew(true); if (e.key === 'Escape') this.finishSaveAsNew(false); }}
                    />
                </div>
                <button slot="actions" class="secondary-button" type="button"
                    @click=${() => this.finishSaveAsNew(false)}>
                    ${t('common.cancel')}
                </button>
                <button slot="actions" class="primary-button" type="button"
                    ?disabled=${!this._saveAsNewName.trim()}
                    @click=${() => this.finishSaveAsNew(true)}>
                    ${t('common.save')}
                </button>
            </app-dialog>
        `;
    }

    renderViewerErrorDialog() {
        const close = () => this.renderRoot?.querySelector('#viewer-error-dialog')?.closeDialog();
        const offer = this.errorDialogOffer;
        const then = (next) => { close(); next(); };
        const workflows = offer?.usable.caseWorkflows || [];
        const openFirst = workflows.length ? t('cases.openWithWorkflow', { name: workflows[0].name }) : '';
        return html`
            <app-dialog id="viewer-error-dialog" .title=${this.errorDialogTitle} .message=${this.errorDialogMessage}>
                ${workflows.length > 1 ? html`
                    <open-with-menu
                        slot="actions"
                        .buttonLabel=${openFirst}
                        .fileName=${offer.fileName}
                        .usable=${offer.usable}
                        .selectedKey=${offer.selectedKey}
                        @open-workflow=${(e) => then(() => offer.open(e.detail.key))}
                        @more-workflows=${() => then(offer.more)}
                    ></open-with-menu>
                ` : workflows.length ? html`
                    <button slot="actions" class="primary-button" type="button" @click=${() => then(() => offer.open(offer.selectedKey))}>${openFirst}</button>
                ` : html`
                    <button slot="actions" class="secondary-button" type="button" @click=${close}>${t('common.close')}</button>
                `}
            </app-dialog>
        `;
    }

    render() {
        const detail = this.selectedCase;
        return html`
            ${!detail ? this.renderLanding() : this.showCaseSettings ? this.renderCaseSettings(detail) : this.renderCaseDetail(detail)}
            ${this.renderViewerOverlay()}
            ${this.workflows.renderDialogs(detail)}
            ${this.renderViewerErrorDialog()}
            ${this.toastMessage ? html`<div class="toast" role="status">${this.toastMessage}</div>` : ''}
            <people-dialog
                id="case-people-dialog"
                title=${t('cases.peopleDialog')}
                @people-save=${(e) => this.handlePeopleSave(e)}
                @people-cancel=${() => this.closePeopleDialog()}
                @people-invited=${(e) => this.handlePeopleInvited(e)}
                @people-approve-invite=${(e) => this.handlePeopleApproveInvite(e)}
                @people-reject-invite=${(e) => this.handlePeopleRejectInvite(e)}
            ></people-dialog>
        `;
    }
}

customElements.define('cases-page', CasesPage);
