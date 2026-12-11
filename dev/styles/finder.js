import { css, svg } from 'lit-element';
import { visuallyHiddenStyles } from './visuallyHidden.js';

/**
 * A search box with its suggestions attached underneath (an ARIA combobox), shared by
 * person-finder and subject-finder:
 *   .box(.open) > .field > svg + input (+ .spinner), then .panel > ul[role=listbox] > li(.active), .note(.error)
 *   .visually-hidden for the live status.
 */
export const finderStyles = css`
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
    }
    li.active { background: color-mix(in srgb, var(--color-focus) 14%, transparent); }
    .note { margin: 0; padding: 8px; font-size: 0.8rem; color: var(--color-text-secondary); }
    ul + .note { border-top: 1px solid var(--color-border); margin-top: 4px; }
    .note.error { color: var(--color-status-error-fg, #c62828); }
    ${visuallyHiddenStyles}
`;

export const searchIcon = svg`<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
    stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>`;
