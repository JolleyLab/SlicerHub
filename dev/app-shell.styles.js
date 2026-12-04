import { css } from 'lit-element';

export const appShellStyles = css`
    :host {
        display: block;
        padding: 0;
    }

    /* TODO: legacy header — not using CSS variables, predates the theming system */
    .header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 10px 16px;
        background: #f5f5f5;
        border-bottom: 1px solid #ddd;
        margin: 0 0 16px 0;
    }

    .user-info {
        display: flex;
        align-items: center;
        gap: 15px;
    }

    .user-name {
        font-weight: 500;
        color: #333;
    }

    .logout-btn {
        padding: 8px 16px;
        background: #f44336;
        color: white;
        border: none;
        border-radius: var(--radius-sm);
        cursor: pointer;
        font-size: 14px;
    }

    .logout-btn:hover {
        background: #d32f2f;
    }

    iframe {
        width: 100%;
        height: calc(100vh - 200px);
        border: 1px solid #ccc;
        margin-top: 10px;
    }

    .auth-container {
        min-height: 100vh;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 24px 16px;
        box-sizing: border-box;
        background: var(--color-background, #ecf4f9);
        color: var(--color-text-primary, #040316);
        font-family: var(--font-family-base, Inter, system-ui, sans-serif);
    }

    .logout-billing-dialog {
        display: flex;
        flex-direction: column;
        gap: 12px;
        min-width: min(420px, 85vw);
        max-width: 520px;
    }

    .logout-billing-dialog p {
        margin: 0;
        line-height: 1.45;
        color: var(--color-text-primary, #333);
    }

    .logout-billing-auto-hint {
        font-size: 13px;
        color: var(--color-text-secondary, #666);
    }

    .logout-billing-sessions {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: 8px;
        max-height: 240px;
        overflow: auto;
    }

    .logout-billing-session {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 10px 12px;
        border: 1px solid var(--color-border, #ddd);
        border-radius: var(--radius-md);
        background: var(--color-panel, var(--color-surface, var(--color-background, #fafafa)));
    }

    .logout-billing-session-name {
        font-weight: 600;
        color: var(--color-text-primary, #222);
    }

    .logout-billing-session-meta {
        font-size: 12px;
        color: var(--color-text-secondary, #666);
    }

    .logout-billing-actions {
        display: flex;
        justify-content: flex-end;
        flex-wrap: wrap;
        gap: 8px;
        margin-top: 8px;
    }

    /* Procedure mode: the banner (primary, text 9.4:1 light / 9.8:1 dark) or the collapsed
       tab (theme.js) is always visible while on. .soon and .ending swap the --procedure-* colours. */
    .procedure-banner {
        --procedure-background: var(--color-primary);
        --procedure-text: var(--color-on-primary);
        position: sticky;
        top: 0;
        z-index: 1000;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: center;
        gap: 8px 16px;
        padding: 8px 16px;
        background: var(--procedure-background);
        color: var(--procedure-text);
        font-weight: 500;
        font-size: 0.95rem;
    }
    .procedure-banner.soon,
    .procedure-tab.soon {
        --procedure-background: var(--color-procedure-soon);
        --procedure-text: var(--color-on-procedure-soon);
        --procedure-border: var(--color-procedure-soon-border);
    }
    .procedure-banner.ending,
    .procedure-tab.ending {
        --procedure-background: var(--color-procedure-ending);
        --procedure-text: var(--color-on-procedure-ending);
        --procedure-border: var(--color-procedure-ending-border);
    }
    .procedure-banner button {
        background: transparent;
        color: var(--procedure-text);
        border: 1px solid var(--procedure-text);
        border-radius: var(--radius-sm, 4px);
        padding: 4px 12px;
        font: inherit;
        cursor: pointer;
    }
    .procedure-banner button:hover {
        background: color-mix(in srgb, var(--procedure-text) 15%, transparent);
    }
    .procedure-banner button:focus-visible {
        outline: 3px solid var(--procedure-text);
        outline-offset: 2px;
    }
    /* Focused by script when opened from the tab; ring inside, as it spans the full width. */
    .procedure-banner:focus {
        outline: none;
    }
    .procedure-banner:focus-visible {
        outline: 3px solid var(--procedure-text);
        outline-offset: -5px;
    }
    .procedure-banner .procedure-banner-collapse {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        border-color: transparent;
    }
    .procedure-banner svg,
    .procedure-tab svg {
        width: 1.1em;
        height: 1.1em;
        flex-shrink: 0;
    }
    .procedure-banner-collapse svg {
        transform: rotate(180deg);
    }
    /* Collapsed: a small tab hanging from the top edge, out of the page flow. */
    .procedure-tab {
        --procedure-background: var(--color-procedure-tab);
        --procedure-text: var(--color-on-procedure-tab);
        --procedure-border: var(--color-procedure-tab-border);
        position: fixed;
        top: 0;
        left: 50%;
        transform: translateX(-50%);
        z-index: 1000;
        display: inline-flex;
        align-items: center;
        gap: 4px;
        min-height: 24px;
        padding: 2px 8px 2px 12px;
        border: 1px solid var(--procedure-border);
        border-top: none;
        border-radius: 0 0 var(--radius-sm, 4px) var(--radius-sm, 4px);
        background: var(--procedure-background);
        color: var(--procedure-text);
        font: inherit;
        font-size: 0.8rem;
        font-weight: 600;
        white-space: nowrap;
        cursor: pointer;
        box-shadow: 0 1px 3px rgb(0 0 0 / 0.3);
    }
    .procedure-tab:hover {
        background: color-mix(in srgb, var(--procedure-background) 90%, #000);
    }
    /* Ring drawn inside the tab: around it would sit on the nav bar or the page, which differ. */
    .procedure-tab:focus-visible {
        outline: 2px solid var(--procedure-text);
        outline-offset: -4px;
    }
`;
