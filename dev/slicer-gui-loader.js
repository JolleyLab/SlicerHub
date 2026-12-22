import { attachViewerSessionLifecycle } from './utils/viewerSessionLifecycle.js';
import { VIEWER_RELEASE_MODES, getViewerSessionEndpoints } from './utils/viewerLaunch.js';
import { t } from './i18n/index.js';
import { isSaveShortcut } from './utils/saveShortcut.js';

const params = new URLSearchParams(window.location.search);
const fileName = params.get('fileName') || '';
const simplified = params.get('simplified') === '1';
const embedded = params.get('embed') === '1';
const quick = params.get('quick') === '1';
const sessionToken = params.get('sessionToken') || '';
const seatId = params.get('seatId') || '';
const vncPath = params.get('vnc') || '/slicer-gui/slicer-vnc.html?path=slicer-gui/websockify&autoconnect=true&scale=true';
const vncPassword = new URLSearchParams(window.location.hash.slice(1)).get('vncPassword') || '';
// Kept in memory only (reconnects reuse it): drop it from the address once read.
if (window.location.hash) history.replaceState(null, '', window.location.pathname + window.location.search);
let sawVncConnected = false;

const splash = document.getElementById('splash');
const title = document.getElementById('title');
const subtitle = document.getElementById('subtitle');
const reconnectBtn = document.getElementById('reconnect');
const viewer = document.getElementById('viewer');

/** The seat's heartbeat / stop / status URLs (same origin as this page). */
function sessionEndpoints() {
    return getViewerSessionEndpoints({ apiUrl: '' });
}

function setSplashMessage(heading, detail, { error = false } = {}) {
    title.textContent = heading;
    subtitle.textContent = detail || '';
    splash.classList.toggle('error', Boolean(error));
    splash.classList.remove('hidden', 'fading');
}

const BUSY_SPLASH = {
    queued: ['Opening viewer…', 'Waiting for the desktop…'],
    opening: ['Opening viewer…', 'Setting up the desktop…'],
    loading: ['Loading scene…', fileName ? `Loading ${fileName}` : 'Large scenes can take a minute…'],
    preparing: ['Preparing viewer…', 'Getting everything ready…']
};

function applyBusySplash(message) {
    const key = String(message || '').toLowerCase();
    const pair = BUSY_SPLASH[key] || BUSY_SPLASH.loading;
    setSplashMessage(pair[0], pair[1]);
    notifyParent('slicer-viewer-loading', { heading: pair[0], detail: pair[1] });
}

if (quick) {
    setSplashMessage(
        simplified ? 'Reconnecting…' : 'Reconnecting to Full Slicer…',
        fileName ? fileName : 'Restoring your session'
    );
} else if (fileName) {
    setSplashMessage(
        simplified ? 'Opening simplified viewer…' : 'Opening Full Slicer…',
        'Loading ' + fileName
    );
} else if (simplified) {
    setSplashMessage('Opening simplified viewer…');
}

const startedAt = Date.now();
const maxWaitMs = quick ? 15000 : 120000;
const minSplashMs = quick ? 150 : 600;
let sawBusy = false;
let revealed = false;
let lifecycle = null;
let reconnecting = false;
let disconnectNotified = false;
let accessLost = false; // removed from the case: the server stopped the seat; never reconnect
// The seat wants a password this page doesn't have (an outdated page, or the seat was replaced
// by an open elsewhere): reconnecting can't help, only reloading or opening the file again.
let cantReconnect = false;
let sessionGone = false; // the last heartbeat found no such session (it timed out, or the seat was replaced)

/** The splash shows how the viewer ended: nothing may cover it but a reconnect. */
const ended = () => accessLost || cantReconnect || disconnectNotified;

function reveal() {
    if (revealed || ended()) return;
    revealed = true;
    notifyParent('slicer-viewer-ready');
    viewer.classList.add('visible');
    splash.classList.add('fading');
    splash.classList.remove('error');
    setTimeout(() => {
        splash.classList.add('hidden');
    }, 380);
    // When we saw a real busy→idle cycle, check whether the file load actually
    // succeeded. slicer_session.py writes .load-result.json before clearing busy,
    // so the result is already on disk by the time we reveal.
    if (sawBusy) {
        checkLoadResult();
    }
}

async function checkLoadResult() {
    const endpoints = sessionEndpoints();
    if (!endpoints?.statusUrl) return;
    try {
        const statusUrl = new URL(endpoints.statusUrl, window.location.origin);
        if (seatId) statusUrl.searchParams.set('seatId', String(seatId));
        const response = await fetch(statusUrl.toString(), { credentials: 'include', cache: 'no-store' });
        if (!response.ok) return;
        const data = await response.json();
        const lr = data.loadResult;
        if (!lr || lr.success !== false) return;
        // Only act if the result was written after this loader session started.
        const updatedAt = lr.updatedAt ? new Date(lr.updatedAt).getTime() : 0;
        if (updatedAt < startedAt) return;
        notifyParent('slicer-viewer-load-failed', { error: lr.error || 'load failed' });
    } catch {
        // ignore — non-fatal
    }
}

function hideViewer() {
    viewer.classList.remove('visible');
}

async function heartbeatSession(token) {
    const endpoints = sessionEndpoints();
    if (!endpoints) return false;
    const body = { sessionToken: token };
    if (seatId) body.seatId = Number(seatId);
    const response = await fetch(endpoints.heartbeatUrl, {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
    });
    sessionGone = response.status === 404;
    return response.ok;
}

async function ensureViewerSession() {
    // Offline (a tab just waking up): carry on, so a failed connection offers Reconnect.
    if (sessionToken && await heartbeatSession(sessionToken).catch(() => false)) {
        return true;
    }
    return Boolean(sessionToken);
}

function startLifecycle() {
    // When embedded in the app iframe, the parent page owns heartbeat/stop.
    if (embedded || !sessionToken) {
        return;
    }
    const endpoints = sessionEndpoints();
    lifecycle?.stopHeartbeat?.();
    lifecycle = attachViewerSessionLifecycle({
        sessionToken,
        heartbeatUrl: endpoints.heartbeatUrl,
        stopUrl: endpoints.stopUrl,
        releaseOnUnload: true,
        releaseMode: VIEWER_RELEASE_MODES.SOFT,
        heartbeatBody: (token) => ({
            sessionToken: token,
            ...(seatId ? { seatId: Number(seatId) } : {})
        }),
        onAccessLost: (message) => showAccessLost(message)
    });
}

function notifyParent(type, extra = {}) {
    if (!embedded || window.parent === window) return;
    try {
        window.parent.postMessage({ type, ...extra }, window.location.origin);
    } catch {
        /* ignore */
    }
}

function polishVncChrome() {
    try {
        const doc = viewer.contentDocument;
        if (!doc?.head) return;
        let style = doc.getElementById('slicer-web-vnc-chrome');
        if (!style) {
            style = doc.createElement('style');
            style.id = 'slicer-web-vnc-chrome';
            doc.head.appendChild(style);
        }
        // Hide leftover noVNC chrome.
        style.textContent = `
            #top_bar,
            #noVNC_control_bar_anchor,
            #noVNC_control_bar,
            #noVNC_control_bar_handle,
            #noVNC_control_bar_handle *,
            #noVNC_status,
            #noVNC_transition,
            .noVNC_panel,
            .noVNC_logo {
                display: none !important;
                visibility: hidden !important;
                pointer-events: none !important;
                opacity: 0 !important;
            }
            html, body {
                margin: 0 !important;
                height: 100% !important;
                background: #090b14 !important;
                overscroll-behavior: none !important;
            }
            body { display: flex !important; flex-direction: column !important; }
            #screen, #noVNC_container, #noVNC_screen {
                flex: 1 1 auto !important;
                width: 100% !important;
                height: 100% !important;
                overflow: hidden !important;
                touch-action: none !important;
            }
        `;
    } catch {
        /* cross-origin */
    }
}

function notifyParentActivity() {
    notifyParent('slicer-viewer-activity');
}

/** Removed from the case while viewing: the server stopped the seat and removed its copies. */
function showAccessLost(message) {
    accessLost = true;
    lifecycle?.stopHeartbeat?.();
    revealed = false;
    hideViewer();
    reconnectBtn?.remove();
    setSplashMessage(
        'No longer available',
        message || 'You no longer have access to this case, so the viewer was closed.',
        { error: true }
    );
    notifyParent('slicer-viewer-access-lost');
}

/** A message that reconnecting can't fix: say what will (see `cantReconnect`). */
function showCantReconnect(heading, detail) {
    cantReconnect = true;
    revealed = false;
    hideViewer();
    reconnectBtn?.remove();
    setSplashMessage(heading, detail, { error: true });
}

// The noVNC page (slicer-vnc.html) reports its connection's state.
window.addEventListener('message', (event) => {
    if (event.source !== viewer.contentWindow || event.origin !== window.location.origin) return;
    const { type, reason } = event.data || {};
    if (type === 'slicer-vnc-credentials-required') {
        // The app page predates per-seat VNC passwords (open across a deploy).
        showCantReconnect(t('cases.viewerOutdatedTitle'), t('cases.viewerOutdatedDetail'));
    } else if (type === 'slicer-vnc-connected') {
        sawVncConnected = true;
    } else if (type === 'slicer-vnc-disconnected' && reason === 'auth') {
        // The password was refused: the seat was replaced since this page got it, which only an
        // open of the file elsewhere does. That open owns the seat now; this one doesn't fetch the
        // new password and take it back.
        showCantReconnect(t('cases.viewerReplacedTitle'), t('cases.viewerReplacedDetail'));
    } else if (type === 'slicer-vnc-disconnected' && sawVncConnected) {
        handleVncDisconnected();
    }
});

function handleVncDisconnected() {
    if (accessLost || cantReconnect || reconnecting || disconnectNotified) return;
    disconnectNotified = true;
    revealed = false;
    hideViewer();
    setSplashMessage(
        'Viewer disconnected',
        'The remote desktop connection was lost. This can happen after the tab sleeps (common in Microsoft Edge).',
        { error: true }
    );
    notifyParent('slicer-viewer-disconnected');
}

async function reconnectViewer() {
    if (reconnecting || accessLost || cantReconnect) return;
    reconnecting = true;
    disconnectNotified = false;
    sawVncConnected = false;
    revealed = false;
    hideViewer();
    setSplashMessage('Reconnecting…', 'Restoring the viewer session');
    try {
        const ok = await ensureViewerSession();
        if (!ok) {
            setSplashMessage(
                'Unable to reconnect',
                'Close the viewer and open the file again.',
                { error: true }
            );
            return;
        }
        startLifecycle();
        loadViewer({ forceReload: true });
        // Reveal once noVNC says it's connected; if it never does (the seat has stopped, say),
        // offer Reconnect again rather than show a dead viewer.
        const deadline = Date.now() + 15000;
        const waitConnected = () => {
            if (ended()) return;
            if (sawVncConnected) {
                reveal();
                notifyParentActivity();
            } else if (Date.now() >= deadline) {
                // Trying first lets a replaced seat say so (its password is refused).
                if (sessionGone) showCantReconnect(t('cases.viewerGoneTitle'), t('cases.viewerGoneDetail'));
                else handleVncDisconnected();
            } else {
                setTimeout(waitConnected, 250);
            }
        };
        setTimeout(waitConnected, 300);
    } finally {
        reconnecting = false;
    }
}

function installWakeHandlers() {
    const onWake = async () => {
        if (document.hidden || accessLost) return;
        notifyParentActivity();
        if (sessionToken) {
            await heartbeatSession(sessionToken).catch(() => false);
        }
        // Avoid interrupting the first connect; only auto-recover after a known session.
        if (disconnectNotified) await reconnectViewer();
    };
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('focus', onWake);
    reconnectBtn?.addEventListener('click', () => {
        reconnectViewer();
    });
}

function installEmbedActivityBridge() {
    if (!embedded) return;
    // Any activity keeps the seat alive; input (not a mouse passing over) also tells the page the
    // scene may have changed, as SlicerWeb's frame does.
    const onActivity = () => notifyParentActivity();
    const onInput = () => {
        notifyParentActivity();
        notifyParent('slicer-viewer-input');
    };
    // Block Ctrl/Meta+wheel browser zoom over the viewer.
    const onWheel = (event) => {
        onInput();
        if (event.ctrlKey || event.metaKey) {
            event.preventDefault();
        }
    };
    // Ctrl/Cmd+S saves to the case, never the browser's "save page". On Slicer's screen (noVNC's
    // canvas) the key goes on to Slicer, whose Save Data asks the page to save; anywhere else in
    // this frame Slicer wouldn't get it, so the page is asked directly.
    const onKeyDown = (event) => {
        if (!isSaveShortcut(event)) return;
        event.preventDefault();
        if (event.target?.tagName !== 'CANVAS') notifyParent('slicer-viewer-save');
    };
    const listenTo = (target) => {
        ['pointerdown', 'keydown', 'touchstart'].forEach((eventName) => {
            target.addEventListener(eventName, onInput, { passive: true, capture: true });
        });
        target.addEventListener('keydown', onKeyDown, { capture: true });
        target.addEventListener('mousemove', onActivity, { passive: true, capture: true });
        target.addEventListener('wheel', onWheel, { passive: false, capture: true });
    };
    listenTo(window);
    viewer.addEventListener('load', () => {
        polishVncChrome();
        try {
            const doc = viewer.contentDocument;
            if (doc) listenTo(doc);
        } catch {
            /* cross-origin VNC path */
        }
        notifyParentActivity();
    });
}

function loadViewer({ forceReload = false } = {}) {
    const url = new URL(vncPath, window.location.href);
    if (forceReload) {
        // Cache-bust so Edge does not keep a dead websocket page.
        url.searchParams.set('_ts', String(Date.now()));
    }
    const fragment = vncPassword ? `#${new URLSearchParams({ password: vncPassword })}` : '';
    viewer.src = url.pathname + url.search + fragment;
    viewer.addEventListener('load', () => {
        polishVncChrome();
        setTimeout(polishVncChrome, 400);
        setTimeout(polishVncChrome, 1200);
    }, { once: !forceReload });
    if (quick && !forceReload) {
        viewer.addEventListener('load', () => {
            if (Date.now() - startedAt >= minSplashMs) {
                reveal();
            } else {
                setTimeout(reveal, Math.max(0, minSplashMs - (Date.now() - startedAt)));
            }
        }, { once: true });
    }
}

async function checkStatus() {
    if (quick) {
        if (Date.now() - startedAt > 2500) reveal();
        return;
    }
    const endpoints = sessionEndpoints();
    if (!endpoints?.statusUrl) {
        if (Date.now() - startedAt > 8000) reveal();
        return;
    }
    try {
        const statusUrl = new URL(endpoints.statusUrl, window.location.origin);
        if (seatId) statusUrl.searchParams.set('seatId', String(seatId));
        const response = await fetch(statusUrl.toString(), {
            credentials: 'include',
            cache: 'no-store'
        });
        if (!response.ok) {
            if (Date.now() - startedAt > 12000) reveal();
            return;
        }
        const data = await response.json();
        if (ended()) return;
        if (data.busy) {
            sawBusy = true;
            applyBusySplash(data.message);
            return;
        }
        const waitedLongEnough = Date.now() - startedAt >= minSplashMs;
        if (sawBusy && waitedLongEnough) {
            // After a busy→idle cycle, only reveal once a load result is present.
            // Between retries slicer_session.py briefly clears busy without writing
            // a result yet — revealing in that gap would skip the failure check.
            if (data.loadResult != null) {
                reveal();
            }
            // else: keep polling; result will appear when all retries are exhausted.
            return;
        }
        if (!sawBusy && Date.now() - startedAt > 10000 && waitedLongEnough) {
            reveal();
        }
    } catch {
        if (Date.now() - startedAt > 12000) reveal();
    }
}

async function init() {
    const ready = await ensureViewerSession();
    if (!ready) {
        setSplashMessage(
            'Unable to connect',
            'Close the viewer and open the file again.',
            { error: true }
        );
        return;
    }
    installEmbedActivityBridge();
    installWakeHandlers();
    startLifecycle();
    loadViewer();

    const poll = setInterval(async () => {
        if (revealed || ended()) {
            clearInterval(poll);
            return;
        }
        if (Date.now() - startedAt > maxWaitMs) {
            reveal();
            clearInterval(poll);
            return;
        }
        await checkStatus();
    }, 400);

    checkStatus();
}

init();
