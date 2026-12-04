import { LitElement, html } from 'lit-element';
import { appShellStyles } from './app-shell.styles.js';
import { buttonStyles } from './styles/buttons.js';
import { utilStyles } from './styles/utils.js';
import { API_URL } from './config.js';
import { t } from './i18n/index.js';
import {
  APP_VIEWS,
  DEFAULT_APP_VIEW,
  MY_FILES_VISIBLE,
  MY_PROJECTS_VISIBLE,
  PROJECT_VIEWS,
  readAppViewFromUrl,
  writeAppViewToUrl
} from './components/app-views.js';
import { loadAppFeatures, areAppFeaturesLoaded } from './services/features.js';
import { setReauthHandler, clearReauthHandler } from './services/reauth.js';
import { installAuthFetch, uninstallAuthFetch } from './services/authFetch.js';
import { startActivityTracking, stopActivityTracking, setIdleExempt, markActive, recheckIdleIn } from './services/sessionActivity.js';
import { getSessionState, setSessionState } from './services/sessionState.js';
import './components/session-reauth-dialog.js';
import './components/procedure-mode-dialog.js';
import { noteSignOutReason } from './auth/login-form.js';
import './pages/admin-registrations-page.js';
import './pages/admin-groups-page.js';
import './pages/file-manager.js';
import './components/status-card.js';
import './MyProjects/myProjectsEmptyState.js';
import './MyProjects/projectReviewPage.js';
import './pages/user-settings-page.js';
import './pages/cases-page.js';
import './pages/workflows-page.js';
import './pages/home-page.js';
import { buildSlicerGuiLoaderUrl, VIEWER_KINDS } from './utils/viewerLaunch.js';
import {
  installViewerActivityListeners
} from './utils/viewerActivity.js';
import {
  hydrateUserPreferencesFromUser,
  clearCachedUserPreferences
} from './utils/userPreferences.js';
import { claimSlicerWebStorage, clearSlicerWebStorage } from './utils/slicerWebStorage.js';
import { watchSystemColorScheme } from './components/theme.js';
import './components/app-dialog.js';
import { hasActiveUploads } from './services/cases.js';
import { ICON_EXPAND } from './utils/icons.js';
import {
  listOwnedGpuBillingSessions,
  stopProjectGpuBilling,
  transferProjectGpuBilling
} from './services/projectGpu.js';

function userDisplayName(user) {
  if (!user) return t('common.guest');
  const display = String(user.displayName || '').trim();
  if (display) return display;
  const first = String(user.firstName || user.first_name || '').trim();
  const last = String(user.lastName || user.last_name || '').trim();
  const full = `${first} ${last}`.trim();
  if (full) return full;
  if (user.email) return String(user.email).trim();
  if (user.username) return String(user.username).trim();
  return t('common.guest');
}

/** Views whose page may hold unsaved work, and its element (which has confirmLeave()). */
const GUARDED_VIEW_PAGES = Object.freeze({
  [APP_VIEWS.SETTINGS]: 'user-settings-page',
  [APP_VIEWS.PROJECT_REVIEW]: 'project-review-page',
  [APP_VIEWS.WORKFLOWS]: 'workflows-page',
});

/** Side-menu keys that simply open a page (no case, project or other state to carry). */
const PLAIN_MENU_VIEWS = Object.freeze({
  'admin-registrations': APP_VIEWS.ADMIN_REGISTRATIONS,
  'my-groups': APP_VIEWS.MY_GROUPS,
  workflows: APP_VIEWS.WORKFLOWS,
});

const MINUTE_MS = 60 * 1000;
/** How long the full procedure-mode banner stays before shrinking to a tab. */
const PROCEDURE_BANNER_AUTO_COLLAPSE_MS = 10 * 1000;
/** If focus was in the banner then, it shrinks this long after focus leaves instead. */
const PROCEDURE_BANNER_AFTER_FOCUS_MS = 3 * 1000;
/** sessionStorage: end time of the procedure mode whose banner was already shown. */
const PROCEDURE_BANNER_SEEN_KEY = 'procedureBannerSeen';
/** Time left at which the banner and tab turn gold, then red, and count down. */
const PROCEDURE_SOON_MS = 10 * MINUTE_MS;
const PROCEDURE_ENDING_MS = 5 * MINUTE_MS;

/** Warning stage ('', 'soon', 'ending') and countdown text for a procedure mode ending at `until`. */
function procedureCountdown(until) {
  const left = Date.parse(until) - Date.now();
  const phase = left <= PROCEDURE_ENDING_MS ? 'ending' : left <= PROCEDURE_SOON_MS ? 'soon' : '';
  return { phase, endsIn: phase && t('procedureMode.endsIn', { minutes: Math.max(1, Math.ceil(left / MINUTE_MS)) }) };
}

/** The full banner's message: the countdown near the end, otherwise the end time. */
function procedureBannerText(pm) {
  const { endsIn } = procedureCountdown(pm.until);
  if (endsIn) return endsIn;
  const time = new Date(pm.until).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  return pm.openEnded ? t('procedureMode.bannerOpen', { time }) : t('procedureMode.bannerTimed', { time });
}

export class SlicerApp extends LitElement {
  static get styles() {
    return [buttonStyles, utilStyles, appShellStyles];
  }

  static get properties() {
    return {
      // Auth properties
      isAuthenticated: { type: Boolean },
      // Approval gate: signed in, but waiting for a reviewer to grant access
      accessPending: { type: Boolean },
      user: { type: Object },
      _signingOut: { type: Boolean },
      currentView: { type: String },
      selectedProjectId: { type: Number },
      shareToken:          { type: String },
      // false until the first /api/auth/me answers: the sign-in screen goes straight to
      // Keycloak, so it must not appear for someone who is already signed in.
      _authCheckDone:      { type: Boolean },
      isOrgAdmin: { type: Boolean },
      isRegistrationReviewer: { type: Boolean },
      keycloakSub:            { type: String },
      shareLoading: { type: Boolean },
      shareError: { type: String },
      shareErrorStatus: { type: Number },
      shareIframeUrl: { type: String },
      shareFileName: { type: String },
      shareViewerKind: { type: String },
      shareReplayStatus: { type: String },
      logoutBillingBusy: { type: Boolean },
      logoutBillingMode: { type: String },
      logoutTransferSession: { type: Object },
      logoutSoleSessions: { type: Array },
      logoutBillingAutoSeconds: { type: Number },
      _canGoBack: { type: Boolean },
      _procedureBannerCollapsed: { type: Boolean, state: true },
      // Screen readers: spoken once as each warning stage starts, not at each minute.
      _procedureAnnouncement: { type: String, state: true }
    };
  }

  constructor() {
    super();

    // Auth state
    this.isAuthenticated = false;
    this.accessPending = false;
    this.isOrgAdmin = false;
    this.isRegistrationReviewer = false;
    this.keycloakSub = null;
    this.user = null;
    this._signingOut = false;
    this.currentView = DEFAULT_APP_VIEW;
    this.selectedProjectId = null;
    this.inactivityTimeout = null;
    this.shareToken    = new URLSearchParams(window.location.search).get('share')     || '';
    this._dropRetiredLinkParams();
    this.shareLoading = false;
    this.shareError = '';
    this.shareErrorStatus = 0;
    this.shareIframeUrl = '';
    this.shareFileName = '';
    this.shareViewerKind = '';
    this.shareReplayStatus = '';
    this.shareReplayPollTimer = null;
    this.shareReplayAttempts = 0;
    this.shareReplayInFlight = false;
    this.logoutBillingBusy = false;
    this.logoutBillingMode = '';
    this.logoutTransferSession = null;
    this.logoutSoleSessions = [];
    this.logoutBillingAutoSeconds = 0;
    this._canGoBack = false;
    this._navHistory = [];
    this._navigatingBack = false;
    this._logoutQueueWithOthers = [];
    this._logoutQueueSole = [];
    this._logoutBillingAutoTimer = null;
    this._logoutBillingAutoInterval = null;
    this._trameHeartbeatInterval = null;
    this._authCheckDone = false;
    this._onPopState = () => this.handlePopState();

    if (!this.shareToken) {
      this.initializeAppView();
      this.checkExistingSession();
    }

    window.addEventListener('popstate', this._onPopState);
  }

  updated(changedProps) {
    if (changedProps.has('currentView')) {
      if (this._navigatingBack) {
        this._navigatingBack = false;
      } else {
        const prev = changedProps.get('currentView');
        if (prev) {
          this._navHistory = [...this._navHistory.slice(-9), { view: prev }];
          this._canGoBack = true;
        }
      }
    }
  }

  _handleNavigateBack() {
    if (!this._navHistory.length) return;
    const history = [...this._navHistory];
    const prev = history.pop();
    this._navHistory = history;
    this._canGoBack = history.length > 0;
    this._navigatingBack = true;
    this.currentView = prev.view;
    this.syncViewToUrl();
  }

  async initializeAppView() {
    await loadAppFeatures();
    this.restoreViewFromUrl({ writeBack: false });
    this.guardProjectViews();
  }

  /**
   * My Projects is hidden (MY_PROJECTS_VISIBLE): send deep links (?view=projects, project review,
   * create-project) to Cases, or to the default view until features have loaded.
   * When visible again, new projects stay Cases-only, so create-project still redirects.
   */
  guardProjectViews() {
    if (!PROJECT_VIEWS.has(this.currentView)) return;
    if (!MY_PROJECTS_VISIBLE) {
      this.currentView = areAppFeaturesLoaded() ? APP_VIEWS.CASES : DEFAULT_APP_VIEW;
      this.selectedProjectId = null;
      this.syncViewToUrl();
      return;
    }
    if (this.currentView !== APP_VIEWS.CREATE_PROJECT) return;
    this.currentView = APP_VIEWS.PROJECTS;
    this.selectedProjectId = null;
    this.syncViewToUrl();
  }


  /**
   * True if leaving the current view is allowed: asks its page (confirmLeave) when it is one that
   * can hold unsaved work — Settings, a workflow form, or a project review with a migrate running.
   */
  confirmLeaveCurrentView() {
    const tag = GUARDED_VIEW_PAGES[this.currentView];
    const page = tag ? this.renderRoot?.querySelector(tag) : null;
    return typeof page?.confirmLeave === 'function' ? page.confirmLeave() : true;
  }

  handlePopState() {
    // Back/Forward within a view (e.g. a workflow's form → its page) is the page's own business.
    const nextView = readAppViewFromUrl().currentView || DEFAULT_APP_VIEW;
    if (nextView !== this.currentView && !this.confirmLeaveCurrentView()) {
      // Browser already moved the URL — put the guarded view back.
      this.syncViewToUrl({ replace: true });
      return;
    }
    this.restoreViewFromUrl({ writeBack: false });
  }

  restoreViewFromUrl({ writeBack = true } = {}) {
    if (this.shareToken) return;
    const { currentView, selectedProjectId } = readAppViewFromUrl();
    if (currentView === APP_VIEWS.PROJECT_REVIEW && selectedProjectId) {
      this.currentView = APP_VIEWS.PROJECT_REVIEW;
      this.selectedProjectId = selectedProjectId;
    } else if (currentView && currentView !== APP_VIEWS.PROJECT_REVIEW) {
      this.currentView = currentView;
      this.selectedProjectId = null;
    } else {
      this.currentView = DEFAULT_APP_VIEW;
      this.selectedProjectId = null;
    }
    this.guardProjectViews();
    if (writeBack) {
      this.syncViewToUrl();
    }
  }

  syncViewToUrl({ replace = true, clearDeepLink = false } = {}) {
    if (this.shareToken) return;
    writeAppViewToUrl({
      currentView: this.currentView,
      selectedProjectId: this.selectedProjectId,
      replace,
      clearDeepLink
    });
  }


  /**
   * Links from emails sent before sign-up, reset and invites moved to Keycloak
   * (?register= ?reset= ?invite= ?kc-invite=) no longer do anything: drop them, so the
   * person lands on the normal sign-in (with "Forgot your password?" there).
   */
  _dropRetiredLinkParams() {
    const url = new URL(window.location.href);
    const retired = ['register', 'reset', 'invite', 'kc-invite'].filter((k) => url.searchParams.has(k));
    if (!retired.length) return;
    retired.forEach((k) => url.searchParams.delete(k));
    history.replaceState(null, '', `${url.pathname}${url.searchParams.toString() ? `?${url.searchParams}` : ''}${url.hash}`);
  }

  async checkExistingSession() {
    try {
      const res = await fetch(`${API_URL}/api/auth/me`, {
        credentials: 'include' // Send cookies
      });

      if (res.ok) {
        const data = await res.json();
        this.user = data.user;
        await claimSlicerWebStorage(this.user?.id);
        this.isAuthenticated = true;
        this.accessPending = data.accessPending === true;
        this._applySessionInfo(data.session);
        this.isOrgAdmin = data.isOrgAdmin === true;
        this.isRegistrationReviewer = data.isRegistrationReviewer === true;
        this.keycloakSub = data.keycloakSub || null;
        await hydrateUserPreferencesFromUser(this.user);
        this.startInactivityTimer();
        this._authCheckDone = true;
        this._syncAuthThemeWatch();
        return;
      }

      if (res.status === 401 || res.status === 403) {
        await this.clearStaleSession();
      }
    } catch (err) {
      // No valid session - stay logged out
      console.log('No existing session');
    }
    this._authCheckDone = true;
    this._syncAuthThemeWatch();
  }

  /**
   * Refresh the user profile from /api/auth/me so first/last name, role and
   * avatar are current without waiting for the next page load.
   */
  async refreshUserProfile() {
    try {
      const res = await fetch(`${API_URL}/api/auth/me`, { credentials: 'include' });
      if (!res.ok) return;
      const data = await res.json();
      if (data.user) this.user = { ...(this.user || {}), ...data.user };
      if (typeof data.accessPending === 'boolean') this.accessPending = data.accessPending;
      if (data.session) this._applySessionInfo(data.session);
      if (typeof data.isOrgAdmin === 'boolean') this.isOrgAdmin = data.isOrgAdmin;
      if (typeof data.isRegistrationReviewer === 'boolean') this.isRegistrationReviewer = data.isRegistrationReviewer;
      if (data.keycloakSub) this.keycloakSub = data.keycloakSub;
    } catch (_) {
      // keep the login payload; the profile fills in on the next load
    }
  }

  async clearStaleSession() {
    try {
      await fetch(`${API_URL}/api/auth/logout`, {
        method: 'POST',
        credentials: 'include'
      });
    } catch (_) {
      // best effort — logout clears invalid cookies server-side
    }
    this.user = null;
    this.isAuthenticated = false;
    this.accessPending = false;
    this.stopSessionTimers();
    this._syncAuthThemeWatch();
  }

  handleNotificationOpen(e) {
    const type = String(e.detail?.type || '');
    if (type === 'pending_registration') {
      if (!this.confirmLeaveCurrentView()) return;
      this.currentView = APP_VIEWS.ADMIN_REGISTRATIONS;
      this.syncViewToUrl();
      return;
    }
    const caseId = e.detail?.caseId;
    if (!caseId) return;
    if (!this.confirmLeaveCurrentView()) return;
    const inviteId = e.detail?.inviteId || null;
    const openPeople = Boolean(inviteId)
      || type === 'case_invite_pending'
      || type === 'case_invite_accepted';
    const workflowsTab = e.detail?.workflowsTab || null; // a workflow request: the Workflows panel
    this.selectedProjectId = null;
    this.currentView = APP_VIEWS.CASES;
    const url = new URL(window.location.href);
    url.searchParams.set('view', 'cases');
    url.searchParams.set('case', String(caseId));
    history.pushState({ caseId: String(caseId) }, '', `${url.pathname}?${url.searchParams}`);
    this.updateComplete.then(() => {
      const page = this.renderRoot?.querySelector('cases-page');
      if (!page) return;
      if (typeof page.openCase === 'function') {
        page.openCase(String(caseId));
      }
      if (openPeople && typeof page.openPeopleForCaseId === 'function') {
        page.openPeopleForCaseId(String(caseId));
      } else if (workflowsTab && typeof page.openWorkflowsForCaseId === 'function') {
        page.openWorkflowsForCaseId(String(caseId), workflowsTab);
      }
    });
  }

  handleProfileUpdated(e) {
    const { user } = e.detail || {};
    if (!user) return;
    this.user = { ...(this.user || {}), ...user };
  }

  openSettingsFlow() {
    if (this.currentView !== APP_VIEWS.SETTINGS && !this.confirmLeaveCurrentView()) return;
    this.selectedProjectId = null;
    this.currentView = APP_VIEWS.SETTINGS;
    this.syncViewToUrl();
  }

  openProjectReviewFlow(e) {
    if (!MY_PROJECTS_VISIBLE) return;
    const projectId = Number(e.detail?.projectId);
    if (!Number.isInteger(projectId) || projectId <= 0) return;
    this.selectedProjectId = projectId;
    this.currentView = APP_VIEWS.PROJECT_REVIEW;
    this.syncViewToUrl({ replace: false });
  }

  handleProjectsMenuSelection(e) {
    if (!this.confirmLeaveCurrentView()) return;
    const selectedKey = e.detail?.selectedKey;
    if (selectedKey === 'home') {
      this.selectedProjectId = null;
      this.currentView = APP_VIEWS.HOME;
      this.syncViewToUrl();
      return;
    }
    if (selectedKey === 'my-files') {
      if (!MY_FILES_VISIBLE) return;
      this.selectedProjectId = null;
      this.currentView = APP_VIEWS.FILES;
      this.syncViewToUrl();
      return;
    }
    if (selectedKey === 'my-projects') {
      if (!MY_PROJECTS_VISIBLE) return;
      this.selectedProjectId = null;
      this.currentView = APP_VIEWS.PROJECTS;
      this.syncViewToUrl();
      return;
    }
    const plainView = PLAIN_MENU_VIEWS[selectedKey];
    if (plainView) {
      this.selectedProjectId = null;
      this.currentView = plainView;
      this.syncViewToUrl();
      return;
    }
    if (selectedKey === 'cases') {
      this.selectedProjectId = null;
      this.currentView = APP_VIEWS.CASES;
      const caseId = e.detail?.caseId ? String(e.detail.caseId).trim() : '';
      if (caseId) {
        const url = new URL(window.location.href);
        url.searchParams.set('view', 'cases');
        url.searchParams.set('case', caseId);
        history.pushState({ caseId }, '', `${url.pathname}?${url.searchParams}`);
        this.updateComplete.then(() => {
          const page = this.renderRoot?.querySelector('cases-page');
          if (page && typeof page.openCase === 'function') {
            page.openCase(caseId);
          }
        });
        return;
      }
      // Menu → Cases always means the list, not a stale ?case= deep link
      this.syncViewToUrl({ clearDeepLink: true });
    }
  }

  /**
   * Session guards while signed in (docs/redirect-login-and-sessions-design.md, "Sessions"):
   *   - real use (page + same-origin viewer frames) is reported to the server; after the
   *     idle limit in every tab the page is hidden behind the sign-in dialog (work stays in memory);
   *   - any 401 opens that dialog and retries the request after signing in;
   *   - procedure mode: no idle timeout; signed out when it runs out.
   * (Replaces the old timer, which only saw the main page and signed people out mid-work.)
   */
  startInactivityTimer() {
    // Not stopSessionTimers(): this runs after the session info has set the
    // procedure-mode timers, which must keep running.
    this._stopSessionGuards();
    installAuthFetch({ onProcedureModeEnded: () => this._handleProcedureModeEnded() });
    setReauthHandler((reason) => this._promptReauth(reason));
    startActivityTracking({
      idleMinutes: this._sessionInfo?.idleMinutes || 30,
      onIdle: () => this._handleIdle(),
    });
    setIdleExempt(Boolean(getSessionState().procedureMode?.active));
  }

  /** Signed out: stop the session guards and the procedure-mode timers, and forget the banner. */
  stopSessionTimers() {
    this._stopSessionGuards();
    this._clearProcedureTimer();
    clearTimeout(this._procedureBannerTimer);
    clearTimeout(this._procedureCountdownTimer);
    this._procedureBannerFor = undefined; // the next sign-in sets the banner up afresh
    sessionStorage.removeItem(PROCEDURE_BANNER_SEEN_KEY);
  }

  _stopSessionGuards() {
    stopActivityTracking();
    clearReauthHandler();
    uninstallAuthFetch();
    this._reauthDialog?.remove();
    this._reauthDialog = null;
  }

  _applySessionInfo(session) {
    if (!session) return;
    const idleChanged = this._sessionInfo && this._sessionInfo.idleMinutes !== session.idleMinutes;
    this._sessionInfo = session;
    setSessionState({
      procedureSettings: session.procedureSettings || { enabled: false },
      procedureMode: session.procedureMode || { active: false },
    });
    setIdleExempt(Boolean(session.procedureMode?.active));
    this._scheduleProcedureEnd(session.procedureMode);
    this._syncProcedureBanner(session.procedureMode);
    if (idleChanged && this.isAuthenticated) this.startInactivityTimer();
    this.requestUpdate();
  }

  _ensureReauthDialog() {
    if (!this._reauthDialog) {
      this._reauthDialog = document.createElement('session-reauth-dialog');
      this._reauthDialog.addEventListener('reauth-sign-out', () => this.performLogout());
      document.body.appendChild(this._reauthDialog);
    }
    const dialog = this._reauthDialog;
    dialog.userId = this.user?.id != null ? String(this.user.id) : '';
    dialog.idleMinutes = this._sessionInfo?.idleMinutes || 30;
    dialog.maxHours = this._sessionInfo?.maxHours || 12;
    return dialog;
  }

  async _promptReauth(reason) {
    await this._ensureReauthDialog().prompt(reason);
    markActive();
    this.refreshUserProfile();
  }

  /**
   * Idle in this tab. Tabs share one session and other tabs may be in use, so ask the
   * server, which counts use from every tab, instead of signing out. If the session is
   * idle there too, the server ends it and the 401 opens the sign-in dialog (authFetch.js).
   * Otherwise check again in a minute.
   */
  async _handleIdle() {
    if (getSessionState().procedureMode?.active) return;
    try {
      const res = await fetch(`${API_URL}/api/auth/me`, { credentials: 'include' });
      if (res.ok) recheckIdleIn(60 * 1000);
    } catch (_) {
      recheckIdleIn(60 * 1000); // offline: try again later
    }
  }

  _clearProcedureTimer() {
    if (this._procedureTimer) {
      clearTimeout(this._procedureTimer);
      this._procedureTimer = null;
    }
  }

  /** When procedure mode runs out, sign the workstation out (the server enforces it too). */
  _scheduleProcedureEnd(procedureMode) {
    this._clearProcedureTimer();
    if (!procedureMode?.active || !procedureMode.until) return;
    const ms = Date.parse(procedureMode.until) - Date.now();
    // setTimeout can't wait longer than ~24.8 days; procedure mode is at most 24 h.
    this._procedureTimer = setTimeout(() => this._handleProcedureModeEnded(), Math.max(0, ms) + 1000);
  }

  _handleProcedureModeEnded() {
    if (this._procedureEnding) return;
    this._procedureEnding = true;
    setSessionState({ procedureMode: { active: false } });
    noteSignOutReason('procedure_mode_ended');
    this.performLogout().finally(() => { this._procedureEnding = false; });
  }

  _openProcedureModeDialog() {
    const settings = getSessionState().procedureSettings || {};
    if (!settings.enabled) return;
    if (!this._procedureDialog) {
      this._procedureDialog = document.createElement('procedure-mode-dialog');
      this._procedureDialog.addEventListener('procedure-mode-started', (e) => {
        markActive();
        this.refreshUserProfile();
        this._applySessionInfo({ ...(this._sessionInfo || {}), procedureMode: e.detail });
      });
      document.body.appendChild(this._procedureDialog);
    }
    const dialog = this._procedureDialog;
    dialog.defaultHours = settings.defaultHours || 8;
    dialog.maxHours = settings.maxHours || 24;
    dialog.open();
  }

  async _endProcedureMode() {
    try {
      await fetch(`${API_URL}/api/auth/procedure-mode/end`, { method: 'POST', credentials: 'include' });
    } finally {
      markActive();
      this._applySessionInfo({ ...(this._sessionInfo || {}), procedureMode: { active: false } });
    }
    // The banner (with the button that had focus) is gone: keep focus at the same spot
    // in the page instead of letting it fall back to the top, and say what happened.
    this._procedureAnnouncement = t('procedureMode.ended');
    await this.updateComplete;
    this.shadowRoot?.querySelector('.procedure-announcer')?.focus();
  }

  /**
   * The full banner shows when procedure mode starts, then shrinks to a tab. It stays
   * collapsed for that procedure mode, also across reloads in this tab.
   */
  _syncProcedureBanner(procedureMode) {
    const until = procedureMode?.active ? procedureMode.until : null;
    if (until === this._procedureBannerFor) return;
    this._procedureBannerFor = until;
    clearTimeout(this._procedureBannerTimer);
    this._procedureBannerCollapseDeferred = false;
    if (!until) sessionStorage.removeItem(PROCEDURE_BANNER_SEEN_KEY);
    this._procedureBannerCollapsed = Boolean(until) && sessionStorage.getItem(PROCEDURE_BANNER_SEEN_KEY) === until;
    // A stage already reached (e.g. after a reload) was announced before.
    this._procedureAnnouncedPhase = until ? procedureCountdown(until).phase : '';
    this._procedureAnnouncement = '';
    if (until && !this._procedureBannerCollapsed) {
      // First sight of this procedure mode: say so once the announcer is on the page,
      // unless it has ended or changed by then.
      this.updateComplete.then(() => {
        if (this._procedureBannerFor === until) this._procedureAnnouncement = procedureBannerText(procedureMode);
      });
      this._scheduleProcedureBannerCollapse(PROCEDURE_BANNER_AUTO_COLLAPSE_MS);
    }
    this._scheduleProcedureCountdown();
  }

  _scheduleProcedureBannerCollapse(ms) {
    clearTimeout(this._procedureBannerTimer);
    this._procedureBannerTimer = setTimeout(() => {
      // Don't pull the banner away from someone using it: wait until focus leaves.
      if (this.shadowRoot?.activeElement?.closest('.procedure-banner')) {
        this._procedureBannerCollapseDeferred = true;
        return;
      }
      this._setProcedureBannerCollapsed(true);
    }, ms);
  }

  _onProcedureBannerFocusOut(e) {
    if (!this._procedureBannerCollapseDeferred || e.currentTarget.contains(e.relatedTarget)) return;
    this._procedureBannerCollapseDeferred = false;
    this._scheduleProcedureBannerCollapse(PROCEDURE_BANNER_AFTER_FOCUS_MS);
  }

  /** Re-render when the warning window opens and then each minute, for the countdown. */
  _scheduleProcedureCountdown() {
    clearTimeout(this._procedureCountdownTimer);
    const left = Date.parse(this._procedureBannerFor) - Date.now();
    if (!(left > 0)) return;
    const wait = left > PROCEDURE_SOON_MS ? left - PROCEDURE_SOON_MS : (left % MINUTE_MS || MINUTE_MS);
    this._procedureCountdownTimer = setTimeout(() => {
      const { phase, endsIn } = procedureCountdown(this._procedureBannerFor);
      if (phase !== this._procedureAnnouncedPhase) {
        this._procedureAnnouncedPhase = phase;
        this._procedureAnnouncement = endsIn;
      }
      this.requestUpdate();
      this._scheduleProcedureCountdown();
    }, wait + 50); // just past the minute, so the count has ticked over
  }

  async _setProcedureBannerCollapsed(collapsed, { moveFocus = false } = {}) {
    clearTimeout(this._procedureBannerTimer);
    this._procedureBannerCollapseDeferred = false;
    this._procedureBannerCollapsed = collapsed;
    if (this._procedureBannerFor) sessionStorage.setItem(PROCEDURE_BANNER_SEEN_KEY, this._procedureBannerFor);
    if (!moveFocus) return;
    await this.updateComplete;
    // Opened: focus the banner itself, so Tab continues through its buttons in order (not
    // straight onto "End procedure mode", where a second Enter would end it).
    this.shadowRoot?.querySelector(collapsed ? '.procedure-tab' : '.procedure-banner')?.focus();
  }

  _renderProcedureBanner() {
    const pm = getSessionState().procedureMode;
    if (!this.isAuthenticated) return '';
    // Not the banner itself as a live region: its countdown would be read out every minute.
    // Rendered with or without the banner, so it can also take focus when the banner goes.
    return html`
      <div class="visually-hidden procedure-announcer" role="status" tabindex="-1">${this._procedureAnnouncement}</div>
      ${!pm?.active ? '' : this._procedureBannerCollapsed ? this._renderProcedureTab(pm) : this._renderProcedureBannerFull(pm)}
    `;
  }

  _renderProcedureTab(pm) {
    const { phase, endsIn } = procedureCountdown(pm.until);
    return html`
      <button type="button" class="procedure-tab ${phase}" aria-expanded="false"
        @click=${() => this._setProcedureBannerCollapsed(false, { moveFocus: true })}>
        ${endsIn || t('procedureMode.tab')}${ICON_EXPAND}
      </button>
    `;
  }

  _renderProcedureBannerFull(pm) {
    return html`
      <div class="procedure-banner ${procedureCountdown(pm.until).phase}" tabindex="-1"
        role="region" aria-label=${t('procedureMode.bannerLabel')}
        @focusout=${(e) => this._onProcedureBannerFocusOut(e)}>
        <span>${procedureBannerText(pm)}</span>
        <button type="button" @click=${() => this._endProcedureMode()}>${t('procedureMode.end')}</button>
        <button type="button" class="procedure-banner-collapse" aria-expanded="true"
          aria-label=${t('procedureMode.hideBannerLabel')}
          @click=${() => this._setProcedureBannerCollapsed(true, { moveFocus: true })}>
          ${t('procedureMode.hideBanner')}${ICON_EXPAND}
        </button>
      </div>
    `;
  }

  /**
   * Explicit logout (menu button). If the user owns remote GPU billing, remind them
   * to transfer or stop before signing out.
   */
  async handleLogout() {
    if (this.logoutBillingBusy || this.logoutBillingMode) return;
    if (!this.confirmLeaveCurrentView()) return;
    if (hasActiveUploads() && !confirm(t('uploads.confirmLogout'))) return;

    try {
      const data = await listOwnedGpuBillingSessions();
      const sessions = Array.isArray(data?.sessions) ? data.sessions : [];
      if (!sessions.length) {
        await this.performLogout();
        return;
      }

      this._logoutQueueWithOthers = sessions.filter((s) => s.othersActive);
      this._logoutQueueSole = sessions.filter((s) => !s.othersActive);
      this.advanceLogoutBillingFlow();
    } catch (err) {
      console.warn('Owned billing check on logout failed:', err?.message || err);
      await this.performLogout();
    }
  }

  advanceLogoutBillingFlow() {
    if (this._logoutQueueWithOthers.length > 0) {
      this.logoutTransferSession = this._logoutQueueWithOthers[0];
      this.logoutSoleSessions = [];
      this.logoutBillingMode = 'transfer';
      this.openLogoutBillingDialog();
      return;
    }
    if (this._logoutQueueSole.length > 0) {
      this.logoutTransferSession = null;
      this.logoutSoleSessions = [...this._logoutQueueSole];
      this.logoutBillingMode = 'sole';
      this.openLogoutBillingDialog();
      return;
    }
    this.clearLogoutBillingState();
    this.performLogout();
  }

  openLogoutBillingDialog() {
    this.startLogoutBillingAutoTimer();
    requestAnimationFrame(() => {
      this.renderRoot?.querySelector('#logout-billing-dialog')?.openDialog?.();
    });
  }

  closeLogoutBillingDialog() {
    this.clearLogoutBillingAutoTimer();
    this.renderRoot?.querySelector('#logout-billing-dialog')?.closeDialog?.();
  }

  clearLogoutBillingState() {
    this.clearLogoutBillingAutoTimer();
    this.logoutBillingBusy = false;
    this.logoutBillingMode = '';
    this.logoutTransferSession = null;
    this.logoutSoleSessions = [];
    this.logoutBillingAutoSeconds = 0;
    this._logoutQueueWithOthers = [];
    this._logoutQueueSole = [];
  }

  /** 2 minutes — if the user walks away after clicking log out, auto transfer or stop. */
  static get LOGOUT_BILLING_AUTO_MS() {
    return 2 * 60 * 1000;
  }

  clearLogoutBillingAutoTimer() {
    if (this._logoutBillingAutoTimer) {
      clearTimeout(this._logoutBillingAutoTimer);
      this._logoutBillingAutoTimer = null;
    }
    if (this._logoutBillingAutoInterval) {
      clearInterval(this._logoutBillingAutoInterval);
      this._logoutBillingAutoInterval = null;
    }
    this.logoutBillingAutoSeconds = 0;
  }

  startLogoutBillingAutoTimer() {
    this.clearLogoutBillingAutoTimer();
    const totalMs = this.constructor.LOGOUT_BILLING_AUTO_MS;
    const deadline = Date.now() + totalMs;
    this.logoutBillingAutoSeconds = Math.ceil(totalMs / 1000);

    this._logoutBillingAutoInterval = setInterval(() => {
      const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      this.logoutBillingAutoSeconds = left;
      if (left <= 0) {
        clearInterval(this._logoutBillingAutoInterval);
        this._logoutBillingAutoInterval = null;
      }
    }, 1000);

    this._logoutBillingAutoTimer = setTimeout(() => {
      this._logoutBillingAutoTimer = null;
      this.handleLogoutBillingAutoDefault();
    }, totalMs);
  }

  get logoutBillingAutoHint() {
    const secs = this.logoutBillingAutoSeconds;
    if (!secs || this.logoutBillingBusy) return '';
    const action = this.logoutBillingMode === 'transfer'
      ? (this.logoutTransferSession?.transferTarget ? 'transfer ownership' : 'stop billing')
      : t('gpu.stopBillingAndLogOutAction');
    const time = secs >= 60
      ? `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`
      : `${secs}s`;
    return `If you walk away, we’ll ${action} automatically in ${time}.`;
  }

  async handleLogoutBillingAutoDefault() {
    if (this.logoutBillingBusy || !this.logoutBillingMode) return;
    this.clearLogoutBillingAutoTimer();
    if (this.logoutBillingMode === 'transfer') {
      if (this.logoutTransferSession?.transferTarget) {
        await this.handleLogoutTransfer();
      } else {
        await this.handleLogoutStopAnyway();
      }
      return;
    }
    if (this.logoutBillingMode === 'sole') {
      await this.handleLogoutStopAllSole();
    }
  }

  cancelLogoutBilling() {
    this.closeLogoutBillingDialog();
    this.clearLogoutBillingState();
  }

  get logoutTransferImpactNames() {
    const users = this.logoutTransferSession?.activeUsers || [];
    return users.map((u) => u.username || t('gpu.userId', { id: u.userId })).join(', ');
  }

  get logoutTransferLabel() {
    const target = this.logoutTransferSession?.transferTarget;
    if (!target) return t('gpu.transferOwnership');
    return t('gpu.transferTo', { user: target.username || t('gpu.userId', { id: target.userId }) });
  }

  async handleLogoutTransfer() {
    const session = this.logoutTransferSession;
    if (!session?.projectId || this.logoutBillingBusy) return;
    this.clearLogoutBillingAutoTimer();
    this.logoutBillingBusy = true;
    try {
      await transferProjectGpuBilling(session.projectId);
      this._logoutQueueWithOthers = this._logoutQueueWithOthers.filter(
        (s) => s.projectId !== session.projectId
      );
      this.closeLogoutBillingDialog();
      this.logoutBillingBusy = false;
      this.advanceLogoutBillingFlow();
    } catch (err) {
      console.error('Logout transfer failed:', err);
      this.logoutBillingBusy = false;
      this.startLogoutBillingAutoTimer();
      window.alert(err.message || t('gpu.unableTransfer'));
    }
  }

  async handleLogoutStopAnyway() {
    const session = this.logoutTransferSession;
    if (!session?.projectId || this.logoutBillingBusy) return;
    this.clearLogoutBillingAutoTimer();
    this.logoutBillingBusy = true;
    try {
      await stopProjectGpuBilling(session.projectId, { acknowledgeImpact: true });
      this._logoutQueueWithOthers = this._logoutQueueWithOthers.filter(
        (s) => s.projectId !== session.projectId
      );
      this.closeLogoutBillingDialog();
      this.logoutBillingBusy = false;
      this.advanceLogoutBillingFlow();
    } catch (err) {
      console.error('Logout stop billing failed:', err);
      this.logoutBillingBusy = false;
      this.startLogoutBillingAutoTimer();
      window.alert(err.message || t('gpu.unableStop'));
    }
  }

  async handleLogoutStopProject(projectId) {
    if (!projectId || this.logoutBillingBusy) return;
    this.clearLogoutBillingAutoTimer();
    this.logoutBillingBusy = true;
    try {
      await stopProjectGpuBilling(projectId, { acknowledgeImpact: true });
      this._logoutQueueSole = this._logoutQueueSole.filter((s) => s.projectId !== projectId);
      this.logoutSoleSessions = [...this._logoutQueueSole];
      if (!this.logoutSoleSessions.length) {
        this.closeLogoutBillingDialog();
        this.logoutBillingBusy = false;
        this.advanceLogoutBillingFlow();
        return;
      }
      this.startLogoutBillingAutoTimer();
    } catch (err) {
      console.error('Logout stop project failed:', err);
      this.startLogoutBillingAutoTimer();
      window.alert(err.message || t('gpu.unableStop'));
    } finally {
      this.logoutBillingBusy = false;
    }
  }

  async handleLogoutStopAllSole() {
    if (this.logoutBillingBusy || !this.logoutSoleSessions.length) return;
    this.clearLogoutBillingAutoTimer();
    this.logoutBillingBusy = true;
    const remaining = [];
    for (const session of this._logoutQueueSole) {
      try {
        await stopProjectGpuBilling(session.projectId, { acknowledgeImpact: true });
      } catch (err) {
        console.error('Logout stop-all failed for project', session.projectId, err);
        remaining.push(session);
      }
    }
    this._logoutQueueSole = remaining;
    this.logoutSoleSessions = [...remaining];
    this.logoutBillingBusy = false;
    if (remaining.length) {
      this.startLogoutBillingAutoTimer();
      window.alert(t('gpu.someCouldNotStop'));
      return;
    }
    this.closeLogoutBillingDialog();
    this.advanceLogoutBillingFlow();
  }

  handleLogoutLeaveBillingRunning() {
    this.closeLogoutBillingDialog();
    this.clearLogoutBillingState();
    this.performLogout();
  }

  async performLogout() {
    // Guards off first: the sign-out calls below may hit an already-ended session, and
    // that must not pop up the "sign in again" dialog.
    this.stopSessionTimers();
    let keycloakLogoutUrl = null;
    try {
      // Stop any running containers before logout
      await fetch(`${API_URL}/api/containers/stop`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        credentials: 'include'
      }).catch(err => console.log('Container cleanup on logout:', err.message));

      // Call logout API (this clears the cookie). Sessions from Keycloak redirect login
      // also get a logoutUrl that ends the Keycloak sign-in; we go there last.
      const res = await fetch(`${API_URL}/api/auth/logout`, {
        method: 'POST',
        credentials: 'include'
      });
      const data = await res.json().catch(() => null);
      keycloakLogoutUrl = typeof data?.logoutUrl === 'string' ? data.logoutUrl : null;
    } catch (err) {
      console.error('Logout error:', err);
    }

    // Clear state. While the browser heads to Keycloak's sign-out, show "Signing out"
    // rather than the sign-in screen (which would start a sign-in of its own).
    this._signingOut = Boolean(keycloakLogoutUrl);
    this.user = null;
    this.isAuthenticated = false;
    this.accessPending = false;
    this._navHistory = [];
    this._canGoBack = false;
    clearCachedUserPreferences();
    this.clearLogoutBillingState();

    // Stop inactivity timer
    this.stopSessionTimers();
    this._syncAuthThemeWatch();

    // Cleanup any running containers
    await this.cleanupContainer();

    // SlicerWeb's extensions and autosaved scenes live in this browser, not the account
    await clearSlicerWebStorage();

    // End the Keycloak sign-in too (shared workstations); Keycloak sends the browser
    // back to the app's start page afterwards.
    if (keycloakLogoutUrl) {
      window.location.assign(keycloakLogoutUrl);
    }
  }

  connectedCallback() {
    super.connectedCallback();
    installViewerActivityListeners();
    this._onNotificationOpen = (e) => this.handleNotificationOpen(e);
    this.addEventListener('notification-open', this._onNotificationOpen);
    this._onPendingRegistrations = () => { this.currentView = APP_VIEWS.ADMIN_REGISTRATIONS; this.syncViewToUrl(); };
    this.addEventListener('pending-registrations-request', this._onPendingRegistrations);
    this._onNavigateBack = () => this._handleNavigateBack();
    this.addEventListener('navigate-back', this._onNavigateBack);
    this._onProcedureModeRequest = () => this._openProcedureModeDialog();
    this.addEventListener('procedure-mode-request', this._onProcedureModeRequest);
    this._syncAuthThemeWatch();
    if (this.shareToken) {
      this.launchSharedViewer();
      return;
    }
    // Cleanup any existing containers when page loads
    if (this.isAuthenticated) {
      this.cleanupContainer();
    }

    // Don't cleanup on main page unload anymore - only when Trame window closes
  }

  disconnectedCallback() {
    if (this._onNotificationOpen) {
      this.removeEventListener('notification-open', this._onNotificationOpen);
    }
    if (this._onPendingRegistrations) {
      this.removeEventListener('pending-registrations-request', this._onPendingRegistrations);
    }
    if (this._onNavigateBack) {
      this.removeEventListener('navigate-back', this._onNavigateBack);
    }
    if (this._onPopState) {
      window.removeEventListener('popstate', this._onPopState);
    }
    this._stopAuthThemeWatch();
    this.stopSharedReplayPolling();
    super.disconnectedCallback();
  }

  _stopAuthThemeWatch() {
    if (this._unwatchSystemTheme) {
      this._unwatchSystemTheme();
      this._unwatchSystemTheme = null;
    }
  }

  /** Auth screens follow OS light/dark; signed-in UI uses account theme prefs. */
  _syncAuthThemeWatch() {
    this._stopAuthThemeWatch();
    // Don't start the OS watch until we know the outcome of the initial auth check.
    // Starting it before auth resolves overwrites localStorage with the OS scheme, which
    // then gets picked up by hydrateUserPreferencesFromUser and seeds the wrong theme.
    if (!this.isAuthenticated && this._authCheckDone) {
      this._unwatchSystemTheme = watchSystemColorScheme();
    }
  }

  async cleanupContainer() {
    if (!this.isAuthenticated) return;

    try {
      await fetch(`${API_URL}/api/containers/stop`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        credentials: 'include'
      });
      console.log("Cleaned up existing container");
    } catch (err) {
      // Ignore errors - container might not exist
    }
  }

  render() {
    if (this.shareToken) {
      if (this.shareLoading) {
        return html`<div class="auth-container">${t('share.loadingViewer')}</div>`;
      }
      if (this.shareError) {
        const requiresSignIn = this.shareErrorStatus === 403 && this.shareError.toLowerCase().includes('sign in');
        const signInUrl = `${window.location.pathname}${window.location.search}`;
        return html`
          <div class="auth-container">
            <status-card
              tone="error"
              title=${t('share.unableOpen')}
              .message=${this.shareError}
            >
              ${requiresSignIn ? html`
                <button
                  slot="actions"
                  class="primary"
                  @click=${() => { window.location.href = `${API_URL}/api/auth/login/start?returnTo=${encodeURIComponent(signInUrl)}`; }}
                >
                  Sign in and retry
                </button>
              ` : ''}
              <button
                slot="actions"
                @click=${() => this.launchSharedViewer()}
              >
                Try again
              </button>
              <button
                slot="actions"
                @click=${() => { window.location.href = '/'; }}
              >
                Back to app
              </button>
            </status-card>
          </div>
        `;
      }
      return html`
        <div class="header">
          <div class="user-info">
            <span class="user-name">${this.shareViewerKind === VIEWER_KINDS.SLICER_GUI
          ? t('share.simplifiedHeader', { file: this.shareFileName || t('share.fileFallback') })
          : t('share.readonlyHeader', { file: this.shareFileName || t('share.fileFallback') })}</span>
            ${this.shareReplayStatus ? html`<span style="margin-left:10px; color:#666; font-size:12px;">${this.shareReplayStatus}</span>` : ''}
          </div>
        </div>
        <iframe src="${this.shareIframeUrl}" @load=${this.handleSharedIframeLoad}></iframe>
      `;
    }

    // Signed out: Keycloak's sign-in page (login-form goes there unless it has a message).
    // Wait for the first session check, and don't start a sign-in while signing out.
    if (!this.isAuthenticated) {
      if (!this._authCheckDone) return html``;
      if (this._signingOut) {
        return html`<div class="auth-container"><status-card title=${t('auth.signingOut')}></status-card></div>`;
      }
      return html`
        <div class="auth-container">
          <login-form></login-form>
        </div>
      `;
    }

    // Approval gate: signed in, but a reviewer hasn't granted access yet
    if (this.accessPending) {
      return html`
        <div class="auth-container">
          <status-card
            title=${t('auth.pending.title')}
            .message=${t('auth.pending.message')}
          >
            <button slot="actions" class="primary" @click=${() => this.refreshUserProfile()}>
              ${t('auth.pending.checkAgain')}
            </button>
            <button slot="actions" @click=${() => this.performLogout()}>
              ${t('auth.pending.signOut')}
            </button>
          </status-card>
        </div>
      `;
    }

    // Show main app if authenticated
    return html`
      ${this._renderProcedureBanner()}
      ${this.currentView === APP_VIEWS.HOME ? html`
        <home-page
          .username=${userDisplayName(this.user)}
          .avatarUrl=${this.user?.avatarUrl || ''}
          .isOrgAdmin=${this.isOrgAdmin}
          .isRegistrationReviewer=${this.isRegistrationReviewer}
          @menu-selection-change=${this.handleProjectsMenuSelection}
          @settings-request=${this.openSettingsFlow}
          @logout-request=${this.handleLogout}
          @pending-registrations-request=${() => { this.currentView = APP_VIEWS.ADMIN_REGISTRATIONS; this.syncViewToUrl(); }}
        ></home-page>
      ` : ''}
      ${MY_FILES_VISIBLE && this.currentView === APP_VIEWS.FILES ? html`
        <file-manager
          .username=${userDisplayName(this.user)}
          .avatarUrl=${this.user?.avatarUrl || ''}
          .isOrgAdmin=${this.isOrgAdmin}
          .isRegistrationReviewer=${this.isRegistrationReviewer}
          @menu-selection-change=${this.handleProjectsMenuSelection}
          @settings-request=${this.openSettingsFlow}
          @logout-request=${this.handleLogout}
        ></file-manager>
      ` : ''}
      ${this.currentView === APP_VIEWS.PROJECTS ? html`
        <my-projects-landing-page
          .username=${userDisplayName(this.user)}
          .avatarUrl=${this.user?.avatarUrl || ''}
          @menu-selection-change=${this.handleProjectsMenuSelection}
          @project-selected=${this.openProjectReviewFlow}
          @settings-request=${this.openSettingsFlow}
          @logout-request=${this.handleLogout}
        ></my-projects-landing-page>
      ` : ''}
      ${this.currentView === APP_VIEWS.PROJECT_REVIEW ? html`
        <project-review-page
          .username=${userDisplayName(this.user)}
          .avatarUrl=${this.user?.avatarUrl || ''}
          .projectId=${this.selectedProjectId}
          @menu-selection-change=${this.handleProjectsMenuSelection}
          @settings-request=${this.openSettingsFlow}
          @logout-request=${this.handleLogout}
        ></project-review-page>
      ` : ''}
      ${this.currentView === APP_VIEWS.SETTINGS ? html`
        <user-settings-page
          .username=${userDisplayName(this.user)}
          .avatarUrl=${this.user?.avatarUrl || ''}
          .user=${this.user}
          .isOrgAdmin=${this.isOrgAdmin}
          .isRegistrationReviewer=${this.isRegistrationReviewer}
          @menu-selection-change=${this.handleProjectsMenuSelection}
          @settings-request=${this.openSettingsFlow}
          @logout-request=${this.handleLogout}
          @profile-updated=${this.handleProfileUpdated}
        ></user-settings-page>
      ` : ''}
      ${this.currentView === APP_VIEWS.ADMIN_REGISTRATIONS && this.isRegistrationReviewer ? html`
        <admin-registrations-page
          .username=${userDisplayName(this.user)}
          .avatarUrl=${this.user?.avatarUrl || ''}
          .isOrgAdmin=${this.isOrgAdmin}
          .canGoBack=${this._canGoBack}
          @menu-selection-change=${this.handleProjectsMenuSelection}
          @settings-request=${this.openSettingsFlow}
          @logout-request=${this.handleLogout}
        ></admin-registrations-page>
      ` : ''}
      ${this.currentView === APP_VIEWS.MY_GROUPS ? html`
        <admin-groups-page
          .username=${userDisplayName(this.user)}
          .avatarUrl=${this.user?.avatarUrl || ''}
          .isOrgAdmin=${this.isOrgAdmin}
          .currentKcSub=${this.keycloakSub || ''}
          .isRegistrationReviewer=${this.isRegistrationReviewer}
          @menu-selection-change=${this.handleProjectsMenuSelection}
          @settings-request=${this.openSettingsFlow}
          @logout-request=${this.handleLogout}
        ></admin-groups-page>
      ` : ''}
      ${this.currentView === APP_VIEWS.WORKFLOWS ? html`
        <workflows-page
          .username=${userDisplayName(this.user)}
          .avatarUrl=${this.user?.avatarUrl || ''}
          .isOrgAdmin=${this.isOrgAdmin}
          .isRegistrationReviewer=${this.isRegistrationReviewer}
          @menu-selection-change=${this.handleProjectsMenuSelection}
          @settings-request=${this.openSettingsFlow}
          @logout-request=${this.handleLogout}
        ></workflows-page>
      ` : ''}
      ${this.currentView === APP_VIEWS.CASES ? html`
        <cases-page
          .username=${userDisplayName(this.user)}
          .avatarUrl=${this.user?.avatarUrl || ''}
          .currentUserId=${this.user?.id || null}
          .currentKeycloakSub=${this.keycloakSub || null}
          .isOrgAdmin=${this.isOrgAdmin}
          .isRegistrationReviewer=${this.isRegistrationReviewer}
          @menu-selection-change=${this.handleProjectsMenuSelection}
          @settings-request=${this.openSettingsFlow}
          @logout-request=${this.handleLogout}
        ></cases-page>
      ` : ''}


      <app-dialog
        id="logout-billing-dialog"
        .title=${this.logoutBillingMode === 'transfer'
        ? t('gpu.billingStillActive')
        : t('gpu.stopBeforeLogout')}
        .lightDismiss=${false}
      >
        ${this.logoutBillingMode === 'transfer' && this.logoutTransferSession ? html`
          <div class="logout-billing-dialog">
            <p>
              You own GPU billing on
              <strong>${this.logoutTransferSession.projectName}</strong>.
              Other users are still active
              (${this.logoutTransferImpactNames || 'collaborators'}).
              Transfer ownership or stop billing before you log out.
            </p>
            ${this.logoutBillingAutoHint ? html`
              <p class="logout-billing-auto-hint">${this.logoutBillingAutoHint}</p>
            ` : ''}
            <div class="logout-billing-actions">
              <button
                class="secondary-button"
                type="button"
                ?disabled=${this.logoutBillingBusy}
                @click=${() => this.cancelLogoutBilling()}
              >
                Cancel
              </button>
              <button
                class="secondary-button"
                type="button"
                ?disabled=${this.logoutBillingBusy || !this.logoutTransferSession?.transferTarget}
                @click=${() => this.handleLogoutTransfer()}
              >
                ${this.logoutTransferLabel}
              </button>
              <button
                class="primary-button"
                type="button"
                ?disabled=${this.logoutBillingBusy}
                @click=${() => this.handleLogoutStopAnyway()}
              >
                ${this.logoutBillingBusy ? 'Working…' : 'Stop anyway'}
              </button>
            </div>
          </div>
        ` : ''}
        ${this.logoutBillingMode === 'sole' ? html`
          <div class="logout-billing-dialog">
            <p>
              You still own GPU billing on
              ${this.logoutSoleSessions.length === 1 ? 'this project' : 'these projects'}.
              Stop billing so the project isn’t charged after you leave, or log out and leave billing running.
            </p>
            ${this.logoutBillingAutoHint ? html`
              <p class="logout-billing-auto-hint">${this.logoutBillingAutoHint}</p>
            ` : ''}
            <ul class="logout-billing-sessions">
              ${this.logoutSoleSessions.map((session) => html`
                <li class="logout-billing-session">
                  <div>
                    <div class="logout-billing-session-name">${session.projectName}</div>
                    <div class="logout-billing-session-meta">
                      ${session.providerId || 'remote'} · billing active
                    </div>
                  </div>
                  <button
                    class="secondary-button"
                    type="button"
                    ?disabled=${this.logoutBillingBusy}
                    @click=${() => this.handleLogoutStopProject(session.projectId)}
                  >
                    Stop billing
                  </button>
                </li>
              `)}
            </ul>
            <div class="logout-billing-actions">
              <button
                class="secondary-button"
                type="button"
                ?disabled=${this.logoutBillingBusy}
                @click=${() => this.cancelLogoutBilling()}
              >
                Cancel
              </button>
              <button
                class="secondary-button"
                type="button"
                ?disabled=${this.logoutBillingBusy}
                @click=${() => this.handleLogoutLeaveBillingRunning()}
              >
                ${t('gpu.logOutWithoutStopping')}
              </button>
              <button
                class="primary-button"
                type="button"
                ?disabled=${this.logoutBillingBusy || !this.logoutSoleSessions.length}
                @click=${() => this.handleLogoutStopAllSole()}
              >
                ${this.logoutBillingBusy ? t('common.working') : t('gpu.stopAllAndLogOut')}
              </button>
            </div>
          </div>
        ` : ''}
      </app-dialog>

    `;
  }

  async launchSharedViewer() {
    if (!this.shareToken) return;
    this.shareLoading = true;
    this.shareError = '';
    this.shareErrorStatus = 0;

    try {
      const response = await fetch(`${API_URL}/api/share-links/${encodeURIComponent(this.shareToken)}/launch`, {
        credentials: 'include'
      });
      const data = await response.json();
      if (!response.ok) {
        this.shareErrorStatus = response.status;
        const backendMessage = data?.error?.message || data?.message || '';
        if (response.status === 404) {
          this.shareError = t('share.invalidExpired');
        } else if (response.status === 403 && backendMessage.toLowerCase().includes('sign in')) {
          this.shareError = t('share.restrictedSignIn');
        } else if (response.status === 403) {
          this.shareError = t('share.accessDenied');
        } else {
          this.shareError = backendMessage || t('share.failedOpen');
        }
        return;
      }

      this.shareFileName = data?.file?.title
        || data?.file?.displayTitle
        || data?.file?.originalName
        || 'Shared file';
      this.shareReplayStatus = '';
      this.shareViewerKind = data?.viewerKind === VIEWER_KINDS.SLICER_GUI
        ? VIEWER_KINDS.SLICER_GUI
        : VIEWER_KINDS.TRAME;

      if (this.shareViewerKind === VIEWER_KINDS.SLICER_GUI) {
        if (!data?.vncPath || !data?.sessionToken) {
          this.shareError = t('share.unableSimplified');
          return;
        }
        this.shareIframeUrl = buildSlicerGuiLoaderUrl({
          fileId: data.file?.id,
          fileName: this.shareFileName,
          vncPath: data.vncPath,
          sessionToken: data.sessionToken,
          seatId: data.seatId,
          shareToken: this.shareToken,
          simplified: true,
          embed: true,
          quick: data.sessionReused === true && data.sceneReloaded === false
        });
        return;
      }

      const url = data?.frontendUrl;
      if (!url) {
        this.shareError = t('share.unableViewer');
        return;
      }

      this.shareIframeUrl = url;
    } catch (err) {
      console.error('Shared viewer launch error:', err);
      this.shareError = t('share.failedLoad');
      this.shareErrorStatus = 0;
    } finally {
      this.shareLoading = false;
    }
  }

  async handleSharedIframeLoad() {
    if (!this.shareToken) return;
    if (this.shareViewerKind === VIEWER_KINDS.SLICER_GUI) return;
    this.startSharedReplayPolling();
  }

  startSharedReplayPolling() {
    if (!this.shareToken) return;
    this.stopSharedReplayPolling();
    this.shareReplayAttempts = 0;
    this.shareReplayInFlight = false;
    this.shareReplayStatus = t('share.applyingView');

    const scheduleNext = (delayMs) => {
      this.shareReplayPollTimer = setTimeout(() => {
        this.shareReplayPollTimer = null;
        tick();
      }, delayMs);
    };

    const tick = async () => {
      if (!this.shareToken) return;
      if (this.shareReplayInFlight) {
        scheduleNext(2000);
        return;
      }

      this.shareReplayInFlight = true;
      this.shareReplayAttempts += 1;
      try {
        const response = await fetch(`${API_URL}/api/share-links/${encodeURIComponent(this.shareToken)}/replay-view-state`, {
          method: 'POST'
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(data?.error?.message || data?.message || 'Replay request failed');
        }
        if (data?.applied) {
          this.shareReplayStatus = t('share.viewApplied');
          this.stopSharedReplayPolling();
          setTimeout(() => {
            if (this.shareReplayStatus === t('share.viewApplied')) this.shareReplayStatus = '';
          }, 3000);
          return;
        }

        if (this.shareReplayAttempts >= 24) {
          this.shareReplayStatus = data?.error || t('share.viewFailed');
          this.stopSharedReplayPolling();
        } else {
          this.shareReplayStatus = t('share.applyingProgress', { n: this.shareReplayAttempts });
          scheduleNext(5000);
        }
      } catch (err) {
        console.error('Shared replay error:', err);
        if (this.shareReplayAttempts >= 24) {
          this.shareReplayStatus = t('share.viewFailed');
          this.stopSharedReplayPolling();
        } else {
          this.shareReplayStatus = t('share.applyingProgress', { n: this.shareReplayAttempts });
          // Back off slightly more on transient failures.
          scheduleNext(7000);
        }
      } finally {
        this.shareReplayInFlight = false;
      }
    };

    // Start one request immediately, then schedule only after each response.
    tick();
  }

  stopSharedReplayPolling() {
    if (this.shareReplayPollTimer) {
      clearTimeout(this.shareReplayPollTimer);
      this.shareReplayPollTimer = null;
    }
    this.shareReplayInFlight = false;
  }
}

customElements.define('slicer-app', SlicerApp);
