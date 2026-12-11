import { LitElement, html, css } from 'lit-element';
import { t } from '../i18n/index.js';
import { buttonStyles } from '../styles/buttons.js';
import { listPageStyles } from '../styles/listPage.js';
import { startSubjectForCase, linkCaseToSubject, unlinkCaseSubject } from '../services/subjects.js';
import { subjectChangeText } from '../utils/subjectChange.js';
import './app-dialog.js';
import './badge-pill.js';
import './subject-picker.js';

/**
 * A case's subject (the person it's about, by code) on the case page. For those who may change it
 * (`canChange`, sent by the server), "Change subject…": a new one, one of theirs (subject-picker,
 * which shows its cases to check it's the same person), or none. The button and explanation name
 * the codes involved. Emits `subject-changed` ({ caseId, subject: { id, code } | null, previous }),
 * and `subject-open` ({ subject: { id, code } }) when the code is clicked (the case list, filtered to it).
 */
export class CaseSubject extends LitElement {
    static get properties() {
        return {
            caseId: { type: String },
            /** { id, code } or null */
            subject: { type: Object },
            canChange: { type: Boolean },
            /** The picker is on the page only while the dialog is open (it loads when added). */
            _open: { state: true },
            _choice: { state: true },
            _ready: { state: true },
            _saving: { state: true },
            _error: { state: true },
        };
    }

    static get styles() {
        return [buttonStyles, listPageStyles, css`
            :host { display: block; }
            .subject-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 6px; font-size: 0.9rem; }
            .subject-label, .none { color: var(--color-text-secondary); }
            .code-link { border: none; background: none; padding: 0; font: inherit; cursor: pointer; border-radius: 999px; }
            .code-link:hover { box-shadow: 0 0 0 1px var(--color-focus); }
            .code-link:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; }
            .outcome p { margin: 12px 0 0; color: var(--color-text-primary); line-height: 1.4; }
        `];
    }

    constructor() {
        super();
        this.caseId = '';
        this.subject = null;
        this.canChange = false;
        this._open = false;
        this._choice = null;
        this._ready = false;
        this._saving = false;
        this._error = '';
    }

    get _dialog() {
        return this.renderRoot?.querySelector('app-dialog');
    }

    async _openDialog() {
        Object.assign(this, { _open: true, _choice: null, _ready: false, _error: '' });
        await this.updateComplete;
        this._dialog?.openDialog();
        this.renderRoot.querySelector('subject-picker')?.focusFirst();
    }

    _canSave() {
        return this._ready && !this._saving && !!subjectChangeText(this.subject, this._choice);
    }

    async _save() {
        if (!this._canSave()) return;
        const choice = this._choice;
        this._saving = true;
        this._error = '';
        try {
            const subject = choice.kind === 'new' ? await startSubjectForCase(this.caseId)
                : choice.kind === 'existing' ? await linkCaseToSubject(this.caseId, choice.subject.id)
                : (await unlinkCaseSubject(this.caseId), null);
            this.dispatchEvent(new CustomEvent('subject-changed', {
                detail: { caseId: this.caseId, subject, previous: this.subject },
                bubbles: true,
                composed: true,
            }));
            this._dialog?.closeDialog();
        } catch (err) {
            this._error = err.message || t('subjects.failed');
        } finally {
            this._saving = false;
        }
    }

    _openSubject() {
        this.dispatchEvent(new CustomEvent('subject-open', {
            detail: { subject: { id: this.subject.id, code: this.subject.code } },
            bubbles: true,
            composed: true,
        }));
    }

    _renderDialog() {
        const text = subjectChangeText(this.subject, this._choice);
        return html`
            <app-dialog .title=${t('subjects.dialogTitle')} .message=${t('subjects.dialogHint')} @dialog-closed=${() => { this._open = false; }}>
                ${this._open ? html`
                    <subject-picker
                        .excludeId=${String(this.subject?.id ?? '')}
                        .noneLabel=${this.subject ? t('subjects.noneOption') : ''}
                        ?disabled=${this._saving}
                        @choice-change=${(e) => { this._choice = e.detail.choice; this._ready = e.detail.ready; }}
                    ></subject-picker>` : ''}
                <div class="outcome" role="status">${text?.explain ? html`<p>${t(text.explain, text.vars)}</p>` : ''}</div>
                ${this._error ? html`<div class="form-error-msg" role="alert">${this._error}</div>` : ''}
                <button slot="actions" class="secondary-button" type="button" @click=${() => this._dialog?.closeDialog()}>${t('common.cancel')}</button>
                <button slot="actions" class="primary-button" type="button" ?disabled=${!this._canSave()} @click=${() => this._save()}>
                    ${this._saving ? t('common.saving') : t(text?.action || 'subjects.save', text?.vars)}
                </button>
            </app-dialog>`;
    }

    render() {
        const code = this.subject?.code;
        if (!code && !this.canChange) return '';
        return html`
            <div class="subject-row">
                <span class="subject-label">${t('subjects.label')}</span>
                ${code ? html`
                    <button class="code-link" type="button" title=${t('subjects.showCasesAria', { code })}
                        aria-label=${t('subjects.showCasesAria', { code })} @click=${() => this._openSubject()}>
                        <badge-pill>${code}</badge-pill>
                    </button>` : html`<span class="none">${t('subjects.none')}</span>`}
                ${this.canChange ? html`
                    <button class="quiet-button" type="button" @click=${() => this._openDialog()}>
                        ${code ? t('subjects.change') : t('subjects.add')}
                    </button>` : ''}
            </div>
            ${this.canChange ? this._renderDialog() : ''}`;
    }
}

customElements.define('case-subject', CaseSubject);
