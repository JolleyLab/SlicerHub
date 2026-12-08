import { css } from 'lit-element';

// Structural styles for a circular avatar chip. Include in a component's
// static get styles() array alongside component-specific size and colour rules.
export const avatarCircleStyles = css`
    .avatar {
        border-radius: 50%;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        overflow: hidden;
        user-select: none;
    }
    .avatar img {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
        border-radius: 50%;
    }

    :host-context([data-theme='dark']) .avatar {
        background: color-mix(in srgb, #c5cce6 55%, #5b7cff);
        color: var(--color-primary);
    }
`;

/**
 * Initials colours, so two people without a photo don't look identical. Each pair is
 * [light theme background (white text, at least 4.5:1), dark theme background (dark text)].
 */
const AVATAR_TINTS = [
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
export function avatarTint(key) {
    let hash = 0;
    for (const ch of String(key)) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
    const [light, dark] = AVATAR_TINTS[hash % AVATAR_TINTS.length];
    return `--avatar-tint: ${light}; --avatar-tint-dark: ${dark};`;
}
