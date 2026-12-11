import { LitElement, html, css } from 'lit-element';
import { t } from '../i18n/index.js';
import { buttonStyles } from '../styles/buttons.js';
import { listPageStyles } from '../styles/listPage.js';
import { mergeSubject } from '../services/subjects.js';
import './app-dialog.js';
import './subject-picker.js';

/**
 * The "Merge into another subject" dialog for a subject (two codes made for one person), opened with
 * open() (from the Subjects admin page, pages/admin-subjects-page.js). Pick the other one
 * (subject-picker, which shows its cases to check it's the same person), then the cases of this one
 * the user may change move to it. Cases they can see but can't change stay (`kept`), and the
 * dialog says so. Emits `subject-merged` ({ from, into: { id, code }, movedIds }), or
 * `subject-merge-stopped` when the server moved some cases and then failed (so the page reloads them).
 */
export class SubjectMerge extends LitElement {
    static get properties() {
        return {
            /** { id, code }: the subject to merge away. */
            subject: { type: Object },
            /** How many of its cases the user can see and may move, and can see but may not. */
            movable: { type: Number },
            kept: { type: Number },
            _open: { state: true },
            _into: { state: true },
            _ready: { state: true },
            _saving: { state: true },
            _error: { state: true },
        };
    }

    static get styles() {
        return [buttonStyles, listPageStyles, css`
            :host { display: contents; }
            .outcome p { margin: 12px 0 0; color: var(--color-text-primary); line-height: 1.4; }
        `];
    }

    constructor() {
        super();
        this.subject = null;
        this.movable = 0;
        this.kept = 0;
        this._open = false;
        this._into = null;
        this._ready = false;
        this._saving = false;
        this._error = '';
    }

    get _dialog() {
        return this.renderRoot?.querySelector('app-dialog');
    }

    async open() {
        Object.assign(this, { _open: true, _into: null, _ready: false, _error: '' });
        await this.updateComplete;
        this._dialog?.openDialog();
    }

    async _merge() {
        if (!this._ready || !this._into || this._saving) return;
        this._saving = true;
        this._error = '';
        try {
            const { subject: into, movedIds } = await mergeSubject(this.subject.id, this._into.id);
            this.dispatchEvent(new CustomEvent('subject-merged', {
                detail: { from: this.subject, into, movedIds },
                bubbles: true,
                composed: true,
            }));
            this._dialog?.closeDialog();
        } catch (err) {
            this._error = err.message || t('subjects.mergeFailed');
            if (err.payload?.error?.key === 'subject.merge_partial') {
                this.dispatchEvent(new CustomEvent('subject-merge-stopped', { bubbles: true, composed: true }));
            }
        } finally {
            this._saving = false;
        }
    }

    _renderOutcome() {
        const into = this._into;
        if (!into) return '';
        const vars = { from: this.subject.code, to: into.code, n: this.movable, k: this.kept };
        return html`
            <p>${t(this.movable === 1 ? 'subjects.mergeMovesOne' : 'subjects.mergeMoves', vars)}</p>
            ${this.kept ? html`<p>${t(this.kept === 1 ? 'subjects.mergeKeepsOne' : 'subjects.mergeKeeps', vars)}</p>` : ''}`;
    }

    render() {
        if (!this.subject || !this.movable) return '';
        const code = this.subject.code;
        return html`
            <app-dialog .title=${t('subjects.mergeTitle', { code })} .message=${t('subjects.mergeHint')}
                @dialog-closed=${() => { this._open = false; }}>
                ${this._open ? html`
                    <subject-picker
                        existingOnly
                        .excludeId=${String(this.subject.id)}
                        ?disabled=${this._saving}
                        @choice-change=${(e) => { this._into = e.detail.choice?.subject ?? null; this._ready = e.detail.ready; }}
                    ></subject-picker>` : ''}
                <div class="outcome" role="status">${this._renderOutcome()}</div>
                ${this._error ? html`<div class="form-error-msg" role="alert">${this._error}</div>` : ''}
                <button slot="actions" class="secondary-button" type="button" @click=${() => this._dialog?.closeDialog()}>${t('common.cancel')}</button>
                <button slot="actions" class="primary-button" type="button" ?disabled=${!this._ready || !this._into || this._saving}
                    @click=${() => this._merge()}>
                    ${this._saving ? t('common.saving') : this._into ? t('subjects.mergeInto', { to: this._into.code }) : t('subjects.mergeButtonShort')}
                </button>
            </app-dialog>`;
    }
}

customElements.define('subject-merge', SubjectMerge);
