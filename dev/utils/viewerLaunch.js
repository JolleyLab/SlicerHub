/**
 * Viewer launch helpers for Full Slicer (a seat opened from a case) and SlicerWeb.
 */

import { API_URL } from '../config.js';
import { t } from '../i18n/index.js';

export const VIEWER_KINDS = Object.freeze({
    SLICER_GUI: 'slicer-gui',
    SLICERWEB: 'slicerweb'
});

/** Soft keeps runtime warm; hard destroys it. Soft is Full Slicer only for now. */
export const VIEWER_RELEASE_MODES = Object.freeze({
    SOFT: 'soft',
    HARD: 'hard'
});

export function viewerSupportsSoftRelease(kind) {
    return kind === VIEWER_KINDS.SLICER_GUI;
}

export function defaultReleaseModeForClose(kind) {
    return viewerSupportsSoftRelease(kind)
        ? VIEWER_RELEASE_MODES.SOFT
        : VIEWER_RELEASE_MODES.HARD;
}

/** Heartbeat / stop / status URLs for a Full Slicer seat. */
export function getViewerSessionEndpoints({ apiUrl = API_URL } = {}) {
    const base = `${apiUrl}/api/cases`;
    return {
        heartbeatUrl: `${base}/full-slicer-heartbeat`,
        stopUrl: `${base}/full-slicer-stop`,
        statusUrl: `${base}/full-slicer-status`
    };
}

export function buildViewerStopBody({
    kind,
    sessionToken,
    mode = null,
    seatId = null
} = {}) {
    const body = {};
    if (sessionToken) body.sessionToken = sessionToken;
    if (kind === VIEWER_KINDS.SLICER_GUI && seatId != null && seatId !== '') {
        body.seatId = Number(seatId);
    }
    const releaseMode = mode || defaultReleaseModeForClose(kind);
    if (viewerSupportsSoftRelease(kind)) {
        body.mode = releaseMode;
    }
    return body;
}

/**
 * Full Slicer loader URL (iframe embed or standalone tab).
 * embed=true → parent page owns heartbeat/stop.
 */
export function buildSlicerGuiLoaderUrl({
    fileId,
    fileName = '',
    vncPath = '',
    sessionToken = '',
    vncPassword = '',
    seatId = null,
    simplified = false,
    embed = false,
    quick = false,
    baseHref = window.location.href
} = {}) {
    const loader = new URL('/slicer-gui-loader.html', baseHref);
    if (fileId != null && fileId !== '') {
        loader.searchParams.set('fileId', String(fileId));
    }
    if (fileName) {
        loader.searchParams.set('fileName', fileName);
    }
    if (simplified) {
        loader.searchParams.set('simplified', '1');
    }
    if (embed) {
        loader.searchParams.set('embed', '1');
    }
    if (quick) {
        loader.searchParams.set('quick', '1');
    }
    if (sessionToken) {
        loader.searchParams.set('sessionToken', sessionToken);
    }
    if (seatId != null && seatId !== '') {
        loader.searchParams.set('seatId', String(seatId));
    }

    const rawVnc = vncPath || '/slicer-gui/slicer-vnc.html?path=slicer-gui/websockify&autoconnect=true&scale=true';
    let vncParam = rawVnc;
    try {
        const parsed = new URL(rawVnc, baseHref);
        const vncPage = parsed.pathname.split('/').pop() || '';
        if (vncPage === 'vnc.html' || vncPage === 'vnc_lite.html') {
            parsed.pathname = parsed.pathname.replace(/\/(?:vnc_lite|vnc)\.html$/, '/slicer-vnc.html');
        }
        parsed.pathname = parsed.pathname.replace(/(?:slicer-)+slicer-vnc\.html$/, 'slicer-vnc.html');
        parsed.pathname = parsed.pathname.replace(/slicer-slicer-vnc\.html$/, 'slicer-vnc.html');
        if (!parsed.searchParams.get('path')) {
            const parts = parsed.pathname.split('/').filter(Boolean);
            if (parts[0] === 'slicer-gui') {
                const prefixParts = parts.slice(0, -1);
                if (prefixParts.length) {
                    parsed.searchParams.set('path', `${prefixParts.join('/')}/websockify`);
                }
            }
        }
        parsed.searchParams.set('autoconnect', parsed.searchParams.get('autoconnect') || 'true');
        parsed.searchParams.set('scale', 'true');
        parsed.searchParams.delete('resize');
        parsed.searchParams.set('quality', parsed.searchParams.get('quality') || '9');
        parsed.searchParams.delete('reconnect');
        parsed.searchParams.delete('reconnect_delay');
        vncParam = parsed.pathname + parsed.search;
    } catch (_) {
        /* keep as-is */
    }
    loader.searchParams.set('vnc', vncParam);
    // The seat's VNC password rides in the fragment: browsers never send it to a server.
    if (vncPassword) {
        loader.hash = new URLSearchParams({ vncPassword }).toString();
    }
    return loader.href;
}

/**
 * In-browser SlicerWeb build, served same-origin by nginx (see scripts/fetch-slicerweb.*).
 * channel: 'stable' (default) or 'latest' (developer mode).
 */
/** `extensions` and `module` come from the workflow; with none, SlicerWeb starts with no extensions. */
export function buildSlicerWebUrl({ layout = 'FourUp', channel = 'stable', sha, extensions = [], module } = {}) {
    const ch = channel === 'latest' ? 'latest' : 'stable';
    const v = sha ? `&v=${encodeURIComponent(sha.slice(0, 8))}` : '';
    const ext = extensions.length ? `&extensions=${extensions.map(encodeURIComponent).join(',')}` : '';
    // The workflow's start module; SlicerWeb's latest channel reads it, stable ignores it.
    const mod = module ? `&module=${encodeURIComponent(module)}` : '';
    return `/slicerweb/${ch}/?layout=${encodeURIComponent(layout)}${ext}${mod}&sample=${v}`;
}

export function viewerDisplayName(kind, { simplified = false } = {}) {
    if (kind === VIEWER_KINDS.SLICERWEB) return t('viewers.slicerWeb');
    return simplified ? t('viewers.simplified') : t('viewers.fullSlicer');
}
