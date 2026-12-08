import { LitElement, html, css } from 'lit-element';
import './user-avatar.js';

/**
 * Avatar circle + name + optional secondary line (email, role, etc.).
 *
 * Properties:
 *   avatarUrl     String   URL for the avatar image; falls back to initials
 *   name          String   Primary display name
 *   secondaryLine String   Email, role, or any secondary text (optional)
 *   colorKey      String   Optional (an account id): gives the initials circle its own colour
 *
 * CSS custom property:
 *   --person-chip-size   Avatar diameter in px  (default: 32px)
 */
export class PersonChip extends LitElement {
    static get properties() {
        return {
            avatarUrl:     { type: String },
            name:          { type: String },
            secondaryLine: { type: String },
            colorKey:      { type: String },
        };
    }

    static get styles() {
        return css`
            :host {
                display: flex;
                align-items: center;
                gap: 10px;
                min-width: 0;
            }
            user-avatar {
                --user-avatar-size: var(--person-chip-size, 32px);
                --user-avatar-font: 0.8rem;
            }
            .identity {
                min-width: 0;
                display: flex;
                flex-direction: column;
            }
            .name {
                font-weight: 500;
                font-size: 0.875rem;
                color: var(--color-text-primary, inherit);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }
            .secondary {
                font-size: 0.8rem;
                color: var(--color-text-secondary);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }
        `;
    }

    render() {
        return html`
            <user-avatar .avatarUrl=${this.avatarUrl || ''} .name=${this.name || this.secondaryLine || ''}
                .colorKey=${this.colorKey || ''}></user-avatar>
            <div class="identity">
                <span class="name">${this.name || ''}</span>
                ${this.secondaryLine
                    ? html`<span class="secondary">${this.secondaryLine}</span>`
                    : ''}
            </div>
        `;
    }
}

customElements.define('person-chip', PersonChip);
