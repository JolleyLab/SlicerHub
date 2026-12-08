import { LitElement, html, css } from 'lit-element';

/**
 * Initials colours, so two people without a photo don't look identical. Each pair is
 * [light theme background (white text, at least 4.5:1), dark theme background (dark text)].
 */
const TINTS = [
    ['#1d4ed8', '#bfdbfe'], // blue
    ['#047857', '#a7f3d0'], // green
    ['#b45309', '#fde68a'], // amber
    ['#be123c', '#fecdd3'], // rose
    ['#6d28d9', '#ddd6fe'], // violet
    ['#0e7490', '#a5f3fc'], // cyan
    ['#a21caf', '#f5d0fe'], // fuchsia
    ['#4d7c0f', '#d9f99d'], // lime
];

/** The same key (an account id) always gets the same colour pair. */
function tintStyle(key) {
    let hash = 0;
    for (const ch of String(key)) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
    const [light, dark] = TINTS[hash % TINTS.length];
    return `--tint: ${light}; --tint-dark: ${dark};`;
}

/** "Anna Lee" → "AL", "Anna" → "A". */
function initials(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    const first = parts[0][0];
    const last = parts.length > 1 ? parts[parts.length - 1][0] : '';
    return `${first}${last}`.toUpperCase();
}

/**
 * A person's round avatar: their photo, or their initials if there's no photo (or it fails
 * to load). Decorative: the name is always shown or announced next to it.
 *
 * Properties:
 *   avatarUrl  photo URL (optional)
 *   name       for the initials
 *   colorKey   the account id: the initials get that person's own colour, the same everywhere
 *
 * CSS custom properties: --user-avatar-size (default 32px), --user-avatar-font (default 0.75rem)
 */
export class UserAvatar extends LitElement {
    static get properties() {
        return {
            avatarUrl: { type: String },
            name: { type: String },
            colorKey: { type: String },
            _imgError: { state: true },
        };
    }

    static get styles() {
        return css`
            :host {
                display: inline-flex;
                flex: 0 0 var(--user-avatar-size, 32px);
                width: var(--user-avatar-size, 32px);
                height: var(--user-avatar-size, 32px);
            }
            .circle {
                display: flex;
                align-items: center;
                justify-content: center;
                width: 100%;
                height: 100%;
                box-sizing: border-box;
                border-radius: 50%;
                overflow: hidden;
                user-select: none;
                border: 1px solid color-mix(in srgb, var(--color-border) 55%, transparent);
                background: var(--color-primary);
                color: var(--color-on-primary, #fff);
                font-size: var(--user-avatar-font, 0.75rem);
                font-weight: 650;
                letter-spacing: 0.02em;
            }
            :host-context([data-theme='dark']) .circle {
                background: color-mix(in srgb, #c5cce6 55%, #5b7cff);
                color: var(--color-primary);
            }
            .circle.tinted { background: var(--tint); color: #fff; }
            :host-context([data-theme='dark']) .circle.tinted { background: var(--tint-dark); color: #111827; }
            img { width: 100%; height: 100%; object-fit: cover; display: block; }
        `;
    }

    constructor() {
        super();
        this.avatarUrl = '';
        this.name = '';
        this.colorKey = '';
        this._imgError = false;
    }

    connectedCallback() {
        super.connectedCallback();
        this.setAttribute('aria-hidden', 'true');
    }

    update(changed) {
        if (changed.has('avatarUrl')) this._imgError = false; // a new photo gets a fresh try
        super.update(changed);
    }

    render() {
        return html`
            <div class="circle ${this.colorKey ? 'tinted' : ''}" style=${this.colorKey ? tintStyle(this.colorKey) : ''}>
                ${this.avatarUrl && !this._imgError
                    ? html`<img src=${this.avatarUrl} alt="" @error=${() => { this._imgError = true; }}>`
                    : initials(this.name)}
            </div>
        `;
    }
}

customElements.define('user-avatar', UserAvatar);
