import { css } from 'lit-element';

/**
 * `.visually-hidden`: read by screen readers, not shown (a live region's announcements, a label).
 * Include it in a component's styles, or inside another css`` block as ${visuallyHiddenStyles}.
 */
export const visuallyHiddenStyles = css`
    .visually-hidden {
        position: absolute;
        width: 1px;
        height: 1px;
        margin: -1px;
        padding: 0;
        border: 0;
        overflow: hidden;
        clip: rect(0 0 0 0);
        white-space: nowrap;
    }
`;
