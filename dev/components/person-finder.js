import { LitElement, html, css, svg } from 'lit-element';
import { t } from '../i18n/index.js';
import './person-chip.js';

const SEARCH_DELAY_MS = 300;
const MIN_LETTERS = 3;
// A press starts on pointerdown; it can end without a pointerup (context menu, drag).
const PRESS_EVENTS = ['pointerdown', 'pointerup', 'pointercancel', 'contextmenu', 'dragend'];

const isEmail = (text) => text.includes('@');
const letterCount = (text) => text.replace(/[^\p{L}]/gu, '').length;
/** Search needs one word of 3+ letters; the others can be shorter ("ann wu"). */
const longEnough = (text) => text.split(/[\s-]+/).some((word) => letterCount(word) >= MIN_LETTERS);

const searchIcon = svg`<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
    stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>`;
const mailIcon = svg`<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
    stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg>`;

/**
 * Under a name-search result: the preferred name (when it differs) and email domain, which
 * tells apart two people with the same name and no photo.
 */
export function personSubLine(user) {
    const preferred = user.preferredName && user.preferredName !== user.name ? user.preferredName : '';
    return [preferred, user.domain].filter(Boolean).join(' · ');
}

/**
 * Find someone to add to a case or group: by name as you type, or by exact email
 * (notes/user-search-design.md). A search box with its suggestions attached underneath
 * (ARIA combobox: ↑/↓ move, Enter picks, Esc closes). Name results show the photo and legal
 * name, with the preferred name and email domain underneath; never the email address. Typed
 * text with an @ offers one row, "Add by email", which looks the address up.
 *
 * Properties:
 *   searchFn    async (name) => { users: [{ id, name, preferredName, domain, avatarUrl }], hasMore }
 *               (at most 5, best first; hasMore: others match too, so type more to narrow)
 *   lookupFn    async (email) => user (throws with .status 404 when there's no account)
 *   excludeIds  ids already on the list; shown as "Already added" and not pickable
 *   disabled
 *
 * Events:
 *   person-picked          detail: { user } for someone found, { email } for an email with no account
 *   person-query-changed   the text was edited: the host drops an earlier pick and its messages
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
            _open: { state: true },
            _active: { state: true },
        };
    }

    static get styles() {
        return css`
            :host { display: block; }
            .box {
                border: 1px solid var(--color-control-border);
                border-radius: 8px;
                background: var(--color-background);
                overflow: hidden;
            }
            .box:focus-within {
                border-color: var(--color-focus);
                box-shadow: 0 0 0 3px color-mix(in srgb, var(--color-focus) 20%, transparent);
            }
            .box.open { box-shadow: 0 6px 18px rgb(0 0 0 / 0.12); }
            .box.open:focus-within {
                box-shadow: 0 0 0 3px color-mix(in srgb, var(--color-focus) 20%, transparent), 0 6px 18px rgb(0 0 0 / 0.12);
            }
            .field {
                display: flex;
                align-items: center;
                gap: 8px;
                padding: 0 12px;
                color: var(--color-text-secondary);
            }
            input {
                flex: 1;
                min-width: 0;
                border: none;
                outline: none;
                padding: 10px 0;
                font: inherit;
                font-size: max(0.9rem, var(--field-font-min, 0px));
                background: transparent;
                color: var(--color-text-primary, inherit);
            }
            input:disabled { cursor: not-allowed; }
            .spinner {
                width: 14px;
                height: 14px;
                flex: 0 0 14px;
                box-sizing: border-box;
                border: 2px solid currentColor;
                border-right-color: transparent;
                border-radius: 50%;
                animation: finder-spin 0.8s linear infinite;
            }
            @keyframes finder-spin { to { transform: rotate(360deg); } }
            @media (prefers-reduced-motion: reduce) {
                .spinner { animation: none; border-right-color: currentColor; }
            }
            .panel { border-top: 1px solid var(--color-border); padding: 4px; }
            ul { list-style: none; margin: 0; padding: 0; }
            li {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
                min-height: 44px;
                padding: 4px 8px;
                box-sizing: border-box;
                border-radius: 6px;
                cursor: pointer;
                --person-chip-size: 32px;
            }
            li.active { background: color-mix(in srgb, var(--color-focus) 14%, transparent); }
            li[aria-disabled='true'] { cursor: default; }
            li[aria-disabled='true'] person-chip { opacity: 0.6; }
            .email-row { display: flex; align-items: center; gap: 10px; min-width: 0; font-size: 0.875rem; }
            .email-row .icon {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                width: 32px;
                height: 32px;
                flex: 0 0 32px;
                border-radius: 50%;
                border: 1px dashed var(--color-control-border);
                color: var(--color-text-secondary);
            }
            .email-row span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
            .tag {
                font-size: 0.75rem;
                padding: 2px 8px;
                border-radius: 999px;
                background: color-mix(in srgb, var(--color-border) 45%, transparent);
                color: var(--color-text-secondary);
                white-space: nowrap;
            }
            .note { margin: 0; padding: 8px; font-size: 0.8rem; color: var(--color-text-secondary); }
            ul + .note { border-top: 1px solid var(--color-border); margin-top: 4px; }
            .note.error { color: var(--color-status-error-fg, #c62828); }
            .visually-hidden {
                position: absolute;
                width: 1px;
                height: 1px;
                overflow: hidden;
                clip: rect(0 0 0 0);
                white-space: nowrap;
            }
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
        this._pressing = false;
        this._trackPress = (event) => { this._pressing = event.type === 'pointerdown'; };
        this.reset();
    }

    connectedCallback() {
        super.connectedCallback();
        for (const type of PRESS_EVENTS) window.addEventListener(type, this._trackPress, true);
    }

    disconnectedCallback() {
        super.disconnectedCallback();
        clearTimeout(this._timer);
        for (const type of PRESS_EVENTS) window.removeEventListener(type, this._trackPress, true);
    }

    /**
     * The list sits in the page flow, so closing it moves whatever is below. Pressing a button
     * there (e.g. the dialog's Cancel) blurs the input on press: closing at once would move the
     * button before the release and swallow the click. Close when the press ends instead.
     */
    _onBlur() {
        if (!this._pressing) return this._close();
        const done = () => {
            window.removeEventListener('pointerup', done, true);
            window.removeEventListener('pointercancel', done, true);
            this._close();
        };
        window.addEventListener('pointerup', done, true);
        window.addEventListener('pointercancel', done, true);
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
        this._open = false;
        this._active = -1;
    }

    _show(message, isError = false) {
        this._message = message;
        this._isError = isError;
    }

    /** What the list offers: the email row for an address, otherwise the people found. */
    get _options() {
        const text = this._query.trim();
        if (isEmail(text)) return [{ email: text }];
        return this._results.map((user) => ({ user, disabled: this._isExcluded(user) }));
    }

    _firstPickable(options = this._options) {
        return options.findIndex((o) => !o.disabled);
    }

    _onInput(event) {
        this._query = event.target.value;
        this._open = true;
        this.dispatchEvent(new CustomEvent('person-query-changed', { bubbles: true, composed: true }));
        clearTimeout(this._timer);
        this._seq += 1; // anything still in flight is now stale
        this._busy = false;
        const text = this._query.trim();
        this._results = [];
        this._show('');
        this._active = this._firstPickable();
        if (!text || isEmail(text)) return;
        if (!longEnough(text)) return this._show(t('people.typeMoreLetters'));
        this._timer = setTimeout(() => this._searchName(text), SEARCH_DELAY_MS);
    }

    /** The list is drawn: focused, something typed, and rows or a message to show. */
    _panelVisible(options = this._options) {
        return this._open && !!this._query.trim() && (options.length > 0 || !!this._message);
    }

    _onKeyDown(event) {
        const options = this._options;
        const move = (step) => {
            event.preventDefault();
            this._open = true;
            if (!options.length) return;
            // Nothing highlighted yet: ↓ goes to the first row, ↑ to the last.
            let i = this._active >= 0 ? this._active : (step > 0 ? -1 : options.length);
            for (let n = 0; n < options.length; n++) {
                i = (i + step + options.length) % options.length;
                if (!options[i].disabled) { this._active = i; return; }
            }
        };
        if (event.key === 'ArrowDown') move(1);
        else if (event.key === 'ArrowUp') move(-1);
        else if (event.key === 'Escape' && this._panelVisible(options)) {
            event.preventDefault();
            event.stopPropagation(); // close the list, not the dialog around it
            this._close();
        } else if (event.key === 'Enter') {
            event.preventDefault();
            // Only a row the user can see highlighted: never one left over from a closed list.
            // A lone "Add by email" row needs no highlight: it's exactly what was typed.
            const visible = this._panelVisible(options);
            const lone = options.length === 1 && options[0].email ? options[0] : null;
            const option = visible ? (options[this._active] || lone) : null;
            if (option && !option.disabled) this._choose(option);
            else if (!options.length && longEnough(this._query.trim())) {
                clearTimeout(this._timer);
                this._searchName(this._query.trim());
            }
        }
    }

    _choose(option) {
        if (this.disabled || option.disabled) return;
        // One email lookup at a time: repeats would spend the strict per-user email budget.
        if (option.email) { if (!this._busy) this._lookupEmail(option.email); }
        else this._pick({ user: option.user });
    }

    _close() {
        this._open = false;
        this._active = -1;
    }

    /** Runs `request` unless a newer keystroke has superseded it; 429s say when to retry. */
    async _run(request) {
        const seq = ++this._seq;
        this._busy = true;
        this._show('');
        try {
            const result = await request();
            return seq === this._seq ? { result } : null;
        } catch (error) {
            if (seq !== this._seq) return null;
            if (error?.status === 429) {
                const seconds = error.retryAfter || 60;
                this._show(seconds <= 60
                    ? t('people.tooManySearches')
                    : t('people.tooManySearchesMinutes', { minutes: Math.ceil(seconds / 60) }), true);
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
        // Nobody is highlighted until chosen with the arrows or mouse: picking can give access
        // straight away (the group page), so Enter alone mustn't add whoever came first.
        this._active = -1;
        if (!this._results.length) this._show(t('people.noMatches'));
        else this._show(data.hasMore ? t('people.moreMatches') : '');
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
        // An email with no account stays in the box, so a typo can be fixed.
        if (detail.user) this._query = '';
        this._results = [];
        this._show('');
        this._close();
        this.dispatchEvent(new CustomEvent('person-picked', { detail, bubbles: true, composed: true }));
    }

    _renderOption(option, index) {
        const { user, email, disabled } = option;
        return html`
            <li id="option-${index}" role="option"
                class=${index === this._active ? 'active' : ''}
                aria-selected=${index === this._active ? 'true' : 'false'}
                aria-disabled=${disabled ? 'true' : 'false'}
                @mousedown=${(e) => e.preventDefault()}
                @mousemove=${() => { if (!disabled) this._active = index; }}
                @click=${() => this._choose(option)}>
                ${email
                    ? html`<span class="email-row"><span class="icon">${mailIcon}</span><span>${t('people.addByEmail', { email })}</span></span>`
                    : html`<person-chip .avatarUrl=${user.avatarUrl || ''} .name=${user.name}
                        .secondaryLine=${personSubLine(user)} .colorKey=${user.id}></person-chip>`}
                ${disabled ? html`<span class="tag">${t('people.alreadyAdded')}</span>` : ''}
            </li>
        `;
    }

    render() {
        const options = this._options;
        const open = this._panelVisible(options);
        const activeId = open && this._active >= 0 && this._active < options.length ? `option-${this._active}` : '';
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
                        aria-controls="finder-options"
                        aria-expanded=${open ? 'true' : 'false'}
                        aria-activedescendant=${activeId}
                        placeholder=${t('people.findPlaceholder')}
                        aria-label=${t('people.findPlaceholder')}
                        .value=${this._query}
                        ?disabled=${this.disabled}
                        @input=${(e) => this._onInput(e)}
                        @keydown=${(e) => this._onKeyDown(e)}
                        @focus=${() => { this._open = true; }}
                        @blur=${() => this._onBlur()}
                    />
                    ${this._busy ? html`<span class="spinner" aria-hidden="true"></span>` : ''}
                </div>
                ${open ? html`
                    <div class="panel">
                        ${options.length ? html`
                            <ul id="finder-options" role="listbox" aria-label=${t('people.searchResults')}
                                @mouseleave=${() => { this._active = -1; }}>
                                ${options.map((o, i) => this._renderOption(o, i))}
                            </ul>` : ''}
                        ${this._message ? html`<p class="note ${this._isError ? 'error' : ''}" aria-hidden="true">${this._message}</p>` : ''}
                    </div>` : ''}
            </div>
            <p class="visually-hidden" role="status" aria-live="polite">${this._busy ? t('people.searching') : this._message}</p>
        `;
    }
}

customElements.define('person-finder', PersonFinder);
