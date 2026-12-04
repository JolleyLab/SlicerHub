export const UI_COLOR_SCHEMES = {
    light: {
        background: '#ecf4f9',
        surface: '#ecf4f9',
        panel: '#ffffff',
        textPrimary: '#040316',
        textSecondary: '#0c0941',
        textContrast: '#040316',
        primary: '#074174',
        secondary: '#1372a2',
        accent: '#b8cfe0',
        onPrimary: '#ecf4f9',
        onSecondary: '#ecf4f9',
        border: '#224f6b',
        // Outline of inputs, dropdowns, checkboxes, switches: ≥ 3:1 on panel and page (WCAG 1.4.11).
        // 8.8:1 on #ffffff, 7.9:1 on #ecf4f9.
        controlBorder: '#224f6b',
        // Checked checkbox/radio fill (accent-color, set on the root): ≥ 3:1 on panel and page, and its tick ≥ 3:1.
        // 10.4:1 on #ffffff, 9.4:1 on #ecf4f9; white tick 10.4:1.
        controlAccent: '#074174',
        focus: '#0057c2',
        // Status banners: fg/bg pairs ≥ 4.5:1 (WCAG 2.0 AA normal text)
        statusErrorBg: '#fde8e6',
        statusErrorFg: '#8a1212',
        statusErrorBorder: '#c43c32',
        statusSuccessBg: '#e6f6ed',
        statusSuccessFg: '#0b5c38',
        statusSuccessBorder: '#2f8f63',
        // Warning text on panels/page: 7.1:1 on #ffffff, 6.4:1 on #ecf4f9
        statusWarningFg: '#92400e',
        // Collapsed procedure-mode tab, on the primary nav bar: normal, ≤ 10 min left, ≤ 5 min left.
        // Ratios are text / fill against primary / border on #ecf4f9 (the fills alone are ~1.5:1 there).
        // Normal: 6.5 / 6.5 / 7.9.
        procedureTab: '#b8cfe0',
        onProcedureTab: '#074174',
        procedureTabBorder: '#224f6b',
        // Soon: 8.9 / 6.0 / 6.4.
        procedureSoon: '#e3c178',
        onProcedureSoon: '#3d1d02',
        procedureSoonBorder: '#92400e',
        // Ending: 8.0 / 5.9 / 4.7.
        procedureEnding: '#f4b4ac',
        onProcedureEnding: '#5c0a0a',
        procedureEndingBorder: '#c43c32'
    },
    dark: {
        // Same hierarchy as light (shared page base + lifted panels), cooler slate-indigo.
        background: '#090b14',
        surface: '#090b14',
        // Near-neutral, not saturated blue: #161b2c showed blotchy backlight patches (mura) on MacBook Air LCDs.
        panel: '#161b22',
        textPrimary: '#f0f2f8',
        textSecondary: '#c2c8d8',
        textContrast: '#090b14',
        primary: '#2c3878',
        secondary: '#3d4d9a',
        accent: '#5c6bb8',
        onPrimary: '#f2f4fa',
        onSecondary: '#f2f4fa',
        border: '#343e58',
        // Control outline (see light): #343e58 is only 1.6:1, so a lighter grey. 4.0:1 on #161b22, 4.6:1 on #090b14.
        controlBorder: '#757a86',
        // Checked fill (see light): primary #2c3878 is only 1.6:1 here. 3.5:1 on #161b22, 4.0:1 on #090b14; white tick 4.9:1.
        controlAccent: '#5c6bb8',
        focus: '#8fa3d4',
        statusErrorBg: '#3a1418',
        statusErrorFg: '#ffc9c2',
        statusErrorBorder: '#e06b5f',
        statusSuccessBg: '#0f2a1c',
        statusSuccessFg: '#b6f0cf',
        statusSuccessBorder: '#3d9a6a',
        // Warning text on panels/page: 12.0:1 on #161b22, 13.6:1 on #090b14
        statusWarningFg: '#fcd34d',
        // Procedure-mode tab (see light): text / fill against primary. Fills stand ≥ 7:1 off
        // the page, so borders match the fill. Normal: 7.8 / 4.3.
        procedureTab: '#8fa3d4',
        onProcedureTab: '#090b14',
        procedureTabBorder: '#8fa3d4',
        // Soon: 7.6 / 5.4 (dimmer than light, for less glare).
        procedureSoon: '#d9b15f',
        onProcedureSoon: '#3d1d02',
        procedureSoonBorder: '#d9b15f',
        // Ending: 7.4 / 4.3.
        procedureEnding: '#e88a80',
        onProcedureEnding: '#2a0808',
        procedureEndingBorder: '#e88a80'
    }
};

const INTER_STYLESHEET_ID = 'inter-font-stylesheet';
const INTER_STYLESHEET_URL = 'https://rsms.me/inter/inter.css';
const INTER_PRECONNECT_ID = 'inter-font-preconnect';
const INTER_PRECONNECT_URL = 'https://rsms.me/';

export function applyTheme(theme = 'light') {
    const selectedTheme = UI_COLOR_SCHEMES[theme] ? theme : 'light';
    const root = document.documentElement;
    const palette = UI_COLOR_SCHEMES[selectedTheme];

    applyTypographyDefaults(root);
    root.setAttribute('data-theme', selectedTheme);
    root.style.colorScheme = selectedTheme;

    Object.entries(palette).forEach(([key, value]) => {
        root.style.setProperty(`--color-${toKebabCase(key)}`, value);
    });
    // Inherited (also into components), so every native checkbox and radio uses it.
    root.style.setProperty('accent-color', 'var(--color-control-accent)');

    // Squared-off clinical radii (soft corners, not pills).
    root.style.setProperty('--radius-sm', '4px');
    root.style.setProperty('--radius-md', '6px');
    root.style.setProperty('--radius-lg', '8px');

    // Strong keyboard focus ring (WCAG-friendly contrast on light and dark chrome).
    root.style.setProperty('--focus-ring-width', '3px');
    root.style.setProperty('--focus-ring-offset', '2px');
    root.style.setProperty(
        '--focus-ring',
        '0 0 0 var(--focus-ring-width) var(--color-focus)'
    );
    // Floating menus: a deeper shadow on dark, where a light one disappears (popup-menu.js).
    root.style.setProperty(
        '--popup-shadow',
        selectedTheme === 'dark' ? '0 12px 32px rgba(0, 0, 0, 0.45)' : '0 8px 22px rgba(0, 0, 0, 0.18)'
    );
    // Light mode: white halo under the ring so it stays visible on pale panels.
    root.style.setProperty(
        '--focus-ring-shadow',
        selectedTheme === 'light'
            ? '0 0 0 2px #ffffff, 0 0 0 5px var(--color-focus)'
            : '0 0 0 3px var(--color-focus)'
    );
}

export function initializeTheme() {
    ensureInterFontLoaded();

    let savedTheme = null;
    try {
        savedTheme = localStorage.getItem('ui-theme');
    } catch (_) {
        savedTheme = null;
    }

    const preferredTheme = savedTheme
        || (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');

    applyTheme(preferredTheme);
}

/** OS/browser light or dark preference. */
export function getSystemColorScheme() {
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
        return 'dark';
    }
    return 'light';
}

function cacheThemeHint(theme) {
    try {
        localStorage.setItem('ui-theme', theme === 'dark' ? 'dark' : 'light');
    } catch (_) {
        /* ignore */
    }
}

/** Apply light/dark from the OS/browser preference (ignores saved account theme). */
export function applySystemColorScheme() {
    ensureInterFontLoaded();
    const theme = getSystemColorScheme();
    applyTheme(theme);
    // Hint for first-login preference migration / registration defaults.
    cacheThemeHint(theme);
}

/**
 * Keep the document theme aligned with prefers-color-scheme.
 * @returns {() => void} unsubscribe
 */
export function watchSystemColorScheme() {
    applySystemColorScheme();
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!mq) return () => {};

    const onChange = () => applySystemColorScheme();
    if (typeof mq.addEventListener === 'function') {
        mq.addEventListener('change', onChange);
        return () => mq.removeEventListener('change', onChange);
    }
    mq.addListener(onChange);
    return () => mq.removeListener(onChange);
}

function toKebabCase(value) {
    return value.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
}

function applyTypographyDefaults(root) {
    const isVariableFontSupported = CSS && CSS.supports && CSS.supports('font-variation-settings', 'normal');
    const baseFamily = isVariableFontSupported
        ? 'InterVariable, Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif'
        : 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

    root.style.setProperty('--font-family-base', baseFamily);
    root.style.setProperty('--font-feature-defaults', '"liga" 1, "calt" 1');
    root.style.setProperty('font-family', 'var(--font-family-base)');
    root.style.setProperty('font-feature-settings', 'var(--font-feature-defaults)');
}

function ensureInterFontLoaded() {
    const head = document.head;
    if (!head) return;

    if (!document.getElementById(INTER_PRECONNECT_ID)) {
        const preconnect = document.createElement('link');
        preconnect.id = INTER_PRECONNECT_ID;
        preconnect.rel = 'preconnect';
        preconnect.href = INTER_PRECONNECT_URL;
        head.appendChild(preconnect);
    }

    if (!document.getElementById(INTER_STYLESHEET_ID)) {
        const stylesheet = document.createElement('link');
        stylesheet.id = INTER_STYLESHEET_ID;
        stylesheet.rel = 'stylesheet';
        stylesheet.href = INTER_STYLESHEET_URL;
        head.appendChild(stylesheet);
    }
}
