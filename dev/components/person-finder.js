import { LitElement, html, css } from 'lit-element';
import { t } from '../i18n/index.js';
import './person-chip.js';
import './app-button.js';

const SEARCH_DELAY_MS = 300;
const MIN_LETTERS = 3;

const isEmail = (text) => text.includes('@');
const letterCount = (text) => text.replace(/[^\p{L}]/gu, '').length;

/**
 * Find someone to add to a case or group: by name as you type, or by exact email
 * (notes/user-search-design.md). Name results show the photo and legal name, with the
 * preferred name underneath; never an email.
 *
 * Properties:
 *   searchFn    async (name) => { users: [{ id, name, preferredName, avatarUrl }], tooMany }
 *   lookupFn    async (email) => user (throws with .status 404 when there's no account)
 *   excludeIds  ids already on the list; shown as "Already added" and not pickable
 *   disabled
 *
 * Events:
 *   person-picked  detail: { user } for someone found, { email } for an email with no account
 *
 * reset() clears the input, results and the remembered searches (call it when the host closes).
 */
export class PersonFinder extends LitElement {
    static get properties() {
        return {
            searchFn: { attribute: false },
            lookupFn: { attribute: false },
            excludeIds: { attribute: false },
            disabled: { type: Boolean },
            _query: { state: true },
            _results: { state: true },
            _message: { state: true },
            _isError: { state: true },
            _busy: { state: true },
        };
    }

    static get styles() {
        return css`
            :host { display: flex; flex-direction: column; gap: 8px; }
            .row { display: flex; gap: 8px; align-items: stretch; }
            input {
                flex: 1;
                min-width: 0;
                border: 1px solid var(--color-control-border);
                border-radius: 6px;
                padding: 9px 12px;
                font: inherit;
                font-size: max(0.9rem, var(--field-font-min, 0px));
                background: var(--color-background);
                color: var(--color-text-primary, inherit);
            }
            input:focus {
                outline: none;
                border-color: var(--color-focus);
                box-shadow: 0 0 0 3px color-mix(in srgb, var(--color-focus) 20%, transparent);
            }
            .status { margin: 0; font-size: 0.85rem; color: var(--color-text-secondary); }
            .status.error { color: var(--color-status-error-fg, #c62828); }
            ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
            button.result {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
                width: 100%;
                padding: 6px 8px;
                border: 1px solid transparent;
                border-radius: 6px;
                background: none;
                color: inherit;
                font: inherit;
                text-align: left;
                cursor: pointer;
                --person-chip-size: 32px;
            }
            button.result:hover:not(:disabled) {
                background: color-mix(in srgb, var(--color-border) 30%, transparent);
            }
            button.result:focus-visible {
                outline: 2px solid var(--color-focus);
                outline-offset: 1px;
            }
            button.result:disabled { cursor: default; opacity: 0.7; }
            .added { font-size: 0.8rem; color: var(--color-text-secondary); white-space: nowrap; }
        `;
    }

    constructor() {
        super();
        this.searchFn = null;
        this.lookupFn = null;
        this.excludeIds = [];
        this.disabled = false;
        this._timer = null;
        this._seq = 0;
        this._cache = new Map();
        this.reset();
    }

    disconnectedCallback() {
        super.disconnectedCallback();
        clearTimeout(this._timer);
    }

    reset() {
        clearTimeout(this._timer);
        this._seq += 1;
        this._cache = new Map();
        this._query = '';
        this._results = [];
        this._message = '';
        this._isError = false;
        this._busy = false;
    }

    _show(message, isError = false) {
        this._message = message;
        this._isError = isError;
    }

    _onInput(event) {
        this._query = event.target.value;
        clearTimeout(this._timer);
        this._seq += 1; // anything still in flight is now stale
        this._busy = false;
        const text = this._query.trim();
        this._results = [];
        if (!text) return this._show('');
        if (isEmail(text)) return this._show(t('people.pressEnterForEmail'));
        if (letterCount(text) < MIN_LETTERS) return this._show(t('people.typeMoreLetters'));
        this._show('');
        this._timer = setTimeout(() => this._searchName(text), SEARCH_DELAY_MS);
    }

    _onSubmit(event) {
        event.preventDefault();
        clearTimeout(this._timer);
        const text = this._query.trim();
        if (!text || this.disabled) return;
        if (isEmail(text)) this._lookupEmail(text);
        else if (letterCount(text) >= MIN_LETTERS) this._searchName(text);
    }

    /** Runs `request` unless a newer keystroke has superseded it; 429s say when to retry. */
    async _run(request) {
        const seq = ++this._seq;
        this._busy = true;
        this._show(t('people.searching'));
        try {
            const result = await request();
            return seq === this._seq ? { result } : null;
        } catch (error) {
            if (seq !== this._seq) return null;
            if (error?.status === 429) {
                this._show(t('people.tooManySearches', { seconds: error.retryAfter || 60 }), true);
                return null;
            }
            return { error };
        } finally {
            if (seq === this._seq) this._busy = false;
        }
    }

    async _searchName(text) {
        const key = text.toLocaleLowerCase();
        let data = this._cache.get(key);
        if (!data) {
            if (typeof this.searchFn !== 'function') return this._show(t('people.lookupUnavailable'), true);
            const outcome = await this._run(() => this.searchFn(text));
            if (!outcome) return;
            if (outcome.error) return this._show(t('collaborators.searchFailed'), true);
            data = outcome.result;
            this._cache.set(key, data);
        }
        this._results = data.users || [];
        if (data.tooMany) this._show(t('people.tooManyMatches'));
        else if (!this._results.length) this._show(t('people.noMatches'));
        else this._show('');
    }

    async _lookupEmail(email) {
        if (typeof this.lookupFn !== 'function') return this._show(t('people.lookupUnavailable'), true);
        const outcome = await this._run(() => this.lookupFn(email));
        if (!outcome) return;
        if (outcome.error?.status === 404) return this._pick({ email });
        if (outcome.error?.status === 400) return this._show(t('collaborators.invalidEmail'), true);
        if (outcome.error) return this._show(t('collaborators.searchFailed'), true);
        if (this._isExcluded(outcome.result)) return this._show(t('people.alreadyOnList'));
        this._pick({ user: outcome.result });
    }

    _isExcluded(user) {
        return (this.excludeIds || []).some((id) => String(id) === String(user?.id));
    }

    _pick(detail) {
        this._query = '';
        this._results = [];
        this._show('');
        this.dispatchEvent(new CustomEvent('person-picked', { detail, bubbles: true, composed: true }));
    }

    _renderResult(user) {
        const added = this._isExcluded(user);
        const sub = user.preferredName && user.preferredName !== user.name ? user.preferredName : '';
        return html`
            <li>
                <button class="result" type="button" ?disabled=${added || this.disabled}
                    @click=${() => this._pick({ user })}>
                    <person-chip .avatarUrl=${user.avatarUrl || ''} .name=${user.name} .secondaryLine=${sub}></person-chip>
                    ${added ? html`<span class="added">${t('people.alreadyAdded')}</span>` : ''}
                </button>
            </li>
        `;
    }

    render() {
        return html`
            <form class="row" @submit=${(e) => this._onSubmit(e)}>
                <input
                    type="text"
                    autocomplete="off"
                    spellcheck="false"
                    placeholder=${t('people.findPlaceholder')}
                    aria-label=${t('people.findPlaceholder')}
                    .value=${this._query}
                    ?disabled=${this.disabled}
                    @input=${(e) => this._onInput(e)}
                />
                <app-button variant="ghost" type="submit" ?disabled=${this.disabled || this._busy || !this._query.trim()}>
                    ${this._busy ? t('people.finding') : t('people.find')}
                </app-button>
            </form>
            <p class="status ${this._isError ? 'error' : ''}" role="status" aria-live="polite">${this._message}</p>
            ${this._results.length ? html`
                <ul aria-label=${t('people.searchResults')}>${this._results.map((u) => this._renderResult(u))}</ul>
            ` : ''}
        `;
    }
}

customElements.define('person-finder', PersonFinder);
