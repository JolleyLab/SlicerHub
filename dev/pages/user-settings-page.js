import { LitElement, html } from 'lit-element';
import { userSettingsStyles } from './user-settings-page.styles.js';
import { stickyActionsStyles } from '../styles/stickyActions.js';
import { API_URL } from '../config.js';
import { t } from '../i18n/index.js';
import '../components/page-layout-template.js';
import '../components/theme-toggle.js';
import { openKeycloakPopup, continueInThisTab, takeInTabResult, showSignInPopup } from '../services/keycloakPopup.js';
import '../components/local-slicer-viewer-options.js';
import '../components/home-layout-settings.js';
import '../components/page-content-message.js';
import '../components/dropdown-select.js';
import '../components/info-tip.js';
import {
    getCachedUserPreferences,
    saveUserPreferences,
    ALL_ACTIVITY_CATEGORIES,
    normalizeActivityFilters,
    SLICERWEB_CHANNEL_CHOICES,
} from '../utils/userPreferences.js';
import { requestedSlicerWebChannel, resolveSlicerWebChannel } from '../services/features.js';

export class UserSettingsPage extends LitElement {
    static get styles() {
        return [stickyActionsStyles, userSettingsStyles];
    }

    static get properties() {
        return {
            username: { type: String },
            avatarUrl: { type: String },
            isOrgAdmin: { type: Boolean },
            isRegistrationReviewer: { type: Boolean },
            user: { type: Object },
            theme: { type: String },
            useFullSlicer: { type: Boolean },
            homeLayout: { type: Object },
            useSimplifiedViewer: { type: Boolean },
            slicerWebChannel: { type: String },
            notifyRegistrationApproval: { type: Boolean },
            findableByName: { type: Boolean },
            activityFilters: { type: Array },
            saveState: { type: String },
            saveStatusMessage: { type: String },
            _passwordBusy: { state: true },
            _passwordStatus: { state: true },
            errorMessage: { type: String },
            firstName: { type: String },
            lastName: { type: String },
            preferredName: { type: String },
            profileLinked: { type: Boolean },
            profileLoading: { type: Boolean },
            profileSaving: { type: Boolean },
            avatarUploading: { type: Boolean },
            avatarError: { type: String },
            _activeTab: { type: String },
            _prefsDirty: { type: Boolean },
            _updateCheck: { state: true }
        };
    }

    constructor() {
        super();
        this.username = t('common.guest');
        this.avatarUrl = '';
        this.user = null;
        this.errorMessage = '';
        this.saveState = 'idle';
        this.saveStatusMessage = '';
        this._passwordBusy = false;
        this._passwordStatus = null; // { state: 'saved'|'error', text }
        this.firstName = '';
        this.lastName = '';
        this.preferredName = '';
        this.profileLinked = false;
        this.profileLoading = true;
        this.profileSaving = false;
        this.avatarUploading = false;
        this.avatarError = '';
        this._activeTab = 'account';
        this._savedFirstName = '';
        this._savedLastName = '';
        this._savedPreferredName = '';
        this._prefsDirty = false;
        this._savedClearTimer = null;
        this._onBeforeUnload = (event) => this.handleBeforeUnload(event);
        const prefs = getCachedUserPreferences();
        this.theme = prefs.theme;
        this.useFullSlicer = prefs.useFullSlicer;
        this.homeLayout = prefs.homeLayout;
        this.useSimplifiedViewer = prefs.useSimplifiedViewer;
        this.slicerWebChannel = prefs.slicerWebChannel ?? 'default';
        this.notifyRegistrationApproval = prefs.notifyRegistrationApproval !== false;
        this.findableByName = prefs.findableByName !== false;
        this.activityFilters = prefs.activityFilters ?? null;
    }

    connectedCallback() {
        super.connectedCallback();
        // Back from changing the password in this tab (popup blocked): show how it went.
        const inTab = takeInTabResult('password');
        if (inTab) this._showPasswordResult(inTab);
        this.hydrateProfileFromUser(this.user);
        this.loadProfile();
        window.addEventListener('beforeunload', this._onBeforeUnload);
    }

    disconnectedCallback() {
        window.removeEventListener('beforeunload', this._onBeforeUnload);
        if (this._savedClearTimer) {
            clearTimeout(this._savedClearTimer);
            this._savedClearTimer = null;
        }
        super.disconnectedCallback();
    }

    updated(changed) {
        if (changed.has('user') && this.user && !this.isProfileDirty()) {
            this.hydrateProfileFromUser(this.user);
        }
    }

    hydrateProfileFromUser(user) {
        if (!user) return;
        if (user.firstName != null) this.firstName = String(user.firstName || '');
        if (user.lastName != null) this.lastName = String(user.lastName || '');
        if (user.preferredName != null) this.preferredName = String(user.preferredName || '');
        this._savedFirstName = this.firstName;
        this._savedLastName = this.lastName;
        this._savedPreferredName = this.preferredName;
    }

    setSavedProfileBaseline(firstName, lastName, preferredName = '') {
        this._savedFirstName = String(firstName || '').trim();
        this._savedLastName = String(lastName || '').trim();
        this._savedPreferredName = String(preferredName || '').trim();
        this.firstName = this._savedFirstName;
        this.lastName = this._savedLastName;
        this.preferredName = this._savedPreferredName;
    }

    isProfileDirty() {
        if (!this.profileLinked) return false;
        const first = String(this.firstName || '').trim();
        const last = String(this.lastName || '').trim();
        const preferred = String(this.preferredName || '').trim();
        return first !== this._savedFirstName || last !== this._savedLastName || preferred !== this._savedPreferredName;
    }

    /**
     * Used by slicer-app before leaving Settings (menu, back, logout).
     * @returns {boolean} true if navigation may proceed
     */
    isAnythingDirty() {
        return this.isProfileDirty() || this._prefsDirty;
    }

    confirmLeave() {
        if (!this.isAnythingDirty()) return true;
        return window.confirm(t('settings.unsavedWarning'));
    }

    handleBeforeUnload(event) {
        if (!this.isAnythingDirty()) return;
        event.preventDefault();
        event.returnValue = '';
    }

    async loadProfile() {
        this.profileLoading = true;
        this.profileState = 'idle';
        this.profileStatusMessage = '';
        try {
            const res = await fetch(`${API_URL}/api/auth/me`, {
                credentials: 'include',
                cache: 'no-store'
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.error?.message || data.message || t('settings.profileFailed'));
            }
            this.profileLinked = Boolean(data.identity?.keycloakLinked);
            const u = data.user || {};
            this.setSavedProfileBaseline(u.firstName || '', u.lastName || '', u.preferredName || '');
        } catch (err) {
            this.profileLinked = false;
            console.warn('Settings profile load skipped:', err.message || err);
        } finally {
            this.profileLoading = false;
        }
    }

    handleMenuSelectionChange(event) {
        if (!this.confirmLeave()) {
            event.stopPropagation();
            return;
        }
        this.dispatchEvent(new CustomEvent('menu-selection-change', {
            detail: event.detail,
            bubbles: true,
            composed: true
        }));
    }

    onProfileFieldInput(field, value) {
        this[field] = value;
    }

    async persist(patch) {
        try {
            const next = await saveUserPreferences(patch);
            this.theme = next.theme;
            this.useFullSlicer = next.useFullSlicer;
            this.homeLayout = next.homeLayout;
            this.useSimplifiedViewer = next.useSimplifiedViewer;
            this.slicerWebChannel = next.slicerWebChannel ?? 'default';
            this.notifyRegistrationApproval = next.notifyRegistrationApproval !== false;
            this.findableByName = next.findableByName !== false;
            this.activityFilters = next.activityFilters ?? null;
            this._prefsDirty = false;
        } catch (error) {
            this.saveState = 'error';
            this.saveStatusMessage = t('settings.saveFailed');
            this.errorMessage = error.message || t('settings.unableToSave');
            throw error;
        }
    }

    async handleSaveAll() {
        if (this.profileSaving) return;
        this.saveState = 'saving';
        this.saveStatusMessage = t('common.saving');
        this.errorMessage = '';
        try {
            const saves = [];
            if (this.isProfileDirty()) saves.push(this.handleProfileSave());
            if (this._prefsDirty) saves.push(this.persist({
                theme: this.theme,
                useFullSlicer: this.useFullSlicer,
                useSimplifiedViewer: this.useSimplifiedViewer,
                homeLayout: this.homeLayout,
                slicerWebChannel: this.slicerWebChannel,
                notifyRegistrationApproval: this.notifyRegistrationApproval,
                findableByName: this.findableByName,
                activityFilters: this.activityFilters,
            }));
            await Promise.all(saves);
            if (this.saveState !== 'error') {
                this.saveState = 'saved';
                this.saveStatusMessage = t('settings.saved');
                if (this._savedClearTimer) clearTimeout(this._savedClearTimer);
                this._savedClearTimer = setTimeout(() => {
                    if (this.saveState === 'saved') {
                        this.saveState = 'idle';
                        this.saveStatusMessage = '';
                    }
                    this._savedClearTimer = null;
                }, 2000);
            }
        } catch {
            // errors already set on saveState by persist/handleProfileSave
        }
    }

    handleThemeChange(event) {
        this.theme = event?.detail?.theme === 'dark' ? 'dark' : 'light';
        this._prefsDirty = true;
    }

    handleHomeLayoutChange(event) {
        this.homeLayout = event?.detail?.layout;
        this._prefsDirty = true;
    }

    handleActivityFilterChange(category, checked) {
        const current = Array.isArray(this.activityFilters)
            ? new Set(this.activityFilters)
            : new Set(ALL_ACTIVITY_CATEGORIES);
        if (checked) current.add(category); else current.delete(category);
        this.activityFilters = normalizeActivityFilters([...current]);
        this._prefsDirty = true;
    }

    isActivityCategoryEnabled(category) {
        if (!Array.isArray(this.activityFilters)) return true;
        return this.activityFilters.includes(category);
    }

    handleViewerOptionsChange(event) {
        const next = event?.detail || {};
        this.useFullSlicer = next.useFullSlicer === true;
        this.useSimplifiedViewer = next.useSimplifiedViewer === true;
        this._prefsDirty = true;
    }

    handleSlicerWebChannelChange(choice) {
        this.slicerWebChannel = choice;
        this._prefsDirty = true;
    }

    /** Ask the server to fetch a new build of the version this choice opens (anyone may). */
    async handleCheckForUpdates() {
        const channel = resolveSlicerWebChannel(this.slicerWebChannel);
        this._updateCheck = { busy: true, message: t('settings.slicerWebChecking') };
        const res = await fetch(`/api/slicerweb/check-update?channel=${channel}`, { method: 'POST', credentials: 'include' })
            .catch(() => null);
        const data = res?.ok ? await res.json().catch(() => null) : null;
        const message = !data ? t('settings.slicerWebCheckFailed')
            : data.updated ? t('settings.slicerWebUpdated')
            : t('settings.slicerWebUpToDate');
        this._updateCheck = { busy: false, message };
    }

    async handleProfileSave(e) {
        e?.preventDefault?.();
        if (!this.profileLinked || this.profileSaving) return;

        const firstName = String(this.firstName || '').trim();
        const lastName = String(this.lastName || '').trim();
        const preferredName = String(this.preferredName || '').trim().slice(0, 80);
        if (!firstName || !lastName) {
            this.saveState = 'error';
            this.saveStatusMessage = t('auth.changePassword.nameRequired');
            return;
        }

        this.profileSaving = true;
        try {
            const res = await fetch(`${API_URL}/api/auth/profile`, {
                method: 'PUT',
                credentials: 'include',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ firstName, lastName, preferredName })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                const serverMsg = data.error?.message || data.message || data.error;
                throw new Error(typeof serverMsg === 'string' ? serverMsg : t('settings.profileFailed'));
            }
            this.setSavedProfileBaseline(
                data.user?.firstName || firstName,
                data.user?.lastName || lastName,
                data.user?.preferredName ?? preferredName
            );
            this.dispatchEvent(new CustomEvent('profile-updated', {
                detail: { user: data.user },
                bubbles: true,
                composed: true
            }));
        } catch (err) {
            this.saveState = 'error';
            this.saveStatusMessage = err.message || t('settings.profileFailed');
            throw err;
        } finally {
            this.profileSaving = false;
        }
    }

    async handleAvatarFileChange(e) {
        const file = e.target.files?.[0];
        if (!file) return;
        e.target.value = '';
        this.avatarUploading = true;
        this.avatarError = '';
        try {
            const form = new FormData();
            form.append('avatar', file);
            const res = await fetch(`${API_URL}/api/auth/avatar`, {
                method: 'POST',
                credentials: 'include',
                body: form
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.error?.message || data.message || t('settings.avatarUploadFailed'));
            }
            this.avatarUrl = data.avatarUrl || '/api/auth/avatar';
            this.dispatchEvent(new CustomEvent('profile-updated', {
                detail: { user: { avatarUrl: this.avatarUrl } },
                bubbles: true,
                composed: true
            }));
        } catch (err) {
            this.avatarError = err.message || t('settings.avatarUploadFailed');
        } finally {
            this.avatarUploading = false;
        }
    }

    async handleAvatarRemove() {
        if (!this.avatarUrl || this.avatarUploading) return;
        this.avatarUploading = true;
        this.avatarError = '';
        try {
            const res = await fetch(`${API_URL}/api/auth/avatar`, {
                method: 'DELETE',
                credentials: 'include'
            });
            if (!res.ok) {
                const data = await res.json().catch(() => ({}));
                throw new Error(data.error?.message || data.message || t('settings.avatarRemoveFailed'));
            }
            this.avatarUrl = '';
            this.dispatchEvent(new CustomEvent('profile-updated', {
                detail: { user: { avatarUrl: null } },
                bubbles: true,
                composed: true
            }));
        } catch (err) {
            this.avatarError = err.message || t('settings.avatarRemoveFailed');
        } finally {
            this.avatarUploading = false;
        }
    }

    /**
     * Change the password on Keycloak's page, in a popup so this page stays as it is.
     * Keycloak asks for the current password first if the sign-in is over 5 minutes old.
     */
    async _changePassword() {
        this._passwordStatus = null;
        this._passwordBusy = true;
        const result = await openKeycloakPopup({ action: 'password' });
        this._passwordBusy = false;
        this._showPasswordResult(result);
    }

    _showPasswordResult(result) {
        if (result.code === 'popup_blocked') {
            this._passwordStatus = { state: 'error', text: t('auth.reauth.popupBlocked'), blocked: true };
        } else if (result.ok) {
            this._passwordStatus = { state: 'saved', text: t('auth.changePassword.changed') };
        } else if (result.code === 'login_action_cancelled' || result.code === 'popup_closed') {
            this._passwordStatus = { state: '', text: t('auth.changePassword.notChanged') };
        } else if (result.code === 'login_wrong_account') {
            this._passwordStatus = { state: 'error', text: t('auth.changePassword.wrongAccount') };
        } else {
            this._passwordStatus = { state: 'error', text: t('auth.changePassword.passwordFailed') };
        }
    }

    render() {
        const showProfile = !this.profileLoading && this.profileLinked;
        const tab = this._activeTab;

        return html`
            <page-layout-template
                .username=${this.username}
                .avatarUrl=${this.avatarUrl}
                .isOrgAdmin=${this.isOrgAdmin || false}
                .isRegistrationReviewer=${this.isRegistrationReviewer || false}
                selectedMenuKey=""
                homeLabel=${t('common.home')}
                pageTitle=${t('settings.title')}
                @menu-selection-change=${this.handleMenuSelectionChange}
            >
                ${this.errorMessage ? html`
                    <page-content-message
                        slot="content"
                        variant="error"
                        .message=${this.errorMessage}
                    ></page-content-message>
                ` : ''}

                <div slot="content" class="settings-stack">

                    <!-- Tab bar -->
                    <div class="tabs-bar" role="tablist" aria-label=${t('settings.title')}>
                        <button role="tab" class="tab-btn"
                            aria-selected=${tab === 'account' ? 'true' : 'false'}
                            @click=${() => { this._activeTab = 'account'; }}>
                            ${t('settings.tabAccount')}
                        </button>
                        <button role="tab" class="tab-btn"
                            aria-selected=${tab === 'appearance' ? 'true' : 'false'}
                            @click=${() => { this._activeTab = 'appearance'; }}>
                            ${t('settings.tabAppearance')}
                        </button>
                        <button role="tab" class="tab-btn"
                            aria-selected=${tab === 'viewer' ? 'true' : 'false'}
                            @click=${() => { this._activeTab = 'viewer'; }}>
                            ${t('settings.tabViewer')}
                        </button>
                    </div>

                    <!-- Account tab -->
                    ${tab === 'account' ? html`
                        ${this.profileLoading ? html`
                            <p class="section-description" style="padding:8px 0">${t('common.loading')}</p>
                        ` : showProfile ? html`
                            <section class="settings-section">
                                <div class="section-title-row">
                                    <h2 class="section-title">${t('settings.profile')}</h2>
                                    <info-tip .text=${t('settings.profileHint')}
                                        .label=${t('settings.profileInfo')}></info-tip>
                                </div>
                                <div class="profile-form">
                                    <div class="avatar-row">
                                        <div class="avatar-preview">
                                            ${this.avatarUrl
                        ? html`<img src=${this.avatarUrl} alt="" aria-hidden="true">`
                        : (this.firstName || this.username || '?').charAt(0).toUpperCase()}
                                        </div>
                                        <div>
                                            <div class="avatar-actions">
                                                <label class="small-button" style=${this.avatarUploading ? 'opacity:0.6;cursor:not-allowed;' : 'cursor:pointer;'}>
                                                    <input
                                                        type="file"
                                                        accept="image/*"
                                                        style="display:none"
                                                        ?disabled=${this.avatarUploading}
                                                        @change=${(e) => this.handleAvatarFileChange(e)}
                                                    >
                                                    ${this.avatarUploading ? t('settings.avatarUploading') : t('settings.avatarUpload')}
                                                </label>
                                                ${this.avatarUrl ? html`
                                                    <button type="button" class="small-button"
                                                        ?disabled=${this.avatarUploading}
                                                        @click=${() => this.handleAvatarRemove()}
                                                    >${t('settings.avatarRemove')}</button>
                                                ` : ''}
                                            </div>
                                            <p class="avatar-hint">${t('settings.avatarVisibility')}</p>
                                            ${this.avatarError ? html`<p class="avatar-error">${this.avatarError}</p>` : ''}
                                        </div>
                                    </div>
                                    <div class="name-row">
                                        <div class="form-group">
                                            <label for="settings-firstName">${t('settings.firstName')}</label>
                                            <input id="settings-firstName" type="text" autocomplete="given-name"
                                                .value=${this.firstName}
                                                ?disabled=${this.profileSaving}
                                                @input=${(e) => this.onProfileFieldInput('firstName', e.target.value)} />
                                        </div>
                                        <div class="form-group">
                                            <label for="settings-lastName">${t('settings.lastName')}</label>
                                            <input id="settings-lastName" type="text" autocomplete="family-name"
                                                .value=${this.lastName}
                                                ?disabled=${this.profileSaving}
                                                @input=${(e) => this.onProfileFieldInput('lastName', e.target.value)} />
                                        </div>
                                    </div>
                                    <div class="form-group">
                                        <label for="settings-preferredName">
                                            ${t('settings.preferredName')}
                                            <span class="field-hint-icon" title=${t('settings.preferredNameHint')} aria-label=${t('settings.preferredNameHint')}>ⓘ</span>
                                        </label>
                                        <input id="settings-preferredName" type="text" autocomplete="nickname"
                                            maxlength="80"
                                            placeholder="e.g. Dr. Jane Smith"
                                            .value=${this.preferredName}
                                            ?disabled=${this.profileSaving}
                                            @input=${(e) => this.onProfileFieldInput('preferredName', e.target.value)} />
                                    </div>
                                    <label class="checkbox-row">
                                        <input type="checkbox"
                                            .checked=${this.findableByName}
                                            @change=${(e) => { this.findableByName = e.target.checked; this._prefsDirty = true; }} />
                                        <span>
                                            ${t('settings.findableByName')}
                                            <span class="section-description" style="display:block;margin-top:2px">
                                                ${t('settings.findableByNameHint')}
                                            </span>
                                        </span>
                                    </label>
                                </div>
                            </section>

                            <section class="settings-section">
                                <h2 class="section-title">${t('settings.security')}</h2>
                                <p class="section-description">${t('settings.securityHint')}</p>
                                <button type="button" class="btn-save-profile"
                                    @click=${() => (this._passwordBusy ? showSignInPopup() : this._changePassword())}>
                                    ${this._passwordBusy ? t('auth.changePassword.showPopup') : t('auth.changePassword.settingsTitle')}
                                </button>
                                <span class="save-status" data-state=${this._passwordStatus?.state || ''} aria-live="polite">
                                    ${this._passwordBusy ? t('auth.changePassword.waiting') : this._passwordStatus?.text || ''}
                                </span>
                                ${this._passwordStatus?.blocked ? html`
                                    <button type="button" class="btn-save-profile"
                                        @click=${() => continueInThisTab({ action: 'password' }, 'password')}>
                                        ${t('auth.reauth.continueInTab')}
                                    </button>
                                ` : ''}
                            </section>

                            <section class="settings-section">
                                <h2 class="section-title">${t('settings.notifications')}</h2>
                                <p class="section-description">${t('settings.notificationsHint')}</p>
                                <label class="checkbox-row">
                                    <input type="checkbox"
                                        .checked=${this.notifyRegistrationApproval}
                                        @change=${(e) => { this.notifyRegistrationApproval = e.target.checked; this._prefsDirty = true; }} />
                                    <span>
                                        ${t('settings.notifyRegistrationApproval')}
                                        <span class="section-description" style="display:block;margin-top:2px">
                                            ${t('settings.notifyRegistrationApprovalHint')}
                                        </span>
                                    </span>
                                </label>
                            </section>
                        ` : ''}
                    ` : ''}

                    <!-- Appearance tab -->
                    ${tab === 'appearance' ? html`
                        <section class="settings-section">
                            <h2 class="section-title">${t('settings.appearance')}</h2>
                            <p class="section-description">${t('settings.appearanceHint')}</p>
                            <theme-toggle
                                .theme=${this.theme}
                                @theme-change=${(e) => this.handleThemeChange(e)}
                            ></theme-toggle>
                        </section>

                        <section class="settings-section">
                            <h2 class="section-title">${t('homeLayout.title')}</h2>
                            <!-- Phones get a note in place of the settings (CSS shows one or the other). -->
                            <p class="section-description home-layout-wide">${t('homeLayout.description')}</p>
                            <home-layout-settings
                                class="home-layout-wide"
                                .layout=${this.homeLayout}
                                @layout-change=${(e) => this.handleHomeLayoutChange(e)}
                            ></home-layout-settings>
                            <p class="section-description home-layout-phone">${t('homeLayout.phoneUnavailable')}</p>
                        </section>

                        <section class="settings-section">
                            <h2 class="section-title">${t('settings.activityFeed')}</h2>
                            <p class="section-description">${t('settings.activityFeedHint')}</p>
                            ${ALL_ACTIVITY_CATEGORIES.map(cat => html`
                                <label class="checkbox-row">
                                    <input type="checkbox"
                                        .checked=${this.isActivityCategoryEnabled(cat)}
                                        @change=${(e) => this.handleActivityFilterChange(cat, e.target.checked)} />
                                    <span>${t(`settings.activityCategory.${cat}`)}</span>
                                </label>
                            `)}
                        </section>
                    ` : ''}

                    <!-- Viewer tab -->
                    ${tab === 'viewer' ? html`
                        <section class="settings-section">
                            <h2 class="section-title">${t('settings.localViewer')}</h2>
                            <p class="section-description">${t('settings.localViewerHintFull')}</p>
                            <local-slicer-viewer-options
                                .useFullSlicer=${this.useFullSlicer}
                                .useSimplifiedViewer=${this.useSimplifiedViewer}
                                @options-change=${(e) => this.handleViewerOptionsChange(e)}
                            ></local-slicer-viewer-options>
                        </section>

                        <section class="settings-section">
                            <h2 class="section-title">${t('settings.slicerWebChannel')}</h2>
                            <p class="section-description">${t('settings.slicerWebChannelHint')}</p>
                            <div class="select-row">
                                <dropdown-select
                                    .value=${this.slicerWebChannel}
                                    .options=${SLICERWEB_CHANNEL_CHOICES.map((value) => ({
                                        value,
                                        label: value === 'default'
                                            ? t('settings.slicerWebChannelOption.defaultCurrently', {
                                                channel: t(`settings.slicerWebChannelOption.${requestedSlicerWebChannel('default')}`)
                                            })
                                            : t(`settings.slicerWebChannelOption.${value}`)
                                    }))}
                                    aria-label=${t('settings.slicerWebChannel')}
                                    @change=${(e) => this.handleSlicerWebChannelChange(e.target.value)}
                                ></dropdown-select>
                                ${resolveSlicerWebChannel(this.slicerWebChannel) === 'latest' ? html`
                                    <info-tip .text=${t('settings.slicerWebLatestWarning')}
                                        .label=${t('settings.slicerWebLatestInfo')}></info-tip>
                                ` : ''}
                            </div>
                            ${requestedSlicerWebChannel(this.slicerWebChannel) !== resolveSlicerWebChannel(this.slicerWebChannel) ? html`
                                <p class="section-description warning-text">${t('settings.slicerWebLatestUnavailable')}</p>
                            ` : ''}
                            <div class="select-row">
                                <button type="button" class="small-button" ?disabled=${this._updateCheck?.busy}
                                    @click=${() => this.handleCheckForUpdates()}>
                                    ${t('settings.slicerWebCheckUpdates')}
                                </button>
                                <span class="section-description" role="status">${this._updateCheck?.message ?? ''}</span>
                            </div>
                        </section>
                    ` : ''}

                    <!-- Unified save bar -->
                    <div class="settings-save-bar is-sticky">
                        <span class="save-status" data-state=${this.saveState} aria-live="polite">
                            ${this.saveStatusMessage}
                        </span>
                        <button type="button" class="btn-save-profile"
                            ?disabled=${!this.isAnythingDirty() || this.profileSaving}
                            @click=${() => this.handleSaveAll()}>
                            ${this.profileSaving ? t('settings.savingProfile') : t('settings.saveChanges')}
                        </button>
                    </div>

                </div>
            </page-layout-template>
        `;
    }
}

customElements.define('user-settings-page', UserSettingsPage);
