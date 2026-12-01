import { css } from 'lit-element';

export const appShellStyles = css`
    :host {
        display: block;
        padding: 0;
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

    .procedure-banner {
        position: sticky;
        top: 0;
        z-index: 1000;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: center;
        gap: 8px 16px;
        padding: 8px 16px;
        background: var(--color-primary);
        color: var(--color-on-primary);
        font-weight: 500;
        font-size: 0.95rem;
    }
    .procedure-banner button {
        background: transparent;
        color: var(--color-on-primary);
        border: 1px solid var(--color-on-primary);
        border-radius: var(--radius-sm, 4px);
        padding: 4px 12px;
        font: inherit;
        cursor: pointer;
    }
    .procedure-banner button:hover {
        background: color-mix(in srgb, var(--color-on-primary) 15%, transparent);
    }
    .procedure-banner button:focus-visible {
        outline: 3px solid var(--color-on-primary);
        outline-offset: 2px;
    }
`;
