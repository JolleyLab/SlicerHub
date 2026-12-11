import { LitElement, html, css } from 'lit-element';
import { t } from '../i18n/index.js';
import { buttonStyles } from '../styles/buttons.js';
import { listPageStyles } from '../styles/listPage.js';
import { getSubject } from '../services/subjects.js';
import './subject-finder.js';

const formatDate = (value) => (value ? new Date(value).toLocaleDateString() : '');

/**
 * Choosing a subject for a case, as one set of choices: none (when `noneLabel` is given), a new
 * one, or one of the user's (found by code with subject-finder, leaving out `excludeId`). A picked
 * subject shows the cases of it the user can see, so they can check it's the same person.
 *
 * Emits `choice-change` ({ choice, ready }): choice is { kind: 'none' | 'new' },
 * { kind: 'existing', subject: { id, code } }, or null while linking with nothing picked yet;
 * ready once a picked subject's cases are in. `initialChoice` is chosen to begin with: { kind }, or
 * { kind: 'existing', subject: { id, code, caseCount } } to start with that subject picked.
 * `existingOnly`: just the finding of one of the user's subjects, without the choices (merging).
 */
export class SubjectPicker extends LitElement {
    static get properties() {
        return {
            excludeId: { type: String },
            noneLabel: { type: String },
            initialChoice: { type: Object },
            existingOnly: { type: Boolean },
            disabled: { type: Boolean },
            /** 'none' | 'new' | 'existing' */
            _mode: { state: true },
            /** The subject picked while linking: { id, code, caseCount }. */
            _picked: { state: true },
            /** { id, cases } for the picked subject, once loaded. */
            _preview: { state: true },
            _error: { state: true },
        };
    }

    static get styles() {
        return [buttonStyles, listPageStyles, css`
            :host { display: block; }
            fieldset { border: none; margin: 0; padding: 0; }
            legend.form-label { margin-bottom: 8px; padding: 0; }
            .modes { display: flex; flex-wrap: wrap; gap: 8px 20px; }
            .choice { display: flex; align-items: center; gap: 8px; color: var(--color-text-primary); }
            .choice input { width: auto; margin: 0; }
            .linking { margin-top: 12px; display: grid; gap: 8px; }
            .picked { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
            .code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: var(--color-text-primary); }
            .count, .date { color: var(--color-text-secondary); }
            .preview { color: var(--color-text-primary); line-height: 1.4; }
            .preview p { margin: 0 0 6px; }
            .preview ul { margin: 0; padding-left: 20px; }
        `];
    }

    constructor() {
        super();
        this.excludeId = '';
        this.noneLabel = '';
        this.initialChoice = null;
        this.existingOnly = false;
        this.disabled = false;
        this._mode = null;
        this._picked = null;
        this._preview = null;
        this._error = '';
    }

    connectedCallback() {
        super.connectedCallback();
        const initial = this.existingOnly ? { kind: 'existing' } : this.initialChoice;
        if (!initial) return;
        if (initial.kind === 'existing' && initial.subject) {
            this._mode = 'existing';
            this._pick(initial.subject);
        } else {
            this._setMode(initial.kind);
        }
    }

    /** Focus the chosen choice, or the first. */
    focusFirst() {
        this.updateComplete.then(() => (this.renderRoot.querySelector('input[type="radio"]:checked')
            || this.renderRoot.querySelector('input[type="radio"]'))?.focus());
    }

    _emit() {
        const mode = this._mode;
        const choice = mode === 'existing'
            ? (this._picked ? { kind: 'existing', subject: this._picked } : null)
            : (mode ? { kind: mode } : null);
        const ready = !!choice && (mode !== 'existing' || this._preview?.id === this._picked.id);
        this.dispatchEvent(new CustomEvent('choice-change', { detail: { choice, ready } }));
    }

    _setMode(mode) {
        this._mode = mode;
        this._error = '';
        this._emit();
        if (mode === 'existing' && !this._picked) this._focusFinder();
    }

    _focusFinder() {
        this.updateComplete.then(() => this.renderRoot.querySelector('subject-finder')?.focusInput());
    }

    async _pick(subject) {
        this._picked = subject;
        this._preview = null;
        this._error = '';
        this._emit();
        try {
            const { cases } = await getSubject(subject.id);
            if (this._picked?.id !== subject.id) return;
            this._preview = { id: subject.id, cases };
            this._emit();
        } catch (err) {
            if (this._picked?.id === subject.id) this._error = err.message || t('subjects.failed');
        }
    }

    _pickAnother() {
        this._picked = null;
        this._preview = null;
        this._emit();
        this._focusFinder();
    }

    _radio(mode, label) {
        return html`
            <label class="choice">
                <input type="radio" name="subject-mode" .checked=${this._mode === mode} ?disabled=${this.disabled}
                    @change=${() => this._setMode(mode)}>
                ${label}
            </label>`;
    }

    _renderPicked() {
        const picked = this._picked;
        const loaded = this._preview?.id === picked.id;
        return html`
            <div class="picked">
                <span class="code">${picked.code}</span>
                <span class="count">${picked.caseCount === 1 ? t('subjects.oneCase') : t('subjects.nCases', { n: picked.caseCount })}</span>
                <button class="quiet-button" type="button" ?disabled=${this.disabled} @click=${() => this._pickAnother()}>
                    ${t('subjects.pickAnother')}
                </button>
            </div>
            <div class="preview" role="status">
                ${loaded ? html`
                    <p>${t('subjects.previewIntro', { code: picked.code })}</p>
                    <ul>${this._preview.cases.map((c) => html`
                        <li>${c.title || t('cases.untitledCase')} <span class="date">${formatDate(c.createdAt)}</span></li>`)}
                    </ul>` : t('subjects.previewLoading')}
            </div>`;
    }

    render() {
        return html`
            ${this.existingOnly ? '' : html`<fieldset>
                <legend class="form-label">${t('subjects.choose')}</legend>
                <div class="modes">
                    ${this.noneLabel ? this._radio('none', this.noneLabel) : ''}
                    ${this._radio('new', t('subjects.newOption'))}
                    ${this._radio('existing', t('subjects.existingOption'))}
                </div>
            </fieldset>`}
            ${this._mode === 'existing' ? html`
                <div class="linking">
                    ${this._picked ? this._renderPicked() : html`
                        <subject-finder
                            .excludeId=${this.excludeId}
                            ?disabled=${this.disabled}
                            @subject-picked=${(e) => this._pick(e.detail.subject)}
                        ></subject-finder>`}
                </div>` : ''}
            ${this._error ? html`<div class="form-error-msg" role="alert">${this._error}</div>` : ''}`;
    }
}

customElements.define('subject-picker', SubjectPicker);
