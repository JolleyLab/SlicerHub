import { LitElement, html } from 'lit-element';
import { appShellStyles } from './app-shell.styles.js';
import { buttonStyles } from './styles/buttons.js';
import { API_URL } from './config.js';
import { t } from './i18n/index.js';
import {
  APP_VIEWS,
  DEFAULT_APP_VIEW,
  readAppViewFromUrl,
  writeAppViewToUrl
} from './components/app-views.js';
import { loadAppFeatures } from './services/features.js';
import { setReauthHandler, clearReauthHandler } from './services/reauth.js';
import { installAuthFetch, uninstallAuthFetch } from './services/authFetch.js';
import { startActivityTracking, stopActivityTracking, setIdleExempt, markActive, recheckIdleIn } from './services/sessionActivity.js';
import { getSessionState, setSessionState } from './services/sessionState.js';
import './components/session-reauth-dialog.js';
import './components/procedure-mode-dialog.js';
import { noteSignOutReason } from './auth/login-form.js';
import { takeInTabResult } from './services/keycloakPopup.js';
import './pages/admin-registrations-page.js';
import './pages/admin-groups-page.js';
import './pages/admin-subjects-page.js';
import './components/status-card.js';
import './pages/user-settings-page.js';
import './pages/cases-page.js';
import './pages/workflows-page.js';
import './pages/home-page.js';
import {
  installViewerActivityListeners,
  setViewerIdleMs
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
  [APP_VIEWS.CASES]: 'cases-page',
  [APP_VIEWS.SETTINGS]: 'user-settings-page',
  [APP_VIEWS.WORKFLOWS]: 'workflows-page',
});

/** Side-menu keys that simply open a page (no case or other state to carry). */
const PLAIN_MENU_VIEWS = Object.freeze({
  'admin-registrations': APP_VIEWS.ADMIN_REGISTRATIONS,
  'admin-subjects': APP_VIEWS.ADMIN_SUBJECTS,
  'my-groups': APP_VIEWS.MY_GROUPS,
  workflows: APP_VIEWS.WORKFLOWS,
});

const MINUTE_MS = 60 * 1000;
/**
 * Full Slicer's idle close comes this long before the session's idle sign-out (whose clock can
 * run up to a minute ahead, as use is reported once a minute), so its save of unsaved changes
 * is made while still signed in.
 */
const VIEWER_IDLE_LEAD_MS = 2 * MINUTE_MS;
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
    return [buttonStyles, appShellStyles];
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
      // false until the first /api/auth/me answers: the sign-in screen goes straight to
      // Keycloak, so it must not appear for someone who is already signed in.
      _authCheckDone:      { type: Boolean },
      isOrgAdmin: { type: Boolean },
      isRegistrationReviewer: { type: Boolean },
      keycloakSub:            { type: String },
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
    this.inactivityTimeout = null;
    this._dropRetiredLinkParams();
    this._canGoBack = false;
    this._navHistory = [];
    this._navigatingBack = false;
    this._authCheckDone = false;
    this._onPopState = () => this.handlePopState();

    this.initializeAppView();
    this.checkExistingSession();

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
  }

  /**
   * True if leaving the current view is allowed: asks its page (confirmLeave) when it is one that
   * can hold unsaved work — Settings, a workflow form, or Full Slicer on a case.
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
    this.currentView = readAppViewFromUrl().currentView || DEFAULT_APP_VIEW;
    if (writeBack) {
      this.syncViewToUrl();
    }
  }

  syncViewToUrl({ replace = true, clearDeepLink = false } = {}) {
    writeAppViewToUrl({
      currentView: this.currentView,
      replace,
      clearDeepLink
    });
  }


  /**
   * Links that no longer do anything are dropped, so the person lands on the normal app:
   * emails sent before sign-up, reset and invites moved to Keycloak (?register= ?reset=
   * ?invite= ?kc-invite=), My Files share links (?share=, all expired) and My Projects
   * pages (?projectId=).
   */
  _dropRetiredLinkParams() {
    const url = new URL(window.location.href);
    const retired = ['register', 'reset', 'invite', 'kc-invite', 'share', 'projectId'].filter((k) => url.searchParams.has(k));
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
        setSessionState({ canManageSubjects: data.canManageSubjects === true });
        this.keycloakSub = data.keycloakSub || null;
        await hydrateUserPreferencesFromUser(this.user);
        this.startInactivityTimer();
        // Back from starting procedure mode in this tab (popup blocked): on success the banner
        // shows; otherwise reopen the dialog with the reason.
        const procedure = takeInTabResult('procedure');
        if (procedure && !procedure.ok) this._openProcedureModeDialog({ failureCode: procedure.code });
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
      if (typeof data.canManageSubjects === 'boolean') setSessionState({ canManageSubjects: data.canManageSubjects });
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
    this.currentView = APP_VIEWS.CASES;
    const url = new URL(window.location.href);
    url.searchParams.set('view', 'cases');
    url.searchParams.set('case', String(caseId));
    url.searchParams.delete('subject'); // another view's (Subjects admin), or a case-list filter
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
    this.currentView = APP_VIEWS.SETTINGS;
    this.syncViewToUrl();
  }

  handleMenuSelection(e) {
    if (!this.confirmLeaveCurrentView()) return;
    const selectedKey = e.detail?.selectedKey;
    if (selectedKey === 'home') {
      this.currentView = APP_VIEWS.HOME;
      this.syncViewToUrl();
      return;
    }
    const plainView = PLAIN_MENU_VIEWS[selectedKey];
    if (plainView) {
      this.currentView = plainView;
      this.syncViewToUrl();
      return;
    }
    if (selectedKey === 'cases') {
      this.currentView = APP_VIEWS.CASES;
      const caseId = e.detail?.caseId ? String(e.detail.caseId).trim() : '';
      if (caseId) {
        const url = new URL(window.location.href);
        url.searchParams.set('view', 'cases');
        url.searchParams.set('case', caseId);
        url.searchParams.delete('subject'); // another view's (Subjects admin), or a case-list filter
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
   * Session guards while signed in (docs/auth.md, "Sessions"):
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
    const idleMinutes = this._sessionInfo?.idleMinutes || 30;
    startActivityTracking({ idleMinutes, onIdle: () => this._handleIdle() });
    setViewerIdleMs(Math.max(MINUTE_MS, idleMinutes * MINUTE_MS - VIEWER_IDLE_LEAD_MS));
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
    this.performLogout({ quiet: true }).finally(() => { this._procedureEnding = false; });
  }

  _openProcedureModeDialog({ failureCode = null } = {}) {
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
    if (failureCode) dialog.showFailure(failureCode);
    else dialog.open();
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

  /** Explicit logout (menu button). */
  async handleLogout() {
    if (!this.confirmLeaveCurrentView()) return;
    if (hasActiveUploads() && !confirm(t('uploads.confirmLogout'))) return;
    await this.performLogout();
  }

  /**
   * Sign out once: a second click (or idle / procedure end) while signing out does nothing.
   * quiet (procedure mode ran out, nobody chose to sign out): end the Keycloak sign-in through
   * Keycloak only when it won't ask "Do you want to log out?" (we still have the ID token, e.g.
   * the page was awake). Otherwise the server ends it: at sign-out, or in the expired-session
   * cleanup if the page slept past the end.
   */
  async performLogout({ quiet = false } = {}) {
    if (this._loggingOut) return;
    this._loggingOut = true;
    try {
      await this._signOut({ quiet });
    } finally {
      this._loggingOut = false;
    }
  }

  async _signOut({ quiet = false } = {}) {
    // Guards off first: the sign-out calls below may hit an already-ended session, and
    // that must not pop up the "sign in again" dialog.
    this.stopSessionTimers();
    let keycloakLogoutUrl = null;
    try {
      // Call logout API (this clears the cookie). Sessions from Keycloak redirect login
      // also get a logoutUrl that ends the Keycloak sign-in; we go there last.
      const res = await fetch(`${API_URL}/api/auth/logout`, {
        method: 'POST',
        credentials: 'include'
      });
      const data = await res.json().catch(() => null);
      const url = typeof data?.logoutUrl === 'string' ? data.logoutUrl : null;
      keycloakLogoutUrl = quiet && data?.logoutAsksFirst === true ? null : url;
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

    // Stop inactivity timer
    this.stopSessionTimers();
    this._syncAuthThemeWatch();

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
    this._onSubjectsAdmin = () => {
      if (!this.confirmLeaveCurrentView()) return;
      this.currentView = APP_VIEWS.ADMIN_SUBJECTS;
      this.syncViewToUrl({ clearDeepLink: true });
    };
    this.addEventListener('subjects-admin-request', this._onSubjectsAdmin);
    this._onNavigateBack = () => this._handleNavigateBack();
    this.addEventListener('navigate-back', this._onNavigateBack);
    this._onProcedureModeRequest = () => this._openProcedureModeDialog();
    this.addEventListener('procedure-mode-request', this._onProcedureModeRequest);
    this._syncAuthThemeWatch();
  }

  disconnectedCallback() {
    if (this._onNotificationOpen) {
      this.removeEventListener('notification-open', this._onNotificationOpen);
    }
    if (this._onPendingRegistrations) {
      this.removeEventListener('pending-registrations-request', this._onPendingRegistrations);
      this.removeEventListener('subjects-admin-request', this._onSubjectsAdmin);
    }
    if (this._onNavigateBack) {
      this.removeEventListener('navigate-back', this._onNavigateBack);
    }
    if (this._onPopState) {
      window.removeEventListener('popstate', this._onPopState);
    }
    this._stopAuthThemeWatch();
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

  render() {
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
          @menu-selection-change=${this.handleMenuSelection}
          @settings-request=${this.openSettingsFlow}
          @logout-request=${this.handleLogout}
          @pending-registrations-request=${() => { this.currentView = APP_VIEWS.ADMIN_REGISTRATIONS; this.syncViewToUrl(); }}
        ></home-page>
      ` : ''}
      ${this.currentView === APP_VIEWS.SETTINGS ? html`
        <user-settings-page
          .username=${userDisplayName(this.user)}
          .avatarUrl=${this.user?.avatarUrl || ''}
          .user=${this.user}
          .isOrgAdmin=${this.isOrgAdmin}
          .isRegistrationReviewer=${this.isRegistrationReviewer}
          @menu-selection-change=${this.handleMenuSelection}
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
          @menu-selection-change=${this.handleMenuSelection}
          @settings-request=${this.openSettingsFlow}
          @logout-request=${this.handleLogout}
        ></admin-registrations-page>
      ` : ''}
      ${this.currentView === APP_VIEWS.ADMIN_SUBJECTS && getSessionState().canManageSubjects ? html`
        <admin-subjects-page
          .username=${userDisplayName(this.user)}
          .avatarUrl=${this.user?.avatarUrl || ''}
          .isOrgAdmin=${this.isOrgAdmin}
          .isRegistrationReviewer=${this.isRegistrationReviewer}
          .canGoBack=${this._canGoBack}
          @menu-selection-change=${this.handleMenuSelection}
          @settings-request=${this.openSettingsFlow}
          @logout-request=${this.handleLogout}
        ></admin-subjects-page>
      ` : ''}
      ${this.currentView === APP_VIEWS.MY_GROUPS ? html`
        <admin-groups-page
          .username=${userDisplayName(this.user)}
          .avatarUrl=${this.user?.avatarUrl || ''}
          .isOrgAdmin=${this.isOrgAdmin}
          .currentKcSub=${this.keycloakSub || ''}
          .isRegistrationReviewer=${this.isRegistrationReviewer}
          @menu-selection-change=${this.handleMenuSelection}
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
          @menu-selection-change=${this.handleMenuSelection}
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
          @menu-selection-change=${this.handleMenuSelection}
          @settings-request=${this.openSettingsFlow}
          @logout-request=${this.handleLogout}
        ></cases-page>
      ` : ''}



    `;
  }
}

customElements.define('slicer-app', SlicerApp);
