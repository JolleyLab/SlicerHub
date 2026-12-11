import { LitElement, html, css } from 'lit-element';
import { t } from '../i18n/index.js';
import '../components/page-layout-template.js';
import '../components/page-content-message.js';
import '../components/subject-finder.js';
import '../components/subject-merge.js';
import { panelStyles } from '../styles/panel.js';
import { buttonStyles } from '../styles/buttons.js';
import { visuallyHiddenStyles } from '../styles/visuallyHidden.js';
import { getSubject, listAdminSubjects } from '../services/subjects.js';
import { APP_VIEWS, readAppViewFromUrl, updateUrlParams } from '../components/app-views.js';

const formatDate = (value) => (value ? new Date(value).toLocaleDateString() : '');

/** The list's filters and orders, as the server names them (GET /api/admin/subjects). */
const STATUSES = Object.freeze([
    ['active', 'subjectAdmin.statusActive'], ['empty', 'subjectAdmin.statusEmpty'],
    ['merged', 'subjectAdmin.statusMerged'], ['all', 'subjectAdmin.statusAll'],
]);
const SORTS = Object.freeze([['recent', 'subjectAdmin.sortRecent'], ['code', 'subjectAdmin.sortCode']]);

/**
 * Subjects admin (site admins: the server's canManageSubjects): find any subject by code (an old,
 * merged code finds the one it leads to), or pick one from the list of all of them (codes and
 * counts only: no case titles until one is picked); see all its cases, and merge duplicates. Kept
 * out of the case list: merging is rare and changes things for everyone with the code. The subject
 * on show is in the URL (?subject=), and Back / Forward follow it.
 */
export class AdminSubjectsPage extends LitElement {
    static get properties() {
        return {
            username: { type: String },
            avatarUrl: { type: String },
            isOrgAdmin: { type: Boolean },
            isRegistrationReviewer: { type: Boolean },
            canGoBack: { type: Boolean },
            /** { id, subject, cases } once loaded; null while finding one. */
            _data: { state: true },
            _loadingId: { state: true },
            _error: { state: true },
            _notice: { state: true },
            /** Said by the page's one live region (always on the page, so screen readers hear changes). */
            _announce: { state: true },
            /** The list of all subjects: { rows, total, hasMore, page, loading, error }. */
            _list: { state: true },
            _status: { state: true },
            _sort: { state: true },
        };
    }

    static get styles() {
        return [panelStyles, buttonStyles, visuallyHiddenStyles, css`
            .section { max-width: 720px; padding: 16px; display: grid; gap: 14px; }
            .intro, .notice { margin: 0; color: var(--color-text-secondary); line-height: 1.4; }
            .notice { color: var(--color-text-primary); }
            .head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
            .head h2 { margin: 0; font-size: 1.05rem; color: var(--color-text-primary); }
            .head h2:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; border-radius: 2px; }
            .head .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-left: auto; }
            .code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
            h3 { margin: 0; font-size: 0.9rem; color: var(--color-text-secondary); }
            ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
            li { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; }
            .case-link {
                border: none; background: none; padding: 0; font: inherit; text-align: left; cursor: pointer;
                color: var(--color-focus); text-decoration: underline; text-underline-offset: 3px;
            }
            .case-link:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; border-radius: 2px; }
            .meta { font-size: 0.85rem; color: var(--color-text-secondary); }
            .list-head { display: flex; flex-wrap: wrap; align-items: end; gap: 8px 16px; }
            .list-head h2 { margin: 0 auto 0 0; font-size: 1rem; color: var(--color-text-primary); }
            .list-head label { display: grid; gap: 4px; font-size: 0.8rem; color: var(--color-text-secondary); }
            select {
                font: inherit; font-size: 0.85rem; padding: 5px 8px; border-radius: var(--radius-sm, 4px);
                border: 1px solid var(--color-control-border); background: var(--color-background); color: var(--color-text-primary);
            }
            table { width: 100%; border-collapse: collapse; font-size: 0.9rem; }
            th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid var(--color-border); color: var(--color-text-primary); }
            th { font-size: 0.78rem; font-weight: 600; color: var(--color-text-secondary); }
            td.num { font-variant-numeric: tabular-nums; }
            .list-foot { display: flex; align-items: center; gap: 12px; }
            .quiet-button[aria-disabled='true'] { opacity: 0.6; cursor: default; }
            #list-count:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; border-radius: 2px; }
        `];
    }

    constructor() {
        super();
        this.username = '';
        this.avatarUrl = '';
        this.isOrgAdmin = false;
        this.isRegistrationReviewer = false;
        this.canGoBack = false;
        this._data = null;
        this._loadingId = '';
        this._error = '';
        this._notice = '';
        this._announce = '';
        this._list = null;
        this._status = 'active';
        this._sort = 'recent';
    }

    connectedCallback() {
        super.connectedCallback();
        const id = this._subjectInUrl();
        if (id) this._show(id, { replace: true, focus: false });
        else this._loadList();
        // Back / Forward between a subject and the list stay on this page: follow the URL.
        this._onPopState = () => {
            if (readAppViewFromUrl().currentView !== APP_VIEWS.ADMIN_SUBJECTS) return;
            const inUrl = this._subjectInUrl();
            if (inUrl && inUrl !== this._data?.id) this._show(inUrl, { replace: true });
            else if (!inUrl && (this._data || this._loadingId)) this._findAnother();
        };
        window.addEventListener('popstate', this._onPopState);
    }

    disconnectedCallback() {
        window.removeEventListener('popstate', this._onPopState);
        super.disconnectedCallback();
    }

    _subjectInUrl() {
        return new URLSearchParams(location.search).get('subject') || '';
    }

    /** The list's first page (`more`: the next one, added to it; `announce`: say the new count). */
    async _loadList({ more = false, announce = false } = {}) {
        const page = more ? (this._list?.page ?? 0) + 1 : 1;
        const query = { status: this._status, sort: this._sort, page };
        const rows = more ? this._list?.rows ?? [] : [];
        const hasMore = more && !!this._list?.hasMore;
        this._list = { ...(this._list || {}), rows, hasMore, page: page - 1, loading: true, error: '' };
        try {
            const data = await listAdminSubjects(query);
            if (query.status !== this._status || query.sort !== this._sort) return;
            this._list = { rows: [...rows, ...data.subjects], total: data.total, hasMore: data.hasMore, page, loading: false, error: '' };
            // The last page: Load more goes away, so focus the count beside it (which reads it out);
            // otherwise say the new count.
            if (more && !data.hasMore) this.updateComplete.then(() => this.renderRoot.querySelector('#list-count')?.focus());
            else if (more || announce) this._announce = t('subjectAdmin.listCount', { shown: this._list.rows.length, total: data.total });
        } catch (err) {
            if (query.status !== this._status || query.sort !== this._sort) return;
            this._list = { ...this._list, loading: false, error: err.message || t('subjectAdmin.listFailed') };
        }
    }

    /** A new status or order: the list is replaced, so say what it now holds. */
    _setListOption(key, value) {
        this[key] = value;
        this._loadList({ announce: true });
    }

    /**
     * Show subject `id` (an old, merged id shows where it leads), then focus its heading: the
     * control used to get here is gone (`focus` false on first load, where nothing was used).
     */
    async _show(id, { replace = false, focus = true } = {}) {
        this._loadingId = String(id);
        this._error = '';
        this._notice = '';
        this._announce = t('subjectAdmin.loading');
        // Never show one subject (and its Merge) under another's URL, even while loading.
        if (this._data?.id !== String(id)) this._data = null;
        try {
            const { subject, cases } = await getSubject(id);
            if (this._loadingId !== String(id)) return;
            this._data = { id: String(subject.id), subject, cases };
            this._announce = '';
            updateUrlParams({ subject: subject.id }, { replace });
            if (focus) this.updateComplete.then(() => this.renderRoot.querySelector('#subject-heading')?.focus());
        } catch (err) {
            if (this._loadingId === String(id)) {
                // Back to the search and list, with the error: nothing of another subject stays up.
                this._data = null;
                this._error = err.message || t('subjectAdmin.loadFailed');
                this._announce = '';
                if (!this._list) this._loadList();
            }
        } finally {
            if (this._loadingId === String(id)) this._loadingId = '';
        }
    }

    _findAnother() {
        this._data = null;
        this._loadingId = '';
        this._error = '';
        this._notice = '';
        this._announce = '';
        updateUrlParams({ subject: null });
        this._loadList();
        this.updateComplete.then(() => this.renderRoot.querySelector('subject-finder')?.focusInput());
    }

    _merged({ from, into }) {
        const notice = t('subjects.merged', { from: from.code, to: into.code });
        // Replace: the old subject's entry would only lead back here (its id now resolves to this).
        // Focus moves to the subject's heading: the dialog's button that had it is gone.
        this._show(into.id, { replace: true }).then(() => {
            if (this._data?.id !== String(into.id)) return;
            this._notice = notice;
            this._announce = notice;
        });
    }

    _openCase(caseId) {
        this.dispatchEvent(new CustomEvent('menu-selection-change', {
            detail: { selectedKey: 'cases', caseId: String(caseId) },
            bubbles: true,
            composed: true,
        }));
    }

    _forward(e) {
        this.dispatchEvent(new CustomEvent('menu-selection-change', { detail: e.detail, bubbles: true, composed: true }));
    }

    _renderSubject() {
        const { subject, cases } = this._data;
        const movable = cases.filter((c) => c.canChangeSubject === true).length;
        return html`
            <div class="head">
                <h2 id="subject-heading" tabindex="-1">${t('subjects.label')} <span class="code">${subject.code}</span></h2>
                <div class="actions">
                    <button class="quiet-button" type="button" @click=${() => this._findAnother()}>${t('subjectAdmin.findAnother')}</button>
                    ${movable ? html`
                        <button class="quiet-button" type="button" @click=${() => this.renderRoot.querySelector('subject-merge')?.open()}>
                            ${t('subjects.mergeButton')}
                        </button>` : ''}
                </div>
            </div>
            ${this._notice ? html`<p class="notice">${this._notice}</p>` : ''}
            <h3>${t('subjectAdmin.cases')}</h3>
            ${cases.length ? html`
                <ul>${cases.map((c) => html`
                    <li>
                        <button class="case-link" type="button" aria-label=${t('subjectAdmin.openCase', { title: c.title || t('cases.untitledCase') })}
                            @click=${() => this._openCase(c.id)}>${c.title || t('cases.untitledCase')}</button>
                        <span class="meta">${t('cases.created', { date: formatDate(c.createdAt) })}${c.status === 'archived' ? ` · ${t('cases.archived')}` : ''}</span>
                    </li>`)}
                </ul>` : html`<p class="intro">${t('subjectAdmin.noCasesYet')}</p>`}
            <subject-merge
                .subject=${subject}
                .movable=${movable}
                .kept=${cases.length - movable}
                @subject-merged=${(e) => this._merged(e.detail)}
                @subject-merge-stopped=${() => this._show(subject.id, { replace: true, focus: false })}
            ></subject-merge>`;
    }

    _select(label, value, options, key) {
        return html`
            <label>${t(label)}
                <select .value=${value} @change=${(e) => this._setListOption(key, e.target.value)}>
                    ${options.map(([v, text]) => html`<option value=${v} ?selected=${v === value}>${t(text)}</option>`)}
                </select>
            </label>`;
    }

    _codeButton({ id, code }) {
        return html`<button class="case-link code" type="button" aria-label=${t('subjectAdmin.showSubject', { code })}
            @click=${() => this._show(id)}>${code}</button>`;
    }

    _renderStatus(row) {
        if (row.mergedInto) return html`${t('subjectAdmin.mergedInto')} ${this._codeButton(row.mergedInto)}`;
        return row.caseCount ? t('subjectAdmin.active') : t('subjectAdmin.noCases');
    }

    _renderList() {
        const list = this._list;
        if (!list) return '';
        return html`
            <div class="list-head">
                <h2>${t('subjectAdmin.listHeading')}</h2>
                ${this._select('subjectAdmin.statusLabel', this._status, STATUSES, '_status')}
                ${this._select('subjectAdmin.sortLabel', this._sort, SORTS, '_sort')}
            </div>
            ${list.error ? html`<page-content-message variant="error" .message=${list.error}></page-content-message>` : ''}
            ${list.rows.length ? html`
                <table>
                    <thead><tr>
                        <th scope="col">${t('subjectAdmin.colCode')}</th>
                        <th scope="col">${t('subjectAdmin.colCases')}</th>
                        <th scope="col">${t('subjectAdmin.colLatest')}</th>
                        <th scope="col">${t('subjectAdmin.colStatus')}</th>
                    </tr></thead>
                    <tbody>${list.rows.map((row) => html`
                        <tr>
                            <td>${row.caseCount ? this._codeButton(row) : html`<span class="code">${row.code}</span>`}</td>
                            <td class="num">${row.caseCount}</td>
                            <td>${formatDate(row.latestCaseAt)}</td>
                            <td>${this._renderStatus(row)}</td>
                        </tr>`)}
                    </tbody>
                </table>` : list.loading ? '' : html`<p class="intro">${t('subjectAdmin.listEmpty')}</p>`}
            <div class="list-foot">
                ${list.rows.length ? html`<span id="list-count" class="meta" tabindex="-1">${t('subjectAdmin.listCount', { shown: list.rows.length, total: list.total })}</span>` : ''}
                ${list.hasMore ? html`
                    <!-- Stays while loading (aria-disabled, not disabled), so focus isn't lost. -->
                    <button class="quiet-button" type="button" aria-disabled=${list.loading ? 'true' : 'false'}
                        @click=${() => { if (!list.loading) this._loadList({ more: true }); }}>
                        ${list.loading ? t('common.loading') : t('subjectAdmin.loadMore')}
                    </button>` : list.loading ? html`<span class="meta">${t('common.loading')}</span>` : ''}
            </div>`;
    }

    render() {
        return html`
            <page-layout-template
                .username=${this.username}
                .avatarUrl=${this.avatarUrl}
                .isOrgAdmin=${this.isOrgAdmin}
                .isRegistrationReviewer=${this.isRegistrationReviewer}
                .showBackButton=${this.canGoBack}
                selectedMenuKey="admin-subjects"
                homeLabel=${t('common.home')}
                pageTitle=${t('subjectAdmin.title')}
                @menu-selection-change=${(e) => this._forward(e)}
            >
                <div slot="content" class="section panel">
                    <p class="visually-hidden" role="status">${this._announce}</p>
                    ${this._error ? html`<page-content-message variant="error" .message=${this._error}></page-content-message>` : ''}
                    ${this._data ? this._renderSubject() : html`
                        <p class="intro">${t('subjectAdmin.intro')}</p>
                        ${this._loadingId ? html`<p class="intro">${t('subjectAdmin.loading')}</p>` : html`
                            <subject-finder
                                .label=${t('subjectAdmin.findLabel')}
                                .emptyText=${t('subjectAdmin.noSubjects')}
                                @subject-picked=${(e) => this._show(e.detail.subject.id)}
                            ></subject-finder>
                            ${this._renderList()}`}
                    `}
                </div>
            </page-layout-template>
        `;
    }
}

customElements.define('admin-subjects-page', AdminSubjectsPage);
