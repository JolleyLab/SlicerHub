import { LitElement, html, css } from 'lit-element';
import { t } from '../i18n/index.js';
import { finderStyles, searchIcon } from '../styles/finder.js';
import { createPressTracker } from '../utils/pressTracker.js';
import { listSubjects } from '../services/subjects.js';

const SEARCH_DELAY_MS = 250;
/** Suggestions shown at once; a note says when others match too. */
const SHOWN = 5;

/**
 * Find one of the user's subjects by code: a search box with suggestions underneath, like
 * person-finder (ARIA combobox: ↑/↓ move, Enter picks, Esc closes). Empty, it suggests the
 * subjects of their most recent cases. Leaves out `excludeId` (the case's own subject).
 *
 * Events: `subject-picked` detail: { subject: { id, code, caseCount } }
 */
export class SubjectFinder extends LitElement {
    static get properties() {
        return {
            excludeId: { type: String },
            disabled: { type: Boolean },
            /** The search box's name, and what to say when there are no subjects at all. */
            label: { type: String },
            emptyText: { type: String },
            _query: { state: true },
            /** Matching subjects; null while searching. */
            _results: { state: true },
            _more: { state: true },
            _failed: { state: true },
            _open: { state: true },
            _active: { state: true },
        };
    }

    static get styles() {
        return [finderStyles, css`
            .code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: var(--color-text-primary); }
            .count { font-size: 0.8rem; color: var(--color-text-secondary); }
        `];
    }

    constructor() {
        super();
        this.excludeId = '';
        this.disabled = false;
        this._query = '';
        this._results = [];
        this._more = false;
        this._failed = false;
        this._open = false;
        this._active = -1;
        this._timer = null;
        this._seq = 0;
        this._loadedFor = null; // the query the results are for
        this._presses = createPressTracker();
    }

    connectedCallback() {
        super.connectedCallback();
        this._presses.start();
    }

    disconnectedCallback() {
        clearTimeout(this._timer);
        this._seq++; // answers still on their way are ignored
        this._presses.stop();
        super.disconnectedCallback();
    }

    focusInput() {
        this.updateComplete.then(() => this.renderRoot.querySelector('input')?.focus());
    }

    async _search() {
        const query = this._query.trim();
        const seq = ++this._seq;
        this._results = null;
        this._failed = false;
        try {
            const { subjects, more } = await listSubjects(query);
            if (seq !== this._seq) return;
            const found = subjects.filter((s) => String(s.id) !== String(this.excludeId));
            this._results = found.slice(0, SHOWN);
            this._more = more || found.length > SHOWN;
            this._loadedFor = query;
        } catch {
            if (seq !== this._seq) return;
            this._results = [];
            this._failed = true;
        }
        this._active = -1;
    }

    _onFocus() {
        this._open = true;
        if (this._loadedFor !== this._query.trim()) this._search();
    }

    _onInput(event) {
        this._query = event.target.value;
        this._open = true;
        clearTimeout(this._timer);
        this._timer = setTimeout(() => this._search(), SEARCH_DELAY_MS);
    }

    _close() {
        this._open = false;
        this._active = -1;
    }

    _onKeyDown(event) {
        const results = this._results || [];
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            this._open = true;
            if (!results.length) return;
            const step = event.key === 'ArrowDown' ? 1 : -1;
            const from = this._active >= 0 ? this._active : (step > 0 ? -1 : results.length);
            this._active = (from + step + results.length) % results.length;
        } else if (event.key === 'Escape' && this._open) {
            event.preventDefault();
            event.stopPropagation(); // close the list, not the dialog around it
            this._close();
        } else if (event.key === 'Enter') {
            event.preventDefault();
            if (this._open && results[this._active]) this._pick(results[this._active]);
        }
    }

    _pick(subject) {
        if (this.disabled) return;
        this._close();
        this.dispatchEvent(new CustomEvent('subject-picked', { detail: { subject }, bubbles: true, composed: true }));
    }

    _note() {
        if (this._failed) return t('subjects.failed');
        if (this._results === null) return '';
        const query = this._query.trim();
        if (!this._results.length) return query ? t('subjects.noMatch', { query }) : (this.emptyText || t('subjects.noSubjects'));
        return this._more ? t('subjects.more') : '';
    }

    render() {
        const results = this._results || [];
        const note = this._note();
        const open = this._open && (results.length > 0 || !!note);
        const activeId = open && results[this._active] ? `subject-option-${this._active}` : '';
        return html`
            <div class="box ${open ? 'open' : ''}">
                <div class="field">
                    ${searchIcon}
                    <input
                        type="text"
                        role="combobox"
                        autocomplete="off"
                        spellcheck="false"
                        aria-autocomplete="list"
                        aria-controls="subject-options"
                        aria-expanded=${open ? 'true' : 'false'}
                        aria-activedescendant=${activeId}
                        placeholder=${t('subjects.findPlaceholder')}
                        aria-label=${this.label || t('subjects.findLabel')}
                        .value=${this._query}
                        ?disabled=${this.disabled}
                        @input=${(e) => this._onInput(e)}
                        @keydown=${(e) => this._onKeyDown(e)}
                        @focus=${() => this._onFocus()}
                        @blur=${() => this._presses.afterPress(() => this._close())}
                    />
                    ${this._results === null ? html`<span class="spinner" aria-hidden="true"></span>` : ''}
                </div>
                ${open ? html`
                    <div class="panel">
                        ${results.length ? html`
                            <ul id="subject-options" role="listbox" aria-label=${this.label || t('subjects.findLabel')}
                                @mouseleave=${() => { this._active = -1; }}>
                                ${results.map((s, i) => html`
                                    <li id="subject-option-${i}" role="option"
                                        class=${i === this._active ? 'active' : ''}
                                        aria-selected=${i === this._active ? 'true' : 'false'}
                                        @mousedown=${(e) => e.preventDefault()}
                                        @mousemove=${() => { this._active = i; }}
                                        @click=${() => this._pick(s)}>
                                        <span class="code">${s.code}</span>
                                        ${s.mergedFrom ? html`<span class="count">${t('subjects.mergedFrom', { code: s.mergedFrom })}</span>` : ''}
                                        <span class="count">${s.caseCount === 1 ? t('subjects.oneCase') : t('subjects.nCases', { n: s.caseCount })}</span>
                                    </li>`)}
                            </ul>` : ''}
                        ${note ? html`<p class="note ${this._failed ? 'error' : ''}" aria-hidden="true">${note}</p>` : ''}
                    </div>` : ''}
            </div>
            <p class="visually-hidden" role="status" aria-live="polite">${this._results === null ? t('subjects.loading') : note}</p>
        `;
    }
}

customElements.define('subject-finder', SubjectFinder);
